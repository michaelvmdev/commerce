import { Inject, Logger } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { formatSoles } from '../../../shared/application/formatting';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  ApprovalRequestClosed,
  type ApprovalRef,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { type GoodsReceiptProps, type ReceiptInput } from '../domain/goods-receipt';
import {
  type Incoterm,
  type OrderHeaderInput,
  type OrderLineInput,
  PURCHASE_ORDER_APPROVAL,
  PurchaseOrder,
  type PurchaseOrderStatus,
} from '../domain/purchase-order';
import { type PurchaseCurrency } from '../domain/supplier';
import {
  GOODS_RECEIVING,
  type GoodsReceiptFilter,
  type GoodsReceiptRow,
  type GoodsReceiptView,
  type GoodsReceiving,
  type Page,
  PURCHASE_ORDER_REPOSITORY,
  type PurchaseOrderFilter,
  type PurchaseOrderRepository,
  type PurchaseOrderRow,
  type PurchaseOrderView,
  PURCHASING_DIRECTORY,
  PURCHASING_QUERIES,
  type PurchasingDirectory,
  type PurchasingQueries,
  SUPPLIER_REPOSITORY,
  type SupplierRepository,
} from './ports';
import { BANK_ACCOUNT_APPROVAL } from './supplier-commands';

export interface OrderRef {
  readonly id: string;
  readonly number: string;
  readonly status: PurchaseOrderStatus;
  readonly version: number;
}

const orderNotFound = () =>
  err(DomainError.notFound('purchasing.order_not_found', 'No encontramos esa orden de compra'));

const orderVersionMismatch = (current: number) =>
  err(
    DomainError.conflict('purchasing.version_mismatch', 'Otro usuario modificó la orden: recárgala', {
      version: current,
    }),
  );

const refOf = (order: PurchaseOrder): OrderRef => ({
  id: order.id,
  number: order.snapshot().number,
  status: order.status,
  version: order.version,
});

/** Lo que llega del front: SKU y cantidades; la descripción y el plazo tienen valores por defecto. */
export interface OrderRequest {
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly currency: PurchaseCurrency | null;
  readonly exchangeRate: string | null;
  readonly paymentTermsDays: number | null;
  readonly expectedAt: string | null;
  readonly deliveryAddress: string | null;
  readonly notes: string | null;
  readonly incoterm?: string | null;
  readonly lines: readonly (Omit<OrderLineInput, 'description'> & { readonly description: string | null })[];
}

interface PreparedOrder {
  readonly header: OrderHeaderInput;
  readonly lines: OrderLineInput[];
  readonly igvRateBasisPoints: number;
}

/**
 * Valida contra otros módulos (proveedor activo, almacén activo, SKUs existentes, IGV vigente,
 * tipo de cambio) y completa los valores por defecto del proveedor.
 */
async function prepare(
  request: OrderRequest,
  suppliers: SupplierRepository,
  directory: PurchasingDirectory,
  now: Date,
): Promise<Result<PreparedOrder, DomainError>> {
  const supplier = await suppliers.findById(request.supplierId);
  if (supplier === null) {
    return err(DomainError.validation('purchasing.supplier_not_found', 'El proveedor no existe'));
  }
  const buyable = supplier.canBuyFrom();
  if (!buyable.ok) return buyable;
  const warehouse = await directory.warehouse(request.warehouseId);
  if (warehouse === null) {
    return err(DomainError.validation('purchasing.warehouse_not_found', 'El almacén no existe'));
  }
  if (!warehouse.isActive) {
    return err(DomainError.businessRule('purchasing.warehouse_inactive', 'El almacén está inactivo'));
  }
  const ids = [...new Set(request.lines.map((line) => line.variantId))];
  const variants = new Map((await directory.variants(ids)).map((variant) => [variant.id, variant]));
  const unknown = ids.filter((id) => {
    const variant = variants.get(id);
    return variant === undefined || !variant.purchasable;
  });
  if (unknown.length > 0) {
    return err(
      DomainError.validation(
        'purchasing.variant_not_found',
        'Hay SKUs que no existen, están archivados o no se compran',
        {
          variantIds: unknown,
        },
      ),
    );
  }
  const today = limaDate(now);
  const igvRateBasisPoints = await directory.igvRateBasisPoints(today);
  if (igvRateBasisPoints === null) {
    return err(
      DomainError.conflict('purchasing.igv_rate_missing', `No hay una tasa de IGV vigente el ${today}`),
    );
  }
  const s = supplier.snapshot();
  const currency = request.currency ?? s.currency;
  const exchangeRate =
    currency === 'USD' ? (request.exchangeRate ?? (await directory.exchangeRate('USD', today))) : null;
  return ok({
    header: {
      supplierId: s.id,
      warehouseId: warehouse.id,
      currency,
      exchangeRate,
      paymentTermsDays: request.paymentTermsDays ?? s.paymentTermsDays,
      expectedAt: request.expectedAt,
      deliveryAddress: request.deliveryAddress,
      notes: request.notes,
      incoterm: (request.incoterm ?? null) as Incoterm | null,
    },
    lines: request.lines.map((line) => {
      const variant = variants.get(line.variantId);
      return {
        ...line,
        description:
          line.description ?? `${variant?.productName ?? ''} (${variant?.sku ?? ''})`.slice(0, 250),
      };
    }),
    igvRateBasisPoints,
  });
}

// ─── Borrador ────────────────────────────────────────────────────────────────

export class CreatePurchaseOrderCommand {
  constructor(
    readonly request: OrderRequest,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(CreatePurchaseOrderCommand)
export class CreatePurchaseOrderHandler implements ICommandHandler<
  CreatePurchaseOrderCommand,
  Result<OrderRef, DomainError>
> {
  constructor(
    @Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
    @Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
    @Inject(PURCHASING_DIRECTORY) private readonly directory: PurchasingDirectory,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CreatePurchaseOrderCommand): Promise<Result<OrderRef, DomainError>> {
    const now = this.clock.now();
    const prepared = await prepare(command.request, this.suppliers, this.directory, now);
    if (!prepared.ok) return prepared;
    const created = PurchaseOrder.create({
      id: this.ids.next(),
      number: await this.orders.nextNumber(),
      header: prepared.value.header,
      lines: prepared.value.lines,
      lineIds: prepared.value.lines.map(() => this.ids.next()),
      igvRateBasisPoints: prepared.value.igvRateBasisPoints,
      createdByUserId: command.staff.userId,
      now,
    });
    if (!created.ok) return created;
    await this.orders.create(created.value);
    return ok(refOf(created.value));
  }
}

export class UpdatePurchaseOrderCommand {
  constructor(
    readonly orderId: string,
    readonly version: number,
    readonly request: OrderRequest,
  ) {}
}

@CommandHandler(UpdatePurchaseOrderCommand)
export class UpdatePurchaseOrderHandler implements ICommandHandler<
  UpdatePurchaseOrderCommand,
  Result<OrderRef, DomainError>
> {
  constructor(
    @Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
    @Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
    @Inject(PURCHASING_DIRECTORY) private readonly directory: PurchasingDirectory,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: UpdatePurchaseOrderCommand): Promise<Result<OrderRef, DomainError>> {
    const order = await this.orders.findById(command.orderId);
    if (order === null) return orderNotFound();
    if (order.version !== command.version) return orderVersionMismatch(order.version);
    const prepared = await prepare(command.request, this.suppliers, this.directory, this.clock.now());
    if (!prepared.ok) return prepared;
    const updated = order.update({
      header: prepared.value.header,
      lines: prepared.value.lines,
      lineIds: prepared.value.lines.map(() => this.ids.next()),
      igvRateBasisPoints: prepared.value.igvRateBasisPoints,
    });
    if (!updated.ok) return updated;
    if (!(await this.orders.save(order, command.version))) return orderVersionMismatch(command.version);
    return ok(refOf(order));
  }
}

// ─── Aprobación ──────────────────────────────────────────────────────────────

export class SubmitPurchaseOrderCommand {
  constructor(
    readonly orderId: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Pide la aprobación por monto (doc 14 §4.3, política `purchase_order` sobre el total con IGV en
 * soles). Sin política aplicable queda aprobada al instante. Retirar = cancelar la solicitud en
 * `/approvals/requests/:id/cancel` (vuelve a borrador).
 */
@CommandHandler(SubmitPurchaseOrderCommand)
export class SubmitPurchaseOrderHandler implements ICommandHandler<
  SubmitPurchaseOrderCommand,
  Result<OrderRef, DomainError>
> {
  constructor(
    @Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
    @Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
    @Inject(PURCHASING_DIRECTORY) private readonly directory: PurchasingDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly commandBus: CommandBus,
  ) {}

  async execute(command: SubmitPurchaseOrderCommand): Promise<Result<OrderRef, DomainError>> {
    const order = await this.orders.findById(command.orderId);
    if (order === null) return orderNotFound();
    if (order.version !== command.version) return orderVersionMismatch(order.version);
    const props = order.snapshot();
    if (props.status !== 'draft') {
      return err(
        DomainError.conflict(
          'purchasing.invalid_order_status',
          `La orden ya está en estado ${props.status}`,
          {
            status: props.status,
          },
        ),
      );
    }
    const supplier = await this.suppliers.findById(props.supplierId);
    if (supplier === null)
      return err(DomainError.notFound('purchasing.supplier_not_found', 'El proveedor no existe'));
    const buyable = supplier.canBuyFrom();
    if (!buyable.ok) return buyable;
    const warehouse = await this.directory.warehouse(props.warehouseId);
    const by = { userId: command.staff.userId, name: command.staff.name };
    const total =
      props.currency === 'PEN'
        ? formatSoles(props.totalCents)
        : `US$ ${(props.totalCents / 100).toFixed(2)} (${formatSoles(order.totalPenCents)} a ${props.exchangeRate})`;
    const approval: Result<ApprovalRef, DomainError> = await this.commandBus.execute(
      new RequestApprovalCommand({
        documentType: PURCHASE_ORDER_APPROVAL,
        documentId: order.id,
        documentVersion: order.version,
        title: `OC ${props.number} — ${supplier.snapshot().legalName}`,
        summary: [
          {
            label: 'Proveedor',
            value: `${supplier.snapshot().legalName} (${supplier.snapshot().documentNumber})`,
          },
          {
            label: 'Almacén',
            value: warehouse === null ? props.warehouseId : `${warehouse.code} · ${warehouse.name}`,
          },
          { label: 'Total con IGV', value: total },
          { label: 'Líneas', value: String(props.lines.length) },
          {
            label: 'Plazo de pago',
            value: props.paymentTermsDays === 0 ? 'Contado' : `${props.paymentTermsDays} días`,
          },
          { label: 'Entrega esperada', value: props.expectedAt ?? '—' },
        ],
        amountCents: order.totalPenCents,
        currency: 'PEN',
        discountPercent: null,
        requestedBy: by,
      }),
    );
    if (!approval.ok) return approval;
    const awaiting = order.awaitApproval(approval.value.id);
    if (!awaiting.ok) return awaiting;
    if (approval.value.status === 'approved') order.approve(this.clock.now());
    if (!(await this.orders.save(order, command.version))) {
      if (approval.value.status === 'pending') {
        await this.commandBus.execute(
          new CancelApprovalCommand(
            approval.value.id,
            approval.value.version,
            'La orden cambió',
            command.staff,
          ),
        );
      }
      return orderVersionMismatch(command.version);
    }
    return ok(refOf(order));
  }
}

/**
 * Reacciona al cierre de las solicitudes de compras: orden aprobada → `approved`; rechazada o
 * retirada → borrador con el comentario. Cuenta bancaria aprobada → verificada; si no, rechazada.
 * Las automáticas ya se resolvieron al pedirlas.
 */
@EventsHandler(ApprovalRequestClosed)
export class PurchasingApprovalReactor implements IEventHandler<ApprovalRequestClosed> {
  private readonly logger = new Logger(PurchasingApprovalReactor.name);

  constructor(
    @Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
    @Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: ApprovalRequestClosed): Promise<void> {
    if (event.system !== 'erp' || event.automatic) return;
    try {
      if (event.documentType === PURCHASE_ORDER_APPROVAL) await this.applyToOrder(event);
      if (event.documentType === BANK_ACCOUNT_APPROVAL) await this.applyToBankAccount(event);
    } catch (error) {
      this.logger.error(`No se pudo aplicar la aprobación ${event.requestId}: ${String(error)}`);
    }
  }

  async applyToOrder(event: ApprovalRequestClosed): Promise<void> {
    const order = await this.orders.findById(event.documentId);
    if (order === null || order.status !== 'pending_approval') return;
    if (order.snapshot().approvalRequestId !== event.requestId) return;
    const expected = order.version;
    if (event.outcome === 'approved') {
      order.approve(this.clock.now());
    } else {
      const label = event.outcome === 'rejected' ? 'Rechazada' : 'Solicitud retirada';
      order.returnToDraft(event.comment === null ? label : `${label}: ${event.comment}`);
    }
    await this.orders.save(order, expected);
  }

  async applyToBankAccount(event: ApprovalRequestClosed): Promise<void> {
    const supplier = await this.suppliers.findByBankAccount(event.documentId);
    if (supplier === null) return;
    const expected = supplier.version;
    const resolved = supplier.resolveBankAccount(
      event.documentId,
      event.outcome === 'approved' ? 'verified' : 'rejected',
      event.decidedBy,
      this.clock.now(),
    );
    if (resolved.ok) await this.suppliers.save(supplier, expected);
  }
}

// ─── Envío, anulación y cierre ───────────────────────────────────────────────

type Transition = 'send' | 'cancel' | 'close_short';

export class ChangePurchaseOrderStatusCommand {
  constructor(
    readonly orderId: string,
    readonly version: number,
    readonly transition: Transition,
    readonly reason: string | null,
  ) {}
}

/** Enviar al proveedor, anular (sin recepciones) o cerrar con faltante. */
@CommandHandler(ChangePurchaseOrderStatusCommand)
export class ChangePurchaseOrderStatusHandler implements ICommandHandler<
  ChangePurchaseOrderStatusCommand,
  Result<OrderRef, DomainError>
> {
  constructor(
    @Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: ChangePurchaseOrderStatusCommand): Promise<Result<OrderRef, DomainError>> {
    const order = await this.orders.findById(command.orderId);
    if (order === null) return orderNotFound();
    if (order.version !== command.version) return orderVersionMismatch(order.version);
    const now = this.clock.now();
    const reason = command.reason ?? '';
    const changed =
      command.transition === 'send'
        ? order.send(now)
        : command.transition === 'cancel'
          ? order.cancel(reason, now)
          : order.closeShort(reason, now);
    if (!changed.ok) return changed;
    if (!(await this.orders.save(order, command.version))) return orderVersionMismatch(command.version);
    return ok(refOf(order));
  }
}

// ─── Recepción ───────────────────────────────────────────────────────────────

export class ReceiveGoodsCommand {
  constructor(
    readonly orderId: string,
    readonly version: number,
    readonly receipt: ReceiptInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Recepción contra la orden (doc 14 §5): lo aceptado entra al stock con `purchase_receipt` al costo
 * de la orden; la orden pasa a parcial o recibida.
 */
@CommandHandler(ReceiveGoodsCommand)
export class ReceiveGoodsHandler implements ICommandHandler<
  ReceiveGoodsCommand,
  Result<{ receipt: GoodsReceiptProps; orderVersion: number }, DomainError>
> {
  constructor(
    @Inject(GOODS_RECEIVING) private readonly receiving: GoodsReceiving,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    command: ReceiveGoodsCommand,
  ): Promise<Result<{ receipt: GoodsReceiptProps; orderVersion: number }, DomainError>> {
    return this.receiving.receive({
      orderId: command.orderId,
      expectedVersion: command.version,
      receipt: command.receipt,
      staff: { userId: command.staff.userId, name: command.staff.name },
      now: this.clock.now(),
    });
  }
}

// ─── Consultas ───────────────────────────────────────────────────────────────

export class ListPurchaseOrdersQuery {
  constructor(readonly filter: PurchaseOrderFilter) {}
}

@QueryHandler(ListPurchaseOrdersQuery)
export class ListPurchaseOrdersHandler implements IQueryHandler<
  ListPurchaseOrdersQuery,
  Page<PurchaseOrderRow>
> {
  constructor(@Inject(PURCHASING_QUERIES) private readonly queries: PurchasingQueries) {}

  execute(query: ListPurchaseOrdersQuery): Promise<Page<PurchaseOrderRow>> {
    return this.queries.listOrders(query.filter);
  }
}

export class GetPurchaseOrderQuery {
  constructor(readonly orderId: string) {}
}

@QueryHandler(GetPurchaseOrderQuery)
export class GetPurchaseOrderHandler implements IQueryHandler<
  GetPurchaseOrderQuery,
  Result<PurchaseOrderView, DomainError>
> {
  constructor(@Inject(PURCHASING_QUERIES) private readonly queries: PurchasingQueries) {}

  async execute(query: GetPurchaseOrderQuery): Promise<Result<PurchaseOrderView, DomainError>> {
    const view = await this.queries.order(query.orderId);
    return view === null ? orderNotFound() : ok(view);
  }
}

export class ListGoodsReceiptsQuery {
  constructor(readonly filter: GoodsReceiptFilter) {}
}

@QueryHandler(ListGoodsReceiptsQuery)
export class ListGoodsReceiptsHandler implements IQueryHandler<
  ListGoodsReceiptsQuery,
  Page<GoodsReceiptRow>
> {
  constructor(@Inject(PURCHASING_QUERIES) private readonly queries: PurchasingQueries) {}

  execute(query: ListGoodsReceiptsQuery): Promise<Page<GoodsReceiptRow>> {
    return this.queries.listReceipts(query.filter);
  }
}

export class GetGoodsReceiptQuery {
  constructor(readonly receiptId: string) {}
}

@QueryHandler(GetGoodsReceiptQuery)
export class GetGoodsReceiptHandler implements IQueryHandler<
  GetGoodsReceiptQuery,
  Result<GoodsReceiptView, DomainError>
> {
  constructor(@Inject(PURCHASING_QUERIES) private readonly queries: PurchasingQueries) {}

  async execute(query: GetGoodsReceiptQuery): Promise<Result<GoodsReceiptView, DomainError>> {
    const view = await this.queries.receipt(query.receiptId);
    return view === null
      ? err(DomainError.notFound('purchasing.receipt_not_found', 'No encontramos esa recepción'))
      : ok(view);
  }
}
