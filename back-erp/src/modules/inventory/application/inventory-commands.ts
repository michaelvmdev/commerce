import { Inject, Logger } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { formatSoles } from '../../../shared/application/formatting';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  ApprovalRequestClosed,
  type ApprovalRef,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import {
  APPROVAL_DOCUMENT_TYPE,
  InventoryDocument,
  type InventoryDocumentStatus,
  type InventoryDocumentType,
  type LineInput,
  type StaffRef,
} from '../domain/inventory-document';
import {
  INVENTORY_DOCUMENT_REPOSITORY,
  type InventoryDocumentRepository,
  STOCK_LEDGER,
  type StockLedger,
  WAREHOUSE_REPOSITORY,
  type WarehouseRepository,
} from '../domain/repositories';
import {
  type LocationKind,
  normalizeCode,
  type NewWarehouse,
  validateNewWarehouse,
  validateWarehouseSettings,
  type WarehouseSettings,
} from '../domain/warehouse';

const staffRef = (staff: AuthenticatedStaff): StaffRef => ({ userId: staff.userId, name: staff.name });

const TYPE_LABELS: Record<InventoryDocumentType, string> = {
  initial_balance: 'Saldo inicial',
  count_adjustment: 'Ajuste por conteo',
  shrinkage: 'Merma',
  damage: 'Desmedro',
  theft: 'Robo o pérdida',
  internal_consumption: 'Consumo interno',
  status_change: 'Cambio de estado',
  sale_shipment: 'Salida por venta',
  customer_return: 'Devolución de cliente',
  purchase_receipt: 'Recepción de compra',
  cost_revaluation: 'Revaloración de costo',
};

export interface DocumentRef {
  readonly id: string;
  readonly number: string;
  readonly status: InventoryDocumentStatus;
  readonly approvalRequestId: string | null;
}

// ─── Documentos de inventario ───────────────────────────────────────────────

export interface CreateDocumentRequest {
  readonly type: InventoryDocumentType;
  readonly warehouseId: string;
  readonly reason: string | null;
  readonly reference: string | null;
  readonly occurredAt: Date | null;
  /** Sin `locationId`, la ubicación por defecto del almacén (`GENERAL`). */
  readonly lines: readonly (Omit<LineInput, 'locationId'> & { readonly locationId: string | null })[];
}

export class CreateInventoryDocumentCommand {
  constructor(
    readonly request: CreateDocumentRequest,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Crea un documento que mueve stock. El saldo inicial y los cambios de estado se contabilizan al
 * instante; los ajustes (conteo, merma, desmedro, robo, consumo interno) piden aprobación con la
 * política `inventory_adjustment` (nadie aprueba lo propio) y se contabilizan al aprobarse.
 */
@CommandHandler(CreateInventoryDocumentCommand)
export class CreateInventoryDocumentHandler implements ICommandHandler<
  CreateInventoryDocumentCommand,
  Result<DocumentRef, DomainError>
> {
  constructor(
    @Inject(WAREHOUSE_REPOSITORY) private readonly warehouses: WarehouseRepository,
    @Inject(INVENTORY_DOCUMENT_REPOSITORY) private readonly documents: InventoryDocumentRepository,
    @Inject(STOCK_LEDGER) private readonly ledger: StockLedger,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly commandBus: CommandBus,
  ) {}

  async execute({
    request,
    staff,
  }: CreateInventoryDocumentCommand): Promise<Result<DocumentRef, DomainError>> {
    const now = this.clock.now();
    const warehouse = await this.warehouses.findById(request.warehouseId);
    if (warehouse === null) {
      return err(DomainError.notFound('inventory.warehouse_not_found', 'El almacén no existe'));
    }
    if (!warehouse.isActive) {
      return err(DomainError.businessRule('inventory.warehouse_inactive', 'El almacén está inactivo'));
    }
    const lines: LineInput[] = [];
    for (const [index, line] of request.lines.entries()) {
      const locationId = line.locationId ?? warehouse.defaultLocationId;
      if (!warehouse.locationIds.includes(locationId)) {
        return err(
          DomainError.validation(
            'inventory.location_not_in_warehouse',
            'La ubicación no pertenece al almacén',
            {
              line: index + 1,
            },
          ),
        );
      }
      lines.push({ ...line, locationId });
    }
    const variantIds = [...new Set(lines.map((line) => line.variantId))];
    const existing = new Set(await this.documents.existingVariants(variantIds));
    const unknown = variantIds.filter((id) => !existing.has(id));
    if (unknown.length > 0) {
      return err(
        DomainError.validation('inventory.variant_not_found', 'Hay SKUs que no existen o están archivados', {
          variantIds: unknown,
        }),
      );
    }
    if (request.type === 'initial_balance') {
      const withMovements = await this.documents.variantsWithMovements(warehouse.id, variantIds);
      if (withMovements.length > 0) {
        return err(
          DomainError.conflict(
            'inventory.initial_balance_exists',
            'Esos SKUs ya tienen movimientos en el almacén: usa un ajuste',
            { variantIds: withMovements },
          ),
        );
      }
    }
    const created = InventoryDocument.create({
      id: this.ids.next(),
      number: await this.documents.nextNumber(),
      type: request.type,
      warehouseId: warehouse.id,
      reason: request.reason,
      reference: request.reference,
      occurredAt: request.occurredAt ?? now,
      createdBy: staffRef(staff),
      now,
      lineIds: lines.map(() => this.ids.next()),
      lines,
    });
    if (!created.ok) return created;
    const document = created.value;

    if (!document.needsApproval) {
      const posted = await this.ledger.post(document, null, staffRef(staff), now);
      return posted.ok ? ok(this.ref(document)) : posted;
    }

    await this.documents.save(document, null);
    const approval: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
      new RequestApprovalCommand({
        documentType: APPROVAL_DOCUMENT_TYPE,
        documentId: document.id,
        documentVersion: document.version,
        title: `${TYPE_LABELS[request.type]} ${document.snapshot().number} — ${warehouse.code}`,
        summary: await this.summary(document, warehouse.code),
        amountCents: await this.estimatedValue(document),
        currency: 'PEN',
        discountPercent: null,
        requestedBy: staffRef(staff),
      }),
    );
    if (!approval.ok) {
      document.cancel(`No se pudo pedir la aprobación: ${approval.error.message}`, now);
      await this.documents.save(document, 0);
      return approval;
    }
    const expected = document.version;
    document.awaitApproval(approval.value.id);
    if (approval.value.status !== 'approved') {
      await this.documents.save(document, expected);
      return ok(this.ref(document));
    }
    // Sin política que aplique: se aprueba sola y se contabiliza ahora.
    const posted = await this.ledger.post(document, expected, staffRef(staff), now);
    if (posted.ok) return ok(this.ref(document));
    const failed = InventoryDocument.rehydrate({ ...document.snapshot(), version: expected });
    failed.cancel(`No se pudo contabilizar: ${posted.error.message}`, now);
    await this.documents.save(failed, expected);
    return posted;
  }

  private ref(document: InventoryDocument): DocumentRef {
    const props = document.snapshot();
    return {
      id: props.id,
      number: props.number,
      status: props.status,
      approvalRequestId: props.approvalRequestId,
    };
  }

  private async estimatedValue(document: InventoryDocument): Promise<number> {
    const lines = document.snapshot().lines;
    const costs = await this.documents.averageCosts([...new Set(lines.map((line) => line.variantId))]);
    return Math.round(
      lines.reduce(
        (sum, line) => sum + line.quantity * (line.unitCostCents ?? costs.get(line.variantId) ?? 0),
        0,
      ),
    );
  }

  private async summary(document: InventoryDocument, warehouseCode: string) {
    const props = document.snapshot();
    const units = props.lines.reduce((sum, line) => sum + line.quantity, 0);
    const inbound = props.lines.filter((line) => line.direction === 'in').length;
    return [
      { label: 'Tipo', value: TYPE_LABELS[props.type] },
      { label: 'Almacén', value: warehouseCode },
      { label: 'Motivo', value: props.notes ?? '—' },
      { label: 'Líneas', value: `${props.lines.length} (${inbound} de entrada)` },
      { label: 'Unidades', value: String(units) },
      { label: 'Valor estimado', value: formatSoles(await this.estimatedValue(document)) },
      ...(props.reference === null ? [] : [{ label: 'Referencia', value: props.reference }]),
    ];
  }
}

/**
 * Cuando el motor de aprobaciones cierra la solicitud de un ajuste: aprobada → se contabiliza
 * (si ya no hay stock, se anula con el motivo); rechazada o retirada → se anula. Las aprobadas
 * solas las contabiliza el propio caso de uso.
 */
@EventsHandler(ApprovalRequestClosed)
export class InventoryApprovalReactor implements IEventHandler<ApprovalRequestClosed> {
  private readonly logger = new Logger(InventoryApprovalReactor.name);

  constructor(
    @Inject(INVENTORY_DOCUMENT_REPOSITORY) private readonly documents: InventoryDocumentRepository,
    @Inject(STOCK_LEDGER) private readonly ledger: StockLedger,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: ApprovalRequestClosed): Promise<void> {
    if (event.system !== 'erp' || event.documentType !== APPROVAL_DOCUMENT_TYPE || event.automatic) return;
    try {
      await this.apply(event);
    } catch (error) {
      this.logger.error(`No se pudo aplicar la aprobación ${event.requestId}: ${String(error)}`);
    }
  }

  async apply(event: ApprovalRequestClosed): Promise<void> {
    const document = await this.documents.findById(event.documentId);
    if (document === null || document.status !== 'pending_approval') return;
    if (document.snapshot().approvalRequestId !== event.requestId) return;
    const now = this.clock.now();
    const expected = document.version;
    if (event.outcome === 'approved') {
      const postedBy = event.decidedBy ?? document.snapshot().createdBy;
      const posted = await this.ledger.post(document, expected, postedBy, now);
      if (posted.ok) return;
      const failed = InventoryDocument.rehydrate({ ...document.snapshot(), version: expected });
      failed.cancel(`Aprobado, pero no se pudo contabilizar: ${posted.error.message}`, now);
      await this.documents.save(failed, expected);
      return;
    }
    const label = event.outcome === 'rejected' ? 'Rechazado' : 'Solicitud retirada';
    document.cancel(event.comment === null ? label : `${label}: ${event.comment}`, now);
    await this.documents.save(document, expected);
  }
}

// ─── Almacenes ───────────────────────────────────────────────────────────────

export class CreateWarehouseCommand {
  constructor(readonly input: NewWarehouse) {}
}

@CommandHandler(CreateWarehouseCommand)
export class CreateWarehouseHandler implements ICommandHandler<
  CreateWarehouseCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(WAREHOUSE_REPOSITORY) private readonly warehouses: WarehouseRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input }: CreateWarehouseCommand): Promise<Result<{ id: string }, DomainError>> {
    const valid = validateNewWarehouse(input);
    if (!valid.ok) return valid;
    const id = this.ids.next();
    const created = await this.warehouses.create(id, valid.value, {
      general: this.ids.next(),
      quarantine: this.ids.next(),
    });
    return created.ok ? ok({ id }) : created;
  }
}

export class UpdateWarehouseCommand {
  constructor(
    readonly warehouseId: string,
    readonly settings: WarehouseSettings,
  ) {}
}

@CommandHandler(UpdateWarehouseCommand)
export class UpdateWarehouseHandler implements ICommandHandler<
  UpdateWarehouseCommand,
  Result<void, DomainError>
> {
  constructor(
    @Inject(WAREHOUSE_REPOSITORY) private readonly warehouses: WarehouseRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ warehouseId, settings }: UpdateWarehouseCommand): Promise<Result<void, DomainError>> {
    const valid = validateWarehouseSettings(settings);
    if (!valid.ok) return valid;
    if ((await this.warehouses.findById(warehouseId)) === null) {
      return err(DomainError.notFound('inventory.warehouse_not_found', 'El almacén no existe'));
    }
    await this.warehouses.update(warehouseId, valid.value, this.clock.now());
    return ok(undefined);
  }
}

export class AddLocationCommand {
  constructor(
    readonly warehouseId: string,
    readonly code: string,
    readonly name: string | null,
    readonly kind: LocationKind,
  ) {}
}

@CommandHandler(AddLocationCommand)
export class AddLocationHandler implements ICommandHandler<
  AddLocationCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(WAREHOUSE_REPOSITORY) private readonly warehouses: WarehouseRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: AddLocationCommand): Promise<Result<{ id: string }, DomainError>> {
    const code = normalizeCode(command.code, 40);
    if (code === null) {
      return err(
        DomainError.validation(
          'inventory.invalid_code',
          'El código admite letras, números, guion y guion bajo',
        ),
      );
    }
    const name = command.name?.trim() ?? '';
    if (name.length > 120) {
      return err(DomainError.validation('inventory.invalid_name', 'El nombre admite hasta 120 caracteres'));
    }
    if ((await this.warehouses.findById(command.warehouseId)) === null) {
      return err(DomainError.notFound('inventory.warehouse_not_found', 'El almacén no existe'));
    }
    const id = this.ids.next();
    const added = await this.warehouses.addLocation({
      id,
      warehouseId: command.warehouseId,
      code,
      name: name.length > 0 ? name : null,
      kind: command.kind,
    });
    return added.ok ? ok({ id }) : added;
  }
}
