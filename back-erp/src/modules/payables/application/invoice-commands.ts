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
import { UploadFile } from '@commerce/files';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { formatSoles } from '../../../shared/application/formatting';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  ApprovalRequestClosed,
  type ApprovalRef,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { parseDecimal, toPenCents } from '../../purchasing/domain/amounts';
import { matchInvoice } from '../domain/matching';
import {
  APPROVAL_DOCUMENT_TYPE,
  DISCONFORMITY_BUSINESS_DAYS,
  type InvoiceMatchStatus,
  type InvoiceStatus,
  lastDayOfMonth,
  SupplierInvoice,
} from '../domain/supplier-invoice';
import { readUblInvoice } from '../domain/ubl-invoice';
import { decodeXml } from '../domain/xml';
import {
  type AgingBucket,
  type DetractionFilter,
  type DetractionRow,
  type InvoiceFilter,
  type InvoiceRow,
  type InvoiceView,
  type OrderForMatch,
  type OrderLineSnapshot,
  type Page,
  PAYABLES_DIRECTORY,
  PAYABLES_QUERIES,
  type PayableFilter,
  type PayableRow,
  type PayablesDirectory,
  type PayablesQueries,
  SUPPLIER_INVOICE_REPOSITORY,
  type SupplierInvoiceRepository,
} from './ports';

export interface InvoiceRef {
  readonly id: string;
  readonly number: string;
  readonly status: InvoiceStatus;
  readonly matchStatus: InvoiceMatchStatus;
  readonly approval: string | null;
  readonly version: number;
}

/** Plazo de conservación del XML (⚠️ validar con el contador: libros y comprobantes). */
export const FISCAL_FILE_RETENTION_YEARS = 10;
/** Estados de la OC que admiten facturas. */
const INVOICEABLE_ORDER = new Set(['approved', 'sent', 'partially_received', 'received', 'closed_short']);

const refOf = (invoice: SupplierInvoice): InvoiceRef => {
  const props = invoice.toProps();
  return {
    id: props.id,
    number: invoice.number,
    status: props.status,
    matchStatus: props.matchStatus,
    approval: props.approval,
    version: props.version,
  };
};

const invoiceNotFound = () =>
  err(DomainError.notFound('payables.invoice_not_found', 'La factura de proveedor no existe'));

const versionMismatch = (expected: number) =>
  err(
    DomainError.conflict('payables.version_mismatch', 'La factura cambió desde que la abriste; recárgala', {
      expectedVersion: expected,
    }),
  );

export interface UploadedXml {
  readonly originalName: string;
  readonly content: Uint8Array;
}

export interface LineMappingInput {
  readonly lineNumber: number;
  readonly purchaseOrderLineId: string;
}

/**
 * Registra una factura de proveedor (tipo 01) desde su XML: dirigida a nuestro RUC, de un
 * proveedor registrado, única, con totales que cuadran; match de 3 vías contra la OC indicada,
 * cuenta por pagar con cuotas y detracción. Si no cuadra o es un gasto sin OC, pide aprobación.
 */
export class RegisterSupplierInvoiceCommand {
  constructor(
    readonly file: UploadedXml,
    readonly purchaseOrderId: string | null,
    readonly lineMapping: readonly LineMappingInput[],
    readonly notes: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Pide la aprobación de la factura y aplica la automática. Guarda con `expectedVersion`. */
async function requestInvoiceApproval(
  deps: {
    readonly commandBus: CommandBus;
    readonly invoices: SupplierInvoiceRepository;
  },
  invoice: SupplierInvoice,
  expectedVersion: number,
  context: {
    readonly supplierName: string;
    readonly orderNumber: string | null;
    readonly staff: AuthenticatedStaff;
  },
): Promise<Result<InvoiceRef, DomainError>> {
  const props = invoice.toProps();
  const exceptions = props.lines.filter((line) => line.match !== null && line.match.result !== 'match');
  const amount =
    props.currency === 'PEN' || props.exchangeRate === null
      ? { amountCents: props.totalCents, currency: props.currency }
      : {
          amountCents: toPenCents(props.totalCents, parseDecimal(props.exchangeRate, 6) ?? 0n),
          currency: 'PEN' as const,
        };
  const total =
    props.currency === 'PEN' ? formatSoles(props.totalCents) : `US$ ${(props.totalCents / 100).toFixed(2)}`;
  const approval: Result<ApprovalRef, DomainError> = await deps.commandBus.execute(
    new RequestApprovalCommand({
      documentType: APPROVAL_DOCUMENT_TYPE,
      documentId: props.id,
      documentVersion: props.version,
      title: `Factura ${invoice.number} — ${context.supplierName}`,
      summary: [
        { label: 'Proveedor', value: context.supplierName },
        { label: 'Motivo', value: invoice.approvalReason },
        { label: 'Total', value: total },
        { label: 'Orden de compra', value: context.orderNumber ?? 'Sin OC' },
        {
          label: 'Líneas con diferencias',
          value:
            exceptions.length === 0
              ? '—'
              : exceptions.map((line) => `${line.lineNumber}: ${line.match?.result}`).join(', '),
        },
        { label: 'Forma de pago', value: props.paymentForm === 'credito' ? 'Crédito' : 'Contado' },
      ],
      ...amount,
      discountPercent: null,
      requestedBy: { userId: context.staff.userId, name: context.staff.name },
    }),
  );
  if (!approval.ok) return approval;
  invoice.linkApproval(approval.value.id);
  if (approval.value.status === 'approved') invoice.approvalClosed(approval.value.id, 'approved', null);
  if (!(await deps.invoices.save(invoice, expectedVersion))) {
    if (approval.value.status === 'pending') {
      await deps.commandBus.execute(
        new CancelApprovalCommand(
          approval.value.id,
          approval.value.version,
          'La factura cambió',
          context.staff,
        ),
      );
    }
    return versionMismatch(expectedVersion);
  }
  return ok(refOf(invoice));
}

function orderSnapshot(invoice: SupplierInvoice, order: OrderForMatch | null): OrderLineSnapshot[] {
  if (order === null) return [];
  const added = new Map<string, number>();
  for (const line of invoice.toProps().lines) {
    const orderLineId = line.match?.purchaseOrderLineId ?? null;
    if (orderLineId !== null)
      added.set(orderLineId, (added.get(orderLineId) ?? 0) + line.quantityTenThousandths);
  }
  return order.lines
    .filter((line) => added.has(line.id))
    .map((line) => ({
      orderLineId: line.id,
      quantityInvoiced: line.quantityInvoiced,
      addTenThousandths: added.get(line.id) ?? 0,
    }));
}

@CommandHandler(RegisterSupplierInvoiceCommand)
export class RegisterSupplierInvoiceHandler implements ICommandHandler<
  RegisterSupplierInvoiceCommand,
  Result<InvoiceRef, DomainError>
> {
  constructor(
    @Inject(SUPPLIER_INVOICE_REPOSITORY) private readonly invoices: SupplierInvoiceRepository,
    @Inject(PAYABLES_DIRECTORY) private readonly directory: PayablesDirectory,
    private readonly upload: UploadFile,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: RegisterSupplierInvoiceCommand): Promise<Result<InvoiceRef, DomainError>> {
    const text = decodeXml(command.file.content);
    if (!text.ok) return text;
    const ubl = readUblInvoice(text.value);
    if (!ubl.ok) return ubl;
    const invoiceData = ubl.value;

    const companyRuc = await this.directory.companyRuc();
    if (companyRuc === null) {
      return err(
        DomainError.conflict(
          'payables.company_missing',
          'Faltan los datos de la empresa (RUC) en la configuración',
        ),
      );
    }
    if (invoiceData.customerDocumentType !== '6' || invoiceData.customerDocumentNumber !== companyRuc) {
      return err(
        DomainError.businessRule('payables.not_addressed_to_us', 'La factura no está emitida a nuestro RUC', {
          customer: invoiceData.customerDocumentNumber,
        }),
      );
    }
    const supplier = await this.directory.supplierByRuc(invoiceData.supplierRuc);
    if (supplier === null) {
      return err(
        DomainError.businessRule(
          'payables.supplier_not_registered',
          'El emisor no está registrado como proveedor',
          {
            ruc: invoiceData.supplierRuc,
            name: invoiceData.supplierName,
          },
        ),
      );
    }
    if (supplier.status === 'prospect' || supplier.status === 'inactive') {
      return err(
        DomainError.businessRule('payables.supplier_not_active', 'El proveedor no está activo', {
          status: supplier.status,
        }),
      );
    }
    if (
      await this.invoices.exists(supplier.id, invoiceData.docCode, invoiceData.series, invoiceData.number)
    ) {
      return this.duplicate(`${invoiceData.series}-${invoiceData.number}`);
    }

    const order = await this.loadOrder(command, supplier.id);
    if (!order.ok) return order;
    const matches =
      order.value === null
        ? null
        : matchInvoice({
            lines: invoiceData.lines,
            orderLines: order.value.lines,
            sameCurrency: order.value.currency === invoiceData.currency,
            explicit: new Map(command.lineMapping.map((m) => [m.lineNumber, m.purchaseOrderLineId])),
            tolerance: await this.directory.matchTolerance(invoiceData.issueDate),
          });

    const now = this.clock.now();
    const today = limaDate(now);
    const detractionRule =
      invoiceData.detraction === null
        ? null
        : await this.directory.detractionRule(invoiceData.detraction.code, invoiceData.issueDate);
    const detractionDueDate =
      detractionRule === null
        ? null
        : await this.directory.addBusinessDays(
            lastDayOfMonth(today),
            await this.directory.detractionDepositBusinessDays(today),
          );
    const registered = SupplierInvoice.register({
      ubl: invoiceData,
      supplierId: supplier.id,
      purchaseOrderId: order.value?.id ?? null,
      matches,
      exchangeRate:
        invoiceData.currency === 'USD' ? await this.directory.exchangeRate(invoiceData.issueDate) : null,
      detractionRule,
      detractionDueDate,
      conformityDeadline:
        invoiceData.paymentForm === 'credito'
          ? await this.directory.addBusinessDays(today, DISCONFORMITY_BUSINESS_DAYS)
          : null,
      notes: command.notes,
      createdBy: command.staff.userId,
      now,
      newId: () => this.ids.next(),
    });
    if (!registered.ok) return registered;
    const invoice = registered.value;

    const retentionUntil = new Date(now);
    retentionUntil.setUTCFullYear(retentionUntil.getUTCFullYear() + FISCAL_FILE_RETENTION_YEARS);
    const stored = await this.upload.execute({
      originalName: command.file.originalName,
      contentType: 'application/xml',
      content: command.file.content,
      classification: 'fiscal',
      owner: { type: 'supplier_invoice', id: invoice.id },
      uploadedBy: { type: 'user', id: command.staff.userId },
      retentionUntil,
    });
    if (!stored.ok) return stored;

    const outcome = await this.invoices.create(invoice, stored.value.id, orderSnapshot(invoice, order.value));
    if (outcome !== 'created') {
      // El XML queda sin factura: es fiscal y no se borra antes de su plazo (carrera poco probable).
      if (outcome === 'duplicate') return this.duplicate(invoice.number);
      return err(
        DomainError.conflict(
          'payables.order_changed',
          'Otra factura de la misma OC se registró a la vez; reintenta',
        ),
      );
    }
    if (!invoice.needsApproval) return ok(refOf(invoice));
    return requestInvoiceApproval(
      { commandBus: this.commandBus, invoices: this.invoices },
      invoice,
      invoice.version,
      { supplierName: supplier.legalName, orderNumber: order.value?.number ?? null, staff: command.staff },
    );
  }

  private duplicate(number: string) {
    return err(DomainError.conflict('payables.invoice_exists', `La factura ${number} ya está registrada`));
  }

  private async loadOrder(
    command: RegisterSupplierInvoiceCommand,
    supplierId: string,
  ): Promise<Result<OrderForMatch | null, DomainError>> {
    if (command.purchaseOrderId === null) {
      return command.lineMapping.length === 0
        ? ok(null)
        : err(DomainError.validation('payables.order_required', 'Indica la orden de compra de las líneas'));
    }
    const order = await this.directory.orderForMatch(command.purchaseOrderId);
    if (order === null || order.supplierId !== supplierId) {
      return err(
        DomainError.businessRule('payables.order_mismatch', 'La orden de compra no es de este proveedor'),
      );
    }
    if (!INVOICEABLE_ORDER.has(order.status)) {
      return err(
        DomainError.businessRule(
          'payables.order_not_invoiceable',
          `La orden está en estado ${order.status}`,
          {
            status: order.status,
          },
        ),
      );
    }
    return ok(order);
  }
}

// ─── Aprobación ──────────────────────────────────────────────────────────────

export class RequestSupplierInvoiceApprovalCommand {
  constructor(
    readonly invoiceId: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(RequestSupplierInvoiceApprovalCommand)
export class RequestSupplierInvoiceApprovalHandler implements ICommandHandler<
  RequestSupplierInvoiceApprovalCommand,
  Result<InvoiceRef, DomainError>
> {
  constructor(
    @Inject(SUPPLIER_INVOICE_REPOSITORY) private readonly invoices: SupplierInvoiceRepository,
    @Inject(PAYABLES_DIRECTORY) private readonly directory: PayablesDirectory,
    private readonly commandBus: CommandBus,
  ) {}

  async execute(command: RequestSupplierInvoiceApprovalCommand): Promise<Result<InvoiceRef, DomainError>> {
    const invoice = await this.invoices.findById(command.invoiceId);
    if (invoice === null) return invoiceNotFound();
    if (invoice.version !== command.version) return versionMismatch(command.version);
    const again = invoice.requestApprovalAgain();
    if (!again.ok) return again;
    const props = invoice.toProps();
    const order =
      props.purchaseOrderId === null ? null : await this.directory.orderForMatch(props.purchaseOrderId);
    const supplierName = await this.supplierName(props.supplierId);
    return requestInvoiceApproval(
      { commandBus: this.commandBus, invoices: this.invoices },
      invoice,
      command.version,
      {
        supplierName,
        orderNumber: order?.number ?? null,
        staff: command.staff,
      },
    );
  }

  private async supplierName(supplierId: string): Promise<string> {
    return (await this.directory.supplierById(supplierId))?.legalName ?? supplierId;
  }
}

/**
 * Aplica el cierre de la solicitud `supplier_invoice`: aprobada → lista para pagar (salvo
 * disconformidad); rechazada o retirada → retenida con el motivo. Las automáticas ya se aplicaron.
 */
@EventsHandler(ApprovalRequestClosed)
export class PayablesApprovalReactor implements IEventHandler<ApprovalRequestClosed> {
  private readonly logger = new Logger(PayablesApprovalReactor.name);

  constructor(@Inject(SUPPLIER_INVOICE_REPOSITORY) private readonly invoices: SupplierInvoiceRepository) {}

  async handle(event: ApprovalRequestClosed): Promise<void> {
    if (event.system !== 'erp' || event.automatic || event.documentType !== APPROVAL_DOCUMENT_TYPE) return;
    try {
      const invoice = await this.invoices.findById(event.documentId);
      if (invoice === null) return;
      const expected = invoice.version;
      if (invoice.approvalClosed(event.requestId, event.outcome, event.comment)) {
        await this.invoices.save(invoice, expected);
      }
    } catch (error) {
      this.logger.error(`No se pudo aplicar la aprobación ${event.requestId}: ${String(error)}`);
    }
  }
}

// ─── Disconformidad, anulación y detracción ─────────────────────────────────

export type InvoiceChange =
  | { readonly kind: 'disconformity'; readonly reason: string }
  | { readonly kind: 'cancel'; readonly reason: string };

export class ChangeSupplierInvoiceCommand {
  constructor(
    readonly invoiceId: string,
    readonly version: number,
    readonly change: InvoiceChange,
  ) {}
}

@CommandHandler(ChangeSupplierInvoiceCommand)
export class ChangeSupplierInvoiceHandler implements ICommandHandler<
  ChangeSupplierInvoiceCommand,
  Result<InvoiceRef, DomainError>
> {
  constructor(
    @Inject(SUPPLIER_INVOICE_REPOSITORY) private readonly invoices: SupplierInvoiceRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: ChangeSupplierInvoiceCommand): Promise<Result<InvoiceRef, DomainError>> {
    const invoice = await this.invoices.findById(command.invoiceId);
    if (invoice === null) return invoiceNotFound();
    if (invoice.version !== command.version) return versionMismatch(command.version);
    const now = this.clock.now();
    const changed =
      command.change.kind === 'disconformity'
        ? invoice.registerDisconformity(command.change.reason, now)
        : invoice.cancel(command.change.reason, now);
    if (!changed.ok) return changed;
    if (!(await this.invoices.save(invoice, command.version))) return versionMismatch(command.version);
    return ok(refOf(invoice));
  }
}

export class DepositDetractionCommand {
  constructor(
    readonly detractionId: string,
    readonly version: number,
    readonly depositedAt: IsoDate,
    readonly certificateNumber: string,
    readonly depositAccount: string | null,
  ) {}
}

@CommandHandler(DepositDetractionCommand)
export class DepositDetractionHandler implements ICommandHandler<
  DepositDetractionCommand,
  Result<InvoiceRef, DomainError>
> {
  constructor(
    @Inject(SUPPLIER_INVOICE_REPOSITORY) private readonly invoices: SupplierInvoiceRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: DepositDetractionCommand): Promise<Result<InvoiceRef, DomainError>> {
    const invoice = await this.invoices.findByDetraction(command.detractionId);
    if (invoice === null) {
      return err(DomainError.notFound('payables.detraction_not_found', 'La detracción no existe'));
    }
    if (invoice.version !== command.version) return versionMismatch(command.version);
    const deposited = invoice.depositDetraction(
      {
        depositedAt: command.depositedAt,
        certificateNumber: command.certificateNumber,
        depositAccount: command.depositAccount,
      },
      this.clock.now(),
    );
    if (!deposited.ok) return deposited;
    if (!(await this.invoices.save(invoice, command.version))) return versionMismatch(command.version);
    return ok(refOf(invoice));
  }
}

// ─── Consultas ───────────────────────────────────────────────────────────────

export class ListSupplierInvoicesQuery {
  constructor(readonly filter: InvoiceFilter) {}
}

@QueryHandler(ListSupplierInvoicesQuery)
export class ListSupplierInvoicesHandler implements IQueryHandler<
  ListSupplierInvoicesQuery,
  Page<InvoiceRow>
> {
  constructor(@Inject(PAYABLES_QUERIES) private readonly queries: PayablesQueries) {}

  execute({ filter }: ListSupplierInvoicesQuery): Promise<Page<InvoiceRow>> {
    return this.queries.invoices(filter);
  }
}

export class GetSupplierInvoiceQuery {
  constructor(readonly invoiceId: string) {}
}

@QueryHandler(GetSupplierInvoiceQuery)
export class GetSupplierInvoiceHandler implements IQueryHandler<
  GetSupplierInvoiceQuery,
  Result<InvoiceView, DomainError>
> {
  constructor(
    @Inject(PAYABLES_QUERIES) private readonly queries: PayablesQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ invoiceId }: GetSupplierInvoiceQuery): Promise<Result<InvoiceView, DomainError>> {
    const view = await this.queries.invoice(invoiceId, limaDate(this.clock.now()));
    return view === null ? invoiceNotFound() : ok(view);
  }
}

export class ListPayablesQuery {
  constructor(readonly filter: PayableFilter) {}
}

@QueryHandler(ListPayablesQuery)
export class ListPayablesHandler implements IQueryHandler<ListPayablesQuery, Page<PayableRow>> {
  constructor(
    @Inject(PAYABLES_QUERIES) private readonly queries: PayablesQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ filter }: ListPayablesQuery): Promise<Page<PayableRow>> {
    return this.queries.payables(filter, limaDate(this.clock.now()));
  }
}

export class PayablesAgingQuery {}

@QueryHandler(PayablesAgingQuery)
export class PayablesAgingHandler implements IQueryHandler<PayablesAgingQuery, AgingBucket[]> {
  constructor(
    @Inject(PAYABLES_QUERIES) private readonly queries: PayablesQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(): Promise<AgingBucket[]> {
    return this.queries.aging(limaDate(this.clock.now()));
  }
}

export class ListDetractionsQuery {
  constructor(readonly filter: DetractionFilter) {}
}

@QueryHandler(ListDetractionsQuery)
export class ListDetractionsHandler implements IQueryHandler<ListDetractionsQuery, Page<DetractionRow>> {
  constructor(
    @Inject(PAYABLES_QUERIES) private readonly queries: PayablesQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ filter }: ListDetractionsQuery): Promise<Page<DetractionRow>> {
    return this.queries.detractions(filter, limaDate(this.clock.now()));
  }
}
