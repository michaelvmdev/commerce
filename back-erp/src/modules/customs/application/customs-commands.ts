import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type DeclarationInput,
  type DeclarationProps,
  dutiesOf,
  payDeclaration,
  registerDeclaration,
} from '../domain/customs-declaration';
import { ImportFile, type ImportFileDetails } from '../domain/import-file';
import { costFromInvoice, type ImportCostProps } from '../domain/landed-cost';
import {
  CUSTOMS_DIRECTORY,
  CUSTOMS_READ_MODEL,
  CUSTOMS_REPOSITORY,
  type CustomsDirectory,
  type CustomsReadModel,
  type CustomsRepository,
  type FileFilter,
  type FileRow,
  type FileView,
  LANDED_COST_LIQUIDATOR,
  type LandedCostLiquidator,
  type LiquidationRef,
  type LiquidationView,
  type Page,
} from './ports';

export interface FileRef {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly version: number;
}

export interface DeclarationRef {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly totalCents: number;
  readonly dutyCostId: string | null;
  readonly version: number;
}

const fileNotFound = () =>
  err(DomainError.notFound('customs.file_not_found', 'No encontramos ese expediente de importación'));
const declarationNotFound = () =>
  err(DomainError.notFound('customs.declaration_not_found', 'No encontramos esa DAM'));
const versionMismatch = () =>
  err(
    DomainError.conflict('customs.version_mismatch', 'El expediente cambió desde que lo abriste; recárgalo'),
  );
const orderTaken = () =>
  err(
    DomainError.conflict(
      'customs.order_in_other_file',
      'Una de las órdenes se agregó a otro expediente a la vez',
    ),
  );

const fileRef = (file: ImportFile): FileRef => {
  const props = file.toProps();
  return { id: props.id, number: props.number, status: props.status, version: props.version };
};

const declarationRef = (declaration: DeclarationProps, dutyCostId: string | null): DeclarationRef => ({
  id: declaration.id,
  number: declaration.number,
  status: declaration.status,
  totalCents: declaration.totalCents,
  dutyCostId,
  version: declaration.version,
});

// ─── Expediente ─────────────────────────────────────────────────────────────

export class OpenImportFileCommand {
  constructor(
    readonly supplierId: string,
    readonly orderIds: readonly string[],
    readonly details: ImportFileDetails,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(OpenImportFileCommand)
export class OpenImportFileHandler implements ICommandHandler<
  OpenImportFileCommand,
  Result<FileRef, DomainError>
> {
  constructor(
    @Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository,
    @Inject(CUSTOMS_DIRECTORY) private readonly directory: CustomsDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: OpenImportFileCommand): Promise<Result<FileRef, DomainError>> {
    const supplier = await this.directory.supplier(command.supplierId);
    if (supplier === null)
      return err(DomainError.notFound('customs.supplier_not_found', 'El proveedor no existe'));
    const orders = await this.directory.ordersForFile(command.orderIds);
    const opened = ImportFile.open({
      id: this.ids.next(),
      number: await this.repository.nextFileNumber(),
      supplier,
      orderIds: command.orderIds,
      orders,
      details: command.details,
      createdBy: command.staff.userId,
      now: this.clock.now(),
    });
    if (!opened.ok) return opened;
    if ((await this.repository.createFile(opened.value)) === 'order_taken') return orderTaken();
    return ok(fileRef(opened.value));
  }
}

export class UpdateImportFileCommand {
  constructor(
    readonly fileId: string,
    readonly version: number,
    readonly details: ImportFileDetails,
    /** null = no cambia las órdenes. */
    readonly orderIds: readonly string[] | null,
  ) {}
}

@CommandHandler(UpdateImportFileCommand)
export class UpdateImportFileHandler implements ICommandHandler<
  UpdateImportFileCommand,
  Result<FileRef, DomainError>
> {
  constructor(
    @Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository,
    @Inject(CUSTOMS_DIRECTORY) private readonly directory: CustomsDirectory,
  ) {}

  async execute(command: UpdateImportFileCommand): Promise<Result<FileRef, DomainError>> {
    const file = await this.repository.findFile(command.fileId);
    if (file === null) return fileNotFound();
    if (file.version !== command.version) return versionMismatch();
    const orders = await this.directory.ordersForFile(command.orderIds ?? file.toProps().orderIds);
    const updated = file.update({ details: command.details, orderIds: command.orderIds, orders });
    if (!updated.ok) return updated;
    const saved = await this.repository.saveFile(file, command.version);
    if (saved === 'order_taken') return orderTaken();
    if (!saved) return versionMismatch();
    return ok(fileRef(file));
  }
}

export class CancelImportFileCommand {
  constructor(
    readonly fileId: string,
    readonly version: number,
    readonly reason: string,
  ) {}
}

@CommandHandler(CancelImportFileCommand)
export class CancelImportFileHandler implements ICommandHandler<
  CancelImportFileCommand,
  Result<FileRef, DomainError>
> {
  constructor(
    @Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CancelImportFileCommand): Promise<Result<FileRef, DomainError>> {
    const file = await this.repository.findFile(command.fileId);
    if (file === null) return fileNotFound();
    if (file.version !== command.version) return versionMismatch();
    const cancelled = file.cancel({
      reason: command.reason,
      hasPaidDeclaration: await this.repository.hasPaidDeclaration(file.id),
      now: this.clock.now(),
    });
    if (!cancelled.ok) return cancelled;
    if ((await this.repository.saveFile(file, command.version)) !== true) return versionMismatch();
    return ok(fileRef(file));
  }
}

// ─── DAM ────────────────────────────────────────────────────────────────────

export class RegisterCustomsDeclarationCommand {
  constructor(
    readonly fileId: string,
    readonly declaration: DeclarationInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(RegisterCustomsDeclarationCommand)
export class RegisterCustomsDeclarationHandler implements ICommandHandler<
  RegisterCustomsDeclarationCommand,
  Result<DeclarationRef, DomainError>
> {
  constructor(
    @Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository,
    @Inject(CUSTOMS_DIRECTORY) private readonly directory: CustomsDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: RegisterCustomsDeclarationCommand): Promise<Result<DeclarationRef, DomainError>> {
    const file = await this.repository.findFile(command.fileId);
    if (file === null) return fileNotFound();
    const accepts = file.ensureAcceptsCosts();
    if (!accepts.ok) return accepts;
    const agentId = command.declaration.customsAgentSupplierId;
    if (agentId !== null) {
      const agent = await this.directory.supplier(agentId);
      if (agent === null || agent.status !== 'active') {
        return err(
          DomainError.businessRule(
            'customs.agent_not_found',
            'El agente de aduanas no es un proveedor activo',
          ),
        );
      }
    }
    const now = this.clock.now();
    const declaration = registerDeclaration({
      id: this.ids.next(),
      importFileId: file.id,
      data: command.declaration,
      today: limaDate(now),
      createdBy: command.staff.userId,
      now,
    });
    if (!declaration.ok) return declaration;
    const duties = dutiesOf(declaration.value);
    const dutyCost: ImportCostProps | null =
      duties === 0
        ? null
        : {
            id: this.ids.next(),
            importFileId: file.id,
            concept: 'customs_duties',
            description: `Derechos y tasas de la DAM ${declaration.value.number}`,
            supplierInvoiceId: null,
            customsDeclarationId: declaration.value.id,
            currency: 'PEN',
            amountCents: duties,
            exchangeRate: null,
            amountPenCents: duties,
            basis: 'value',
            liquidationId: null,
            createdBy: command.staff.userId,
            createdAt: now,
          };
    if ((await this.repository.createDeclaration(declaration.value, dutyCost)) === 'duplicate') {
      return err(
        DomainError.conflict(
          'customs.declaration_exists',
          `La DAM ${declaration.value.number} ya está registrada`,
        ),
      );
    }
    return ok(declarationRef(declaration.value, dutyCost?.id ?? null));
  }
}

export class DeleteCustomsDeclarationCommand {
  constructor(readonly declarationId: string) {}
}

@CommandHandler(DeleteCustomsDeclarationCommand)
export class DeleteCustomsDeclarationHandler implements ICommandHandler<
  DeleteCustomsDeclarationCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository) {}

  async execute(command: DeleteCustomsDeclarationCommand): Promise<Result<void, DomainError>> {
    switch (await this.repository.deleteDeclaration(command.declarationId)) {
      case 'deleted':
        return ok(undefined);
      case 'not_found':
        return declarationNotFound();
      case 'paid':
        return err(DomainError.conflict('customs.declaration_paid', 'Una DAM pagada no se borra'));
      case 'liquidated':
        return err(
          DomainError.conflict(
            'customs.cost_liquidated',
            'Los derechos de esta DAM ya se liquidaron: no se borra',
          ),
        );
    }
  }
}

export class PayCustomsDeclarationCommand {
  constructor(
    readonly declarationId: string,
    readonly version: number,
    readonly paidOn: string,
    readonly companyBankAccountId: string,
    readonly operationNumber: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(PayCustomsDeclarationCommand)
export class PayCustomsDeclarationHandler implements ICommandHandler<
  PayCustomsDeclarationCommand,
  Result<DeclarationRef, DomainError>
> {
  constructor(
    @Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository,
    @Inject(CUSTOMS_DIRECTORY) private readonly directory: CustomsDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: PayCustomsDeclarationCommand): Promise<Result<DeclarationRef, DomainError>> {
    const declaration = await this.repository.findDeclaration(command.declarationId);
    if (declaration === null) return declarationNotFound();
    if (declaration.version !== command.version) {
      return err(
        DomainError.conflict('customs.version_mismatch', 'La DAM cambió desde que la abriste; recárgala'),
      );
    }
    const account = await this.directory.companyBankAccount(command.companyBankAccountId);
    if (account === null) {
      return err(DomainError.businessRule('customs.invalid_bank_account', 'La cuenta bancaria no existe'));
    }
    const paid = payDeclaration(
      declaration,
      { paidOn: command.paidOn, account, operationNumber: command.operationNumber },
      limaDate(this.clock.now()),
      command.staff.userId,
    );
    if (!paid.ok) return paid;
    if (!(await this.repository.saveDeclaration(paid.value, command.version))) {
      return err(
        DomainError.conflict('customs.version_mismatch', 'La DAM cambió desde que la abriste; recárgala'),
      );
    }
    return ok(declarationRef(paid.value, null));
  }
}

// ─── Gastos ─────────────────────────────────────────────────────────────────

export class AddImportCostCommand {
  constructor(
    readonly fileId: string,
    readonly supplierInvoiceId: string,
    readonly concept: string,
    readonly description: string,
    readonly basis: string,
    readonly amountCents: number | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(AddImportCostCommand)
export class AddImportCostHandler implements ICommandHandler<
  AddImportCostCommand,
  Result<ImportCostProps, DomainError>
> {
  constructor(
    @Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: AddImportCostCommand): Promise<Result<ImportCostProps, DomainError>> {
    const file = await this.repository.findFile(command.fileId);
    if (file === null) return fileNotFound();
    const accepts = file.ensureAcceptsCosts();
    if (!accepts.ok) return accepts;
    const now = this.clock.now();
    const added = await this.repository.addInvoiceCost(command.supplierInvoiceId, (invoice) =>
      costFromInvoice({
        id: this.ids.next(),
        importFileId: file.id,
        concept: command.concept,
        description: command.description,
        basis: command.basis,
        amountCents: command.amountCents,
        invoice,
        createdBy: command.staff.userId,
        now,
      }),
    );
    return (
      added ??
      err(DomainError.notFound('customs.invoice_not_found', 'No encontramos esa factura de proveedor'))
    );
  }
}

export class RemoveImportCostCommand {
  constructor(
    readonly fileId: string,
    readonly costId: string,
  ) {}
}

@CommandHandler(RemoveImportCostCommand)
export class RemoveImportCostHandler implements ICommandHandler<
  RemoveImportCostCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(CUSTOMS_REPOSITORY) private readonly repository: CustomsRepository) {}

  async execute(command: RemoveImportCostCommand): Promise<Result<void, DomainError>> {
    switch (await this.repository.removeCost(command.fileId, command.costId)) {
      case 'removed':
        return ok(undefined);
      case 'not_found':
        return err(
          DomainError.notFound('customs.cost_not_found', 'No encontramos ese gasto en el expediente'),
        );
      case 'liquidated':
        return err(DomainError.conflict('customs.cost_liquidated', 'Un gasto liquidado no se quita'));
      case 'from_declaration':
        return err(
          DomainError.businessRule(
            'customs.cost_from_declaration',
            'Los derechos de la DAM se quitan borrando la DAM',
          ),
        );
    }
  }
}

// ─── Liquidación ────────────────────────────────────────────────────────────

export class LiquidateImportFileCommand {
  constructor(
    readonly fileId: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(LiquidateImportFileCommand)
export class LiquidateImportFileHandler implements ICommandHandler<
  LiquidateImportFileCommand,
  Result<LiquidationRef, DomainError>
> {
  constructor(
    @Inject(LANDED_COST_LIQUIDATOR) private readonly liquidator: LandedCostLiquidator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(command: LiquidateImportFileCommand): Promise<Result<LiquidationRef, DomainError>> {
    return this.liquidator.liquidate({
      fileId: command.fileId,
      expectedVersion: command.version,
      staff: { userId: command.staff.userId, name: command.staff.name },
      now: this.clock.now(),
    });
  }
}

// ─── Consultas ──────────────────────────────────────────────────────────────

export class ListImportFilesQuery {
  constructor(readonly filter: FileFilter) {}
}

@QueryHandler(ListImportFilesQuery)
export class ListImportFilesHandler implements IQueryHandler<ListImportFilesQuery, Page<FileRow>> {
  constructor(@Inject(CUSTOMS_READ_MODEL) private readonly readModel: CustomsReadModel) {}

  execute(query: ListImportFilesQuery): Promise<Page<FileRow>> {
    return this.readModel.files(query.filter);
  }
}

export class GetImportFileQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetImportFileQuery)
export class GetImportFileHandler implements IQueryHandler<
  GetImportFileQuery,
  Result<FileView, DomainError>
> {
  constructor(@Inject(CUSTOMS_READ_MODEL) private readonly readModel: CustomsReadModel) {}

  async execute(query: GetImportFileQuery): Promise<Result<FileView, DomainError>> {
    const view = await this.readModel.file(query.id);
    return view === null ? fileNotFound() : ok(view);
  }
}

export class GetImportLiquidationQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetImportLiquidationQuery)
export class GetImportLiquidationHandler implements IQueryHandler<
  GetImportLiquidationQuery,
  Result<LiquidationView, DomainError>
> {
  constructor(@Inject(CUSTOMS_READ_MODEL) private readonly readModel: CustomsReadModel) {}

  async execute(query: GetImportLiquidationQuery): Promise<Result<LiquidationView, DomainError>> {
    const view = await this.readModel.liquidation(query.id);
    return view === null
      ? err(DomainError.notFound('customs.liquidation_not_found', 'No encontramos esa liquidación'))
      : ok(view);
  }
}

export const CUSTOMS_HANDLERS = [
  OpenImportFileHandler,
  UpdateImportFileHandler,
  CancelImportFileHandler,
  RegisterCustomsDeclarationHandler,
  DeleteCustomsDeclarationHandler,
  PayCustomsDeclarationHandler,
  AddImportCostHandler,
  RemoveImportCostHandler,
  LiquidateImportFileHandler,
  ListImportFilesHandler,
  GetImportFileHandler,
  GetImportLiquidationHandler,
];
