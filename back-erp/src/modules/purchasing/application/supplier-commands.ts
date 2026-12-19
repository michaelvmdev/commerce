import { Inject } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  type ICommandHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { type ApprovalRef, RequestApprovalCommand } from '../../approvals/application/approval-commands';
import {
  type BankAccountInput,
  type ContactInput,
  type PartyDocumentType,
  Supplier,
  type SupplierBankAccount,
  type SupplierData,
  type SupplierProps,
  type SupplierStatus,
} from '../domain/supplier';
import {
  type Page,
  PURCHASING_QUERIES,
  type PurchasingQueries,
  SUPPLIER_REPOSITORY,
  type SupplierFilter,
  type SupplierRepository,
  type SupplierRow,
} from './ports';

/** Tipo de documento en el motor de aprobaciones (doc 14 §2.1: verificación por otra persona). */
export const BANK_ACCOUNT_APPROVAL = 'supplier_bank_account';

export interface SupplierRef {
  readonly id: string;
  readonly version: number;
}

export const supplierNotFound = () =>
  err(DomainError.notFound('purchasing.supplier_not_found', 'No encontramos ese proveedor'));

export const supplierVersionMismatch = (current: number) =>
  err(
    DomainError.conflict('purchasing.version_mismatch', 'Otro usuario modificó el proveedor: recárgalo', {
      version: current,
    }),
  );

async function loadForUpdate(
  suppliers: SupplierRepository,
  id: string,
  version: number,
): Promise<Result<Supplier, DomainError>> {
  const supplier = await suppliers.findById(id);
  if (supplier === null) return supplierNotFound();
  if (supplier.version !== version) return supplierVersionMismatch(supplier.version);
  return ok(supplier);
}

async function persist(
  suppliers: SupplierRepository,
  supplier: Supplier,
  expected: number,
): Promise<Result<SupplierRef, DomainError>> {
  if (!(await suppliers.save(supplier, expected))) return supplierVersionMismatch(expected);
  return ok({ id: supplier.id, version: supplier.version });
}

// ─── Alta y edición ──────────────────────────────────────────────────────────

export class CreateSupplierCommand {
  constructor(
    readonly documentType: PartyDocumentType,
    readonly documentNumber: string,
    readonly data: SupplierData,
    readonly contacts: readonly ContactInput[],
  ) {}
}

/** Alta de proveedor como `prospect` (se activa antes de comprarle). */
@CommandHandler(CreateSupplierCommand)
export class CreateSupplierHandler implements ICommandHandler<
  CreateSupplierCommand,
  Result<SupplierRef, DomainError>
> {
  constructor(
    @Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CreateSupplierCommand): Promise<Result<SupplierRef, DomainError>> {
    const created = Supplier.create({
      id: this.ids.next(),
      documentType: command.documentType,
      documentNumber: command.documentNumber,
      data: command.data,
      contacts: command.contacts,
      contactIds: command.contacts.map(() => this.ids.next()),
      now: this.clock.now(),
    });
    if (!created.ok) return created;
    if (!(await this.suppliers.create(created.value))) {
      return err(
        DomainError.conflict('purchasing.supplier_exists', 'Ya hay un proveedor con ese documento', {
          documentNumber: created.value.snapshot().documentNumber,
        }),
      );
    }
    return ok({ id: created.value.id, version: 0 });
  }
}

export class UpdateSupplierCommand {
  constructor(
    readonly supplierId: string,
    readonly version: number,
    readonly data: SupplierData,
    readonly contacts: readonly ContactInput[],
  ) {}
}

@CommandHandler(UpdateSupplierCommand)
export class UpdateSupplierHandler implements ICommandHandler<
  UpdateSupplierCommand,
  Result<SupplierRef, DomainError>
> {
  constructor(
    @Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: UpdateSupplierCommand): Promise<Result<SupplierRef, DomainError>> {
    const loaded = await loadForUpdate(this.suppliers, command.supplierId, command.version);
    if (!loaded.ok) return loaded;
    const updated = loaded.value.update(
      command.data,
      command.contacts,
      command.contacts.map(() => this.ids.next()),
    );
    if (!updated.ok) return updated;
    return persist(this.suppliers, loaded.value, command.version);
  }
}

export class ChangeSupplierStatusCommand {
  constructor(
    readonly supplierId: string,
    readonly version: number,
    readonly status: SupplierStatus,
  ) {}
}

@CommandHandler(ChangeSupplierStatusCommand)
export class ChangeSupplierStatusHandler implements ICommandHandler<
  ChangeSupplierStatusCommand,
  Result<SupplierRef, DomainError>
> {
  constructor(@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository) {}

  async execute(command: ChangeSupplierStatusCommand): Promise<Result<SupplierRef, DomainError>> {
    const loaded = await loadForUpdate(this.suppliers, command.supplierId, command.version);
    if (!loaded.ok) return loaded;
    const changed = loaded.value.changeStatus(command.status);
    if (!changed.ok) return changed;
    if (loaded.value.version === command.version)
      return ok({ id: loaded.value.id, version: command.version });
    return persist(this.suppliers, loaded.value, command.version);
  }
}

// ─── Cuentas bancarias ───────────────────────────────────────────────────────

export class AddSupplierBankAccountCommand {
  constructor(
    readonly supplierId: string,
    readonly version: number,
    readonly account: BankAccountInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

export interface BankAccountRef extends SupplierRef {
  readonly accountId: string;
  readonly verificationStatus: SupplierBankAccount['verificationStatus'];
  readonly approvalRequestId: string;
}

/**
 * Alta de cuenta bancaria (doc 14 §2.1): queda `pending` y pide la aprobación
 * `supplier_bank_account`; quien decide verifica la cuenta llamando al teléfono registrado del
 * proveedor (no al que llegó por correo). Nadie aprueba lo que pidió. Sin política, queda verificada.
 */
@CommandHandler(AddSupplierBankAccountCommand)
export class AddSupplierBankAccountHandler implements ICommandHandler<
  AddSupplierBankAccountCommand,
  Result<BankAccountRef, DomainError>
> {
  constructor(
    @Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly commandBus: CommandBus,
  ) {}

  async execute(command: AddSupplierBankAccountCommand): Promise<Result<BankAccountRef, DomainError>> {
    const loaded = await loadForUpdate(this.suppliers, command.supplierId, command.version);
    if (!loaded.ok) return loaded;
    const supplier = loaded.value;
    const now = this.clock.now();
    const by = { userId: command.staff.userId, name: command.staff.name };
    const added = supplier.addBankAccount(command.account, this.ids.next(), by, now);
    if (!added.ok) return added;
    const account = added.value;
    if (!(await this.suppliers.save(supplier, command.version)))
      return supplierVersionMismatch(command.version);

    const s = supplier.snapshot();
    const approval: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
      new RequestApprovalCommand({
        documentType: BANK_ACCOUNT_APPROVAL,
        documentId: account.id,
        documentVersion: null,
        title: `Cuenta ${account.bankName} de ${s.legalName}`,
        summary: [
          { label: 'Proveedor', value: `${s.legalName} (${s.documentNumber})` },
          { label: 'Tipo', value: account.kind === 'detraction' ? 'Detracciones' : 'Pagos' },
          { label: 'Banco', value: account.bankName },
          { label: 'Moneda', value: account.currency },
          { label: 'Cuenta', value: account.accountNumber },
          { label: 'CCI', value: account.cci ?? '—' },
          { label: 'Titular', value: account.holderName },
          {
            label: 'Verificar',
            value: 'Llama al teléfono registrado del proveedor (no al del correo) y confirma la cuenta',
          },
        ],
        amountCents: null,
        currency: null,
        discountPercent: null,
        requestedBy: by,
      }),
    );
    if (!approval.ok) {
      // Sin solicitud nadie podría verificarla: queda rechazada y se puede registrar de nuevo.
      const expected = supplier.version;
      supplier.resolveBankAccount(account.id, 'rejected', null, now);
      supplier.deactivateBankAccount(account.id);
      await this.suppliers.save(supplier, expected);
      return approval;
    }
    let verificationStatus = account.verificationStatus;
    if (approval.value.status === 'approved') {
      const expected = supplier.version;
      supplier.resolveBankAccount(account.id, 'verified', null, now);
      await this.suppliers.save(supplier, expected);
      verificationStatus = 'verified';
    }
    return ok({
      id: supplier.id,
      version: supplier.version,
      accountId: account.id,
      verificationStatus,
      approvalRequestId: approval.value.id,
    });
  }
}

export class DeactivateSupplierBankAccountCommand {
  constructor(
    readonly supplierId: string,
    readonly accountId: string,
    readonly version: number,
  ) {}
}

@CommandHandler(DeactivateSupplierBankAccountCommand)
export class DeactivateSupplierBankAccountHandler implements ICommandHandler<
  DeactivateSupplierBankAccountCommand,
  Result<SupplierRef, DomainError>
> {
  constructor(@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository) {}

  async execute(command: DeactivateSupplierBankAccountCommand): Promise<Result<SupplierRef, DomainError>> {
    const loaded = await loadForUpdate(this.suppliers, command.supplierId, command.version);
    if (!loaded.ok) return loaded;
    const done = loaded.value.deactivateBankAccount(command.accountId);
    if (!done.ok) return done;
    if (loaded.value.version === command.version)
      return ok({ id: loaded.value.id, version: command.version });
    return persist(this.suppliers, loaded.value, command.version);
  }
}

// ─── Consultas ───────────────────────────────────────────────────────────────

export class ListSuppliersQuery {
  constructor(readonly filter: SupplierFilter) {}
}

@QueryHandler(ListSuppliersQuery)
export class ListSuppliersHandler implements IQueryHandler<ListSuppliersQuery, Page<SupplierRow>> {
  constructor(@Inject(PURCHASING_QUERIES) private readonly queries: PurchasingQueries) {}

  execute(query: ListSuppliersQuery): Promise<Page<SupplierRow>> {
    return this.queries.listSuppliers(query.filter);
  }
}

export class GetSupplierQuery {
  constructor(readonly supplierId: string) {}
}

@QueryHandler(GetSupplierQuery)
export class GetSupplierHandler implements IQueryHandler<
  GetSupplierQuery,
  Result<SupplierProps, DomainError>
> {
  constructor(@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository) {}

  async execute(query: GetSupplierQuery): Promise<Result<SupplierProps, DomainError>> {
    const supplier = await this.suppliers.findById(query.supplierId);
    return supplier === null ? supplierNotFound() : ok(supplier.snapshot());
  }
}
