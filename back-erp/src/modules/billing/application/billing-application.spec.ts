import {
  createIntegrationEvent,
  orderCancelledV1,
  refundCompletedV1,
  type IntegrationEvent,
} from '@commerce/contracts';
import {
  ConcurrencyConflictError,
  type DomainError,
  err,
  FixedClock,
  ok,
  type Result,
  unwrap,
} from '@commerce/kernel';
import { orderPaid } from '../../../../test/support/ecommerce-orders';
import { B2bShipmentDispatched } from '../../sales/application/sales-commands';
import {
  anticipatedWithholding,
  type BillableOrder,
  Invoice,
  type Numbering,
  type SubmissionOutcome,
  type WithholdingRule,
} from '../domain/invoice';
import {
  BackgroundSubmission,
  BillingOrderEvents,
  invoiceIssuedMessage,
  InvoiceSubmitter,
  RetryInvoiceSubmissionCommand,
  RetryInvoiceSubmissionHandler,
} from './billing-commands';
import {
  type BillableOrders,
  type BillableShipment,
  type BillingMessage,
  type ClaimedInvoice,
  type ElectronicDocument,
  type ElectronicInvoicing,
  type InvoiceChange,
  type InvoiceRepository,
  type Issuer,
  type SeriesRequest,
} from './ports';
import {
  AnnulSalesOrderInvoiceCommand,
  AnnulSalesOrderInvoiceHandler,
  CreditSalesOrderLinesCommand,
  CreditSalesOrderLinesHandler,
  IssueSalesOrderInvoiceCommand,
  IssueSalesOrderInvoiceHandler,
} from './sales-order-invoices';
import {
  B2bShipmentBillingReactor,
  IssueShipmentInvoiceCommand,
  IssueShipmentInvoiceHandler,
  PendingShipmentInvoices,
} from './shipment-invoices';

const NOW = new Date('2026-12-16T15:00:00.000Z');
const ORDER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000a001';

class FakeInvoices implements InvoiceRepository {
  readonly invoices = new Map<string, Invoice>();
  readonly requests: SeriesRequest[] = [];
  readonly saved: { changes: InvoiceChange[]; messages: BillingMessage[] }[] = [];
  private readonly counters = new Map<string, number>();
  raceOnIssue = false;
  conflictOnSave: Error | null = null;
  claim: ClaimedInvoice[] = [];

  async findById(id: string): Promise<Invoice | null> {
    return this.invoices.get(id) ?? null;
  }
  async findForSalesOrder(salesOrderId: string): Promise<Invoice | null> {
    return (
      [...this.invoices.values()].find((i) => {
        const s = i.snapshot();
        return (
          s.origin.salesOrderId === salesOrderId && s.docType !== 'nota_credito' && s.status !== 'rejected'
        );
      }) ?? null
    );
  }
  async findAnnulmentOf(invoiceId: string): Promise<Invoice | null> {
    return (
      [...this.invoices.values()].find(
        (i) => i.reference?.invoiceId === invoiceId && i.noteReasonCode === '01',
      ) ?? null
    );
  }
  async findByExternalReference(externalReference: string): Promise<Invoice | null> {
    return (
      [...this.invoices.values()].find((i) => i.snapshot().externalReference === externalReference) ?? null
    );
  }
  async findForShipment(shipmentId: string): Promise<Invoice | null> {
    return (
      [...this.invoices.values()].find(
        (i) => i.snapshot().shipmentId === shipmentId && i.status !== 'rejected',
      ) ?? null
    );
  }
  pendingShipments: string[] = [];
  async shipmentsToInvoice(limit: number): Promise<string[]> {
    return this.pendingShipments.slice(0, limit);
  }
  async creditNotesOf(invoiceId: string): Promise<Invoice[]> {
    return [...this.invoices.values()].filter(
      (i) => i.reference?.invoiceId === invoiceId && i.status !== 'rejected',
    );
  }
  async issue(
    request: SeriesRequest,
    build: (numbering: Numbering) => Result<Invoice, DomainError>,
  ): Promise<Result<Invoice | null, DomainError>> {
    this.requests.push(request);
    if (this.raceOnIssue) return ok(null);
    const series =
      request.docType === 'nota_credito'
        ? `${request.prefix}C01`
        : request.docType === 'factura'
          ? 'F001'
          : 'B001';
    const number = (this.counters.get(series) ?? 0) + 1;
    const built = build({ series, number });
    if (!built.ok) return built;
    this.counters.set(series, number);
    this.invoices.set(built.value.id, built.value);
    return ok(built.value);
  }
  async claimDue(): Promise<ClaimedInvoice[]> {
    return this.claim;
  }
  async save(changes: readonly InvoiceChange[], messages: readonly BillingMessage[]): Promise<void> {
    if (this.conflictOnSave) throw this.conflictOnSave;
    this.saved.push({ changes: [...changes], messages: [...messages] });
  }
}

function billable(overrides: Partial<BillableOrder> = {}): BillableOrder {
  return {
    salesOrderId: 'so-1',
    channel: 'ecommerce',
    externalOrderId: ORDER_ID,
    currency: 'PEN',
    invoiceKind: 'boleta',
    customer: {
      documentType: 'dni',
      documentNumber: '45678912',
      name: 'Ana Torres',
      address: null,
      email: null,
    },
    shipping: { methodName: 'Estándar', priceCents: 0, discountCents: 0 },
    taxCents: 380,
    lines: [
      {
        salesOrderLineId: 'sol-1',
        externalLineId: '0193a1b2-c3d4-7e5f-8a6b-00000000b001',
        variantId: 'var-1',
        sku: 'POLO-M',
        description: 'Polo',
        quantity: 1,
        unitPriceCents: 2490,
        discountCents: 0,
        totalCents: 2490,
        taxCategory: 'gravado',
        taxCents: 380,
        isGift: false,
        referenceUnitPriceCents: null,
      },
    ],
    ...overrides,
  };
}

class FakeOrders implements BillableOrders {
  order: BillableOrder | null = billable();
  shipment: BillableShipment | null = null;
  async forEcommerceOrder(): Promise<BillableOrder | null> {
    return this.order;
  }
  async forSalesOrder(): Promise<BillableOrder | null> {
    return this.order;
  }
  async forShipment(): Promise<BillableShipment | null> {
    return this.shipment;
  }
}

class FakePse implements ElectronicInvoicing {
  readonly provider = 'fake';
  readonly calls: { kind: 'submit' | 'status'; document: ElectronicDocument }[] = [];
  outcome: SubmissionOutcome | Error = accepted();
  async submit(document: ElectronicDocument): Promise<SubmissionOutcome> {
    this.calls.push({ kind: 'submit', document });
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
  async status(document: ElectronicDocument): Promise<SubmissionOutcome> {
    this.calls.push({ kind: 'status', document });
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
}

function accepted(): SubmissionOutcome {
  return {
    kind: 'accepted',
    ack: {
      provider: 'fake',
      externalId: 'ext',
      code: '0',
      message: null,
      hashCode: 'h',
      qrText: 'qr',
      pdfUrl: 'https://pse.example/doc.pdf',
      xmlUrl: null,
      cdrUrl: null,
    },
  };
}

const ISSUER: Issuer = {
  ruc: '20100070970',
  legalName: 'Comercio SAC',
  tradeName: null,
  fiscalAddress: 'Av. Lima 1',
  ubigeoCode: null,
};

function setup() {
  const invoices = new FakeInvoices();
  const orders = new FakeOrders();
  const rates = {
    rate: 1_800 as number | null,
    rule: { rateBasisPoints: 300, minAmountCents: 70_000 } as WithholdingRule | null,
    withholdingCalls: 0,
    igvRateBasisPoints: async () => rates.rate,
    withholdingRule: async () => {
      rates.withholdingCalls += 1;
      return rates.rule;
    },
  };
  const trigger = { calls: 0, trigger: () => void trigger.calls++ };
  const clock = new FixedClock(NOW);
  let n = 0;
  const ids = { next: () => `00000000-0000-7000-8000-${String(++n).padStart(12, '0')}` };
  const events = new BillingOrderEvents(invoices, orders, rates, trigger, clock, ids);
  const pse = new FakePse();
  const issuers = { issuer: ISSUER as Issuer | null, current: async () => issuers.issuer };
  const submitter = new InvoiceSubmitter(invoices, pse, issuers, clock, ids);
  return { invoices, orders, rates, trigger, events, pse, issuers, submitter, clock, ids };
}

const paidEvent = (): IntegrationEvent =>
  orderPaid({
    eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e001',
    orderId: ORDER_ID,
    orderNumber: 1001,
    lines: [
      {
        orderLineId: '0193a1b2-c3d4-7e5f-8a6b-00000000b001',
        variantId: '0193a1b2-c3d4-7e5f-8a6b-00000000c001',
        sku: 'POLO-M',
        quantity: 1,
      },
    ],
  });

const cancelEvent = (wasPaid = true): IntegrationEvent =>
  createIntegrationEvent(
    orderCancelledV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e002', occurredAt: NOW },
    {
      orderId: ORDER_ID,
      orderNumber: 1001,
      reason: 'Cancelado por el cliente',
      cancelledBy: 'staff',
      cancelledAt: NOW.toISOString(),
      wasPaid,
    },
  );

describe('billing: OrderPaid', () => {
  it('emite la boleta del pedido de venta y dispara el envío; repetido = duplicate', async () => {
    const { events, invoices, trigger } = setup();
    expect(await events.handle(paidEvent())).toEqual(ok('applied'));
    const [invoice] = [...invoices.invoices.values()];
    expect(invoice?.snapshot()).toMatchObject({
      docType: 'boleta',
      series: 'B001',
      number: 1,
      issueDate: '2026-12-16',
      status: 'queued',
      origin: { salesOrderId: 'so-1', externalOrderId: ORDER_ID },
    });
    expect(invoices.requests).toEqual([{ docType: 'boleta', channel: 'ecommerce', prefix: null }]);
    expect(trigger.calls).toBe(1);
    expect(await events.handle(paidEvent())).toEqual(ok('duplicate'));
    expect(invoices.invoices.size).toBe(1);
  });

  it('pide reintentar si aún no hay pedido de venta o tasa de IGV', async () => {
    const { events, orders, rates } = setup();
    orders.order = null;
    expect(await events.handle(paidEvent())).toMatchObject({
      ok: false,
      error: { code: 'billing.order_not_found', kind: 'conflict' },
    });
    orders.order = billable();
    rates.rate = null;
    expect(await events.handle(paidEvent())).toMatchObject({
      ok: false,
      error: { code: 'billing.igv_rate_missing' },
    });
  });

  it('carrera con otra emisión = duplicate; datos inválidos = error de validación', async () => {
    const { events, invoices, orders, trigger } = setup();
    invoices.raceOnIssue = true;
    expect(await events.handle(paidEvent())).toEqual(ok('duplicate'));
    invoices.raceOnIssue = false;
    orders.order = billable({ invoiceKind: 'factura' });
    expect(await events.handle(paidEvent())).toMatchObject({
      ok: false,
      error: { code: 'billing.invalid_customer' },
    });
    expect(trigger.calls).toBe(0);
  });

  it('no consume otros eventos', async () => {
    const { events } = setup();
    const other = { ...paidEvent(), eventType: 'ComplaintFiled' } as unknown as IntegrationEvent;
    expect(await events.handle(other)).toMatchObject({
      ok: false,
      error: { code: 'integration.unsupported_event' },
    });
  });
});

describe('billing: OrderCancelled', () => {
  it('anula con nota de crédito de la misma letra; repetido = duplicate', async () => {
    const { events, invoices } = setup();
    await events.handle(paidEvent());
    expect(await events.handle(cancelEvent())).toEqual(ok('applied'));
    expect(invoices.requests.at(-1)).toEqual({ docType: 'nota_credito', channel: 'ecommerce', prefix: 'B' });
    const note = [...invoices.invoices.values()].find((i) => i.docType === 'nota_credito');
    expect(note?.snapshot()).toMatchObject({
      series: 'BC01',
      noteReasonCode: '01',
      noteReason: 'Cancelado por el cliente',
      reference: { series: 'B001', number: 1 },
    });
    expect(await events.handle(cancelEvent())).toEqual(ok('duplicate'));
  });

  it('sin cobro, sin pedido o sin comprobante no hay nada que anular', async () => {
    const { events, orders } = setup();
    expect(await events.handle(cancelEvent(false))).toEqual(ok('stale'));
    expect(await events.handle(cancelEvent())).toEqual(ok('stale'));
    orders.order = null;
    expect(await events.handle(cancelEvent())).toEqual(ok('stale'));
  });
});

const REFUND_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000f001';
const refundEvent = (
  items = [
    { orderLineId: '0193a1b2-c3d4-7e5f-8a6b-00000000b001', quantity: 1, totalCents: 2490, taxCents: 380 },
  ],
  shipping: { totalCents: number; taxCents: number } | null = null,
): IntegrationEvent =>
  createIntegrationEvent(
    refundCompletedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e003', occurredAt: NOW },
    {
      refundId: REFUND_ID,
      returnId: '0193a1b2-c3d4-7e5f-8a6b-00000000f002',
      orderId: ORDER_ID,
      orderNumber: 1001,
      amountCents: 2490,
      refundedAt: NOW.toISOString(),
      items,
      shipping,
      cancelsOrder: false,
    },
  );

/** Reembolso manual (sin devolución) por un monto. */
const manualRefund = (amountCents: number, cancelsOrder = false, refundId = REFUND_ID): IntegrationEvent =>
  createIntegrationEvent(
    refundCompletedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e004', occurredAt: NOW },
    {
      refundId,
      returnId: null,
      orderId: ORDER_ID,
      orderNumber: 1001,
      amountCents,
      refundedAt: NOW.toISOString(),
      items: [],
      shipping: null,
      cancelsOrder,
    },
  );

const creditNotes = (invoices: FakeInvoices) =>
  [...invoices.invoices.values()].filter((i) => i.docType === 'nota_credito').map((i) => i.snapshot());

describe('billing: RefundCompleted', () => {
  it('emite la nota de crédito parcial (07) del reembolso; repetido = duplicate', async () => {
    const { events, invoices, trigger } = setup();
    await events.handle(paidEvent());
    expect(await events.handle(refundEvent())).toEqual(ok('applied'));
    expect(invoices.requests.at(-1)).toEqual({ docType: 'nota_credito', channel: 'ecommerce', prefix: 'B' });
    const note = [...invoices.invoices.values()].find((i) => i.docType === 'nota_credito');
    expect(note?.snapshot()).toMatchObject({
      series: 'BC01',
      noteReasonCode: '07',
      noteReason: 'Devolución de productos del pedido WEB-1001',
      externalReference: REFUND_ID,
      totals: { totalCents: 2490, igvCents: 380 },
      lines: [{ salesOrderLineId: 'sol-1', quantity: 1 }],
    });
    expect(trigger.calls).toBe(2);
    expect(await events.handle(refundEvent())).toEqual(ok('duplicate'));
  });

  it('sin pedido o comprobante pide reintentar; sin tasa, también', async () => {
    const { events, orders, rates } = setup();
    expect(await events.handle(refundEvent())).toMatchObject({
      ok: false,
      error: { code: 'billing.invoice_not_found', kind: 'conflict' },
    });
    orders.order = null;
    expect(await events.handle(refundEvent())).toMatchObject({
      error: { code: 'billing.invoice_not_found' },
    });
    orders.order = billable();
    await events.handle(paidEvent());
    rates.rate = null;
    expect(await events.handle(refundEvent())).toMatchObject({ error: { code: 'billing.igv_rate_missing' } });
  });

  it('reembolso manual: nota por el monto (04) repartida con su IGV; repetido = duplicate', async () => {
    const { events, invoices, trigger } = setup();
    await events.handle(paidEvent());
    expect(await events.handle(manualRefund(1_000))).toEqual(ok('applied'));
    expect(creditNotes(invoices)).toEqual([
      expect.objectContaining({
        series: 'BC01',
        noteReasonCode: '04',
        noteReason: 'Reembolso del pedido WEB-1001',
        externalReference: REFUND_ID,
        reference: expect.objectContaining({ series: 'B001', number: 1 }),
        // 380 × 1 000 / 2 490 = 152,6 → 153.
        totals: expect.objectContaining({ totalCents: 1_000, igvCents: 153, taxableBaseCents: 847 }),
        lines: [expect.objectContaining({ salesOrderLineId: 'sol-1', quantity: 1, totalCents: 1_000 })],
      }),
    ]);
    expect(trigger.calls).toBe(2);
    expect(await events.handle(manualRefund(1_000))).toEqual(ok('duplicate'));
  });

  it('el reembolso que cancela el pedido lo cubre la anulación (OrderCancelled)', async () => {
    const { events, invoices } = setup();
    await events.handle(paidEvent());
    expect(await events.handle(manualRefund(2_490, true))).toEqual(ok('stale'));
    expect(await events.handle(cancelEvent())).toEqual(ok('applied'));
    expect(creditNotes(invoices).map((n) => n.noteReasonCode)).toEqual(['01']);
  });

  it('cancelar después de un reembolso parcial acredita solo el saldo, una vez', async () => {
    const { events, invoices } = setup();
    await events.handle(paidEvent());
    await events.handle(manualRefund(1_000));
    expect(await events.handle(cancelEvent())).toEqual(ok('applied'));
    const [, remainder] = creditNotes(invoices);
    expect(remainder).toMatchObject({
      noteReasonCode: '04',
      noteReason: 'Anulación del pedido WEB-1001: Cancelado por el cliente',
      externalReference: `cancel:${ORDER_ID}`,
      totals: { totalCents: 1_490, igvCents: 227 },
    });
    expect(await events.handle(cancelEvent())).toEqual(ok('duplicate'));
  });

  it('nada que acreditar: anulado, ya devuelto todo o más de lo que queda', async () => {
    const ctx = setup();
    await ctx.events.handle(paidEvent());
    expect(await ctx.events.handle(manualRefund(3_000))).toMatchObject({
      ok: false,
      error: { code: 'billing.credit_exceeds_invoice', details: { remainingCents: 2_490 } },
    });
    expect(await ctx.events.handle(manualRefund(2_490))).toEqual(ok('applied'));
    // Todo reembolsado sin cancelar: la cancelación posterior no tiene saldo.
    expect(await ctx.events.handle(cancelEvent())).toEqual(ok('stale'));

    const annulled = setup();
    await annulled.events.handle(paidEvent());
    await annulled.events.handle(cancelEvent());
    expect(await annulled.events.handle(manualRefund(500))).toEqual(ok('stale'));
    expect(creditNotes(annulled.invoices)).toHaveLength(1);
  });

  it('reembolso manual sin comprobante o sin tasa: reintentar', async () => {
    const { events, orders, rates } = setup();
    expect(await events.handle(manualRefund(500))).toMatchObject({
      error: { code: 'billing.invoice_not_found', kind: 'conflict' },
    });
    orders.order = null;
    expect(await events.handle(manualRefund(500))).toMatchObject({
      error: { code: 'billing.invoice_not_found' },
    });
    orders.order = billable();
    await events.handle(paidEvent());
    rates.rate = null;
    expect(await events.handle(manualRefund(500))).toMatchObject({
      error: { code: 'billing.igv_rate_missing' },
    });
  });

  it('una línea que no es del pedido o montos imposibles son errores de validación', async () => {
    const { events } = setup();
    await events.handle(paidEvent());
    expect(
      await events.handle(
        refundEvent([
          { orderLineId: '0193a1b2-c3d4-7e5f-8a6b-00000000b009', quantity: 1, totalCents: 1, taxCents: 0 },
        ]),
      ),
    ).toMatchObject({ ok: false, error: { code: 'billing.invalid_credit_line' } });
    expect(await events.handle(refundEvent([], { totalCents: 500, taxCents: 76 }))).toMatchObject({
      ok: false,
      error: { code: 'billing.invalid_credit_line' },
    });
  });
});

async function issued(ctx: ReturnType<typeof setup>): Promise<Invoice> {
  await ctx.events.handle(paidEvent());
  const invoice = [...ctx.invoices.invoices.values()][0];
  if (!invoice) throw new Error('sin comprobante');
  return invoice;
}

describe('billing: envío al PSE', () => {
  it('sin pendientes no hace nada', async () => {
    const { submitter, pse } = setup();
    expect(await submitter.runOnce()).toEqual({
      claimed: 0,
      accepted: 0,
      observed: 0,
      pending: 0,
      rejected: 0,
      failed: 0,
      waiting: 0,
    });
    expect(pse.calls).toHaveLength(0);
  });

  it('envía, guarda la respuesta y publica InvoiceIssued', async () => {
    const ctx = setup();
    const invoice = await issued(ctx);
    ctx.invoices.claim = [{ invoice, referenceStatus: null }];
    expect(await ctx.submitter.runOnce()).toMatchObject({ claimed: 1, accepted: 1 });
    expect(ctx.pse.calls[0]).toMatchObject({
      kind: 'submit',
      document: { issuer: ISSUER, sunatDocCode: '03', invoice: { series: 'B001' } },
    });
    const [saved] = ctx.invoices.saved;
    expect(saved?.changes).toEqual([{ invoice, expectedVersion: 0 }]);
    expect(saved?.messages[0]).toMatchObject({
      eventType: 'InvoiceIssued',
      eventVersion: 1,
      aggregateId: invoice.id,
      payload: {
        orderId: ORDER_ID,
        docType: 'boleta',
        series: 'B001',
        number: 1,
        sunatStatus: 'accepted',
        totalCents: 2490,
        taxCents: 380,
        pdfUrl: 'https://pse.example/doc.pdf',
        reference: null,
        reason: null,
      },
    });
  });

  it('la nota aceptada anula el original; mientras el original no es válido, espera', async () => {
    const ctx = setup();
    const original = await issued(ctx);
    original.recordOutcome(accepted(), NOW);
    await ctx.events.handle(cancelEvent());
    const note = [...ctx.invoices.invoices.values()].find((i) => i.docType === 'nota_credito');
    if (!note) throw new Error('sin nota');
    ctx.invoices.claim = [{ invoice: note, referenceStatus: 'queued' }];
    expect(await ctx.submitter.runOnce()).toMatchObject({ waiting: 1, accepted: 0 });
    ctx.invoices.claim = [{ invoice: note, referenceStatus: 'accepted' }];
    expect(await ctx.submitter.runOnce()).toMatchObject({ accepted: 1 });
    expect(original.status).toBe('voided');
    const saved = ctx.invoices.saved.at(-1);
    expect(saved?.changes.map((c) => c.invoice)).toEqual([note, original]);
    expect(saved?.messages[0]).toMatchObject({
      payload: {
        docType: 'nota_credito',
        reference: { series: 'B001', number: 1 },
        reason: 'Cancelado por el cliente',
      },
    });
  });

  it('sin datos de la empresa o con el PSE caído queda para reintentar', async () => {
    const ctx = setup();
    const invoice = await issued(ctx);
    ctx.invoices.claim = [{ invoice, referenceStatus: null }];
    ctx.issuers.issuer = null;
    expect(await ctx.submitter.runOnce()).toMatchObject({ failed: 1 });
    expect(invoice.snapshot()).toMatchObject({
      retryCount: 1,
      lastError: expect.stringContaining('empresa'),
    });
    ctx.issuers.issuer = ISSUER;
    ctx.pse.outcome = new Error('timeout');
    expect(await ctx.submitter.runOnce()).toMatchObject({ failed: 1 });
    expect(invoice.snapshot()).toMatchObject({ retryCount: 2, lastError: 'timeout' });
    ctx.pse.outcome = 'boom' as unknown as Error;
    ctx.pse.submit = async () => {
      throw 'boom';
    };
    await ctx.submitter.runOnce();
    expect(invoice.snapshot().lastError).toBe('boom');
    expect(ctx.invoices.saved.every((s) => s.messages.length === 0)).toBe(true);
  });

  it('consulta los ya enviados y registra rechazos', async () => {
    const ctx = setup();
    const invoice = await issued(ctx);
    invoice.recordOutcome({ kind: 'pending', provider: 'fake', externalId: 'ext' }, NOW);
    ctx.invoices.claim = [{ invoice, referenceStatus: null }];
    ctx.pse.outcome = {
      kind: 'rejected',
      provider: 'fake',
      externalId: 'ext',
      code: '2017',
      message: 'RUC no existe',
    };
    expect(await ctx.submitter.runOnce()).toMatchObject({ rejected: 1 });
    expect(ctx.pse.calls[0]?.kind).toBe('status');
    expect(invoice.status).toBe('rejected');
  });

  it('si otro proceso guardó antes, no cuenta; otros errores se propagan', async () => {
    const ctx = setup();
    const invoice = await issued(ctx);
    ctx.invoices.claim = [{ invoice, referenceStatus: null }];
    ctx.invoices.conflictOnSave = new ConcurrencyConflictError('Invoice', invoice.id);
    expect(await ctx.submitter.runOnce()).toMatchObject({ claimed: 1, accepted: 0 });
    const again = Invoice.fromSnapshot({ ...invoice.snapshot(), status: 'queued' });
    ctx.invoices.claim = [{ invoice: again, referenceStatus: null }];
    ctx.invoices.conflictOnSave = new Error('db');
    await expect(ctx.submitter.runOnce()).rejects.toThrow('db');
  });

  it('InvoiceIssued solo para comprobantes válidos del e-commerce', async () => {
    const ctx = setup();
    const invoice = await issued(ctx);
    expect(invoiceIssuedMessage(invoice, 'e', NOW)).toBeNull();
    invoice.recordOutcome(accepted(), NOW);
    const b2b = Invoice.fromSnapshot({
      ...invoice.snapshot(),
      origin: { salesOrderId: null, channel: null, externalOrderId: null },
    });
    expect(invoiceIssuedMessage(b2b, 'e', NOW)).toBeNull();
    expect(invoiceIssuedMessage(invoice, 'e', NOW)).not.toBeNull();
  });
});

describe('billing: envío en segundo plano', () => {
  it('agenda una pasada más si lo llaman mientras corre y reporta errores', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const submitter = {
      runOnce: () =>
        new Promise<void>((resolve) => {
          calls++;
          release = resolve;
        }),
    } as unknown as InvoiceSubmitter;
    const tasks: Promise<unknown>[] = [];
    const errors: unknown[] = [];
    const background = new BackgroundSubmission(
      submitter,
      (task) => tasks.push(task),
      (e) => errors.push(e),
    );
    background.trigger();
    background.trigger();
    expect(tasks).toHaveLength(1);
    release();
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await tasks[0];
    expect(calls).toBe(2);
    const failing = new BackgroundSubmission(
      { runOnce: () => Promise.reject(new Error('x')) } as unknown as InvoiceSubmitter,
      (task) => tasks.push(task),
      (e) => errors.push(e),
    );
    failing.trigger();
    await tasks.at(-1);
    expect(errors).toEqual([new Error('x')]);
  });
});

describe('billing: reintento manual', () => {
  it('pone al frente un pendiente; 404 si no existe; 422 si ya tiene respuesta', async () => {
    const ctx = setup();
    const invoice = await issued(ctx);
    const handler = new RetryInvoiceSubmissionHandler(ctx.invoices, ctx.trigger, ctx.clock);
    invoice.recordOutcome({ kind: 'failed', message: 'x' }, NOW);
    expect(await handler.execute(new RetryInvoiceSubmissionCommand(invoice.id))).toEqual(
      ok({ status: 'queued', nextAttemptAt: NOW }),
    );
    expect(ctx.trigger.calls).toBe(2);
    expect(await handler.execute(new RetryInvoiceSubmissionCommand('nope'))).toMatchObject({
      ok: false,
      error: { code: 'billing.invoice_not_found' },
    });
    invoice.recordOutcome(accepted(), NOW);
    expect(await handler.execute(new RetryInvoiceSubmissionCommand(invoice.id))).toEqual(
      err(expect.objectContaining({ code: 'billing.not_pending' }) as DomainError),
    );
  });
});

describe('factura por despacho de venta directa', () => {
  const SHIPMENT = '0193a1b2-c3d4-7e5f-8a6b-00000000d001';
  const b2bOrder = (totalCents: number, taxCents: number): BillableOrder =>
    billable({
      channel: 'b2b',
      invoiceKind: 'factura',
      shipping: null,
      customer: {
        documentType: 'ruc',
        documentNumber: '20100070970',
        name: 'Andina SAC',
        address: 'Av. Arequipa 100',
        email: null,
      },
      taxCents,
      lines: [
        {
          ...billable().lines[0]!,
          quantity: 10,
          unitPriceCents: totalCents / 10,
          totalCents,
          taxCents,
        },
      ],
    });
  const shipmentOf = (termsDays: number, isWithholdingAgent: boolean): BillableShipment => ({
    shipmentId: SHIPMENT,
    order: b2bOrder(118_000, 18_000),
    termsDays,
    isWithholdingAgent,
  });
  const make = () => {
    const ctx = setup();
    const handler = new IssueShipmentInvoiceHandler(
      ctx.invoices,
      ctx.orders,
      ctx.rates,
      ctx.trigger,
      ctx.clock,
      ctx.ids,
    );
    return { ...ctx, handler };
  };

  it('al crédito: monto neto pendiente, retención del agente y una cuota al plazo', async () => {
    const { handler, orders, invoices, rates, trigger } = make();
    orders.shipment = shipmentOf(30, true);
    expect(unwrap(await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT)))).toBe('issued');
    expect(invoices.requests).toEqual([{ docType: 'factura', channel: 'b2b', prefix: null }]);
    const invoice = (await invoices.findForShipment(SHIPMENT))!.snapshot();
    expect(invoice.payment).toEqual({
      form: 'credito',
      netPendingCents: 114_460,
      withholdingCents: 3_540,
      installments: [{ number: 1, dueDate: '2027-01-15', amountCents: 114_460 }],
    });
    expect(invoice.shipmentId).toBe(SHIPMENT);
    expect(invoice.lines).toHaveLength(1);
    expect(rates.withholdingCalls).toBe(1);
    expect(trigger.calls).toBe(1);
    expect(unwrap(await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT)))).toBe('duplicate');
  });

  it('al contado sin agente de retención: sin cuotas ni consulta de la retención', async () => {
    const { handler, orders, invoices, rates } = make();
    orders.shipment = shipmentOf(0, false);
    unwrap(await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT)));
    expect((await invoices.findForShipment(SHIPMENT))!.snapshot().payment).toEqual({
      form: 'contado',
      netPendingCents: null,
      withholdingCents: 0,
      installments: [],
    });
    expect(rates.withholdingCalls).toBe(0);
  });

  it('despacho ajeno, sin tasa, serie tomada en carrera y datos inválidos', async () => {
    const { handler, orders, invoices, rates } = make();
    const missing = await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT));
    expect(!missing.ok && missing.error.code).toBe('billing.shipment_not_found');
    orders.shipment = shipmentOf(30, false);
    rates.rate = null;
    const noRate = await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT));
    expect(!noRate.ok && noRate.error.code).toBe('billing.igv_rate_missing');
    rates.rate = 1_800;
    orders.shipment = { ...shipmentOf(400, false) };
    const terms = await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT));
    expect(!terms.ok && terms.error.code).toBe('billing.invalid_terms');
    orders.shipment = {
      ...shipmentOf(30, false),
      order: { ...b2bOrder(118_000, 18_000), invoiceKind: 'boleta' },
    };
    const boleta = await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT));
    expect(!boleta.ok && boleta.error.code).toBe('billing.invalid_customer');
    orders.shipment = shipmentOf(30, false);
    invoices.raceOnIssue = true;
    expect(unwrap(await handler.execute(new IssueShipmentInvoiceCommand(SHIPMENT)))).toBe('duplicate');
  });

  it('el reactor no lanza y el barrido cuenta lo emitido y lo fallido', async () => {
    const { handler, orders, invoices, rates } = make();
    const reactor = new B2bShipmentBillingReactor(handler);
    await reactor.handle(new B2bShipmentDispatched(SHIPMENT));
    expect(invoices.invoices.size).toBe(0);
    const broken = new B2bShipmentBillingReactor({
      execute: async () => {
        throw new Error('caído');
      },
    } as unknown as IssueShipmentInvoiceHandler);
    await expect(broken.handle(new B2bShipmentDispatched(SHIPMENT))).resolves.toBeUndefined();
    orders.shipment = shipmentOf(15, false);
    await reactor.handle(new B2bShipmentDispatched(SHIPMENT));
    expect(invoices.invoices.size).toBe(1);

    const sweep = new PendingShipmentInvoices(invoices, handler);
    invoices.pendingShipments = [SHIPMENT];
    expect(await sweep.runOnce()).toEqual({ issued: 0, failed: 0 });
    invoices.invoices.clear();
    expect(await sweep.runOnce()).toEqual({ issued: 1, failed: 0 });
    invoices.invoices.clear();
    rates.rate = null;
    expect(await sweep.runOnce()).toEqual({ issued: 0, failed: 1 });
  });

  it('retención anticipada solo para agentes, con IGV, sobre el mínimo y con regla vigente', () => {
    const rule = { rateBasisPoints: 300, minAmountCents: 70_000 };
    const base = { isWithholdingAgent: true, totalCents: 118_000, igvCents: 18_000, rule };
    expect(anticipatedWithholding(base)).toBe(3_540);
    expect(anticipatedWithholding({ ...base, isWithholdingAgent: false })).toBe(0);
    expect(anticipatedWithholding({ ...base, igvCents: 0 })).toBe(0);
    expect(anticipatedWithholding({ ...base, rule: null })).toBe(0);
    expect(anticipatedWithholding({ ...base, totalCents: 70_000 })).toBe(0);
  });
});

describe('Comprobante de un pedido de venta (marketplace)', () => {
  const make = () => {
    const ctx = setup();
    return {
      ...ctx,
      issue: new IssueSalesOrderInvoiceHandler(ctx.orders, ctx.events),
      annul: new AnnulSalesOrderInvoiceHandler(ctx.orders, ctx.events),
    };
  };

  it('emite el comprobante, repetido = duplicate, y lo anula con una nota de crédito total', async () => {
    const { issue, annul, orders, invoices } = make();
    const salesOrderId = orders.order!.salesOrderId;
    expect(unwrap(await issue.execute(new IssueSalesOrderInvoiceCommand(salesOrderId)))).toBe('applied');
    expect(unwrap(await issue.execute(new IssueSalesOrderInvoiceCommand(salesOrderId)))).toBe('duplicate');
    expect(
      unwrap(await annul.execute(new AnnulSalesOrderInvoiceCommand(salesOrderId, 'FAL FAL-1', 'Cancelado'))),
    ).toBe('applied');
    expect(invoices.requests.at(-1)).toMatchObject({ docType: 'nota_credito' });
    expect(
      unwrap(await annul.execute(new AnnulSalesOrderInvoiceCommand(salesOrderId, 'FAL FAL-1', 'Cancelado'))),
    ).toBe('duplicate');
  });

  it('sin comprobante la anulación es stale; sin pedido facturable → 404', async () => {
    const { issue, annul, orders } = make();
    const salesOrderId = orders.order!.salesOrderId;
    expect(unwrap(await annul.execute(new AnnulSalesOrderInvoiceCommand(salesOrderId, 'X', 'y')))).toBe(
      'stale',
    );
    orders.order = null;
    for (const result of [
      await issue.execute(new IssueSalesOrderInvoiceCommand('nope')),
      await annul.execute(new AnnulSalesOrderInvoiceCommand('nope', 'X', 'y')),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'billing.order_not_found' } });
    }
  });
});

describe('Nota de crédito por líneas de un pedido de venta (caja)', () => {
  const lines = [{ salesOrderLineId: 'sol-1', quantity: 1, totalCents: 1_245, taxCents: 190 }];
  const make = () => {
    const ctx = setup();
    return {
      ...ctx,
      issue: new IssueSalesOrderInvoiceHandler(ctx.orders, ctx.events),
      annul: new AnnulSalesOrderInvoiceHandler(ctx.orders, ctx.events),
      credit: new CreditSalesOrderLinesHandler(ctx.orders, ctx.events),
    };
  };
  const command = (reference = 'pos-return:r-1') =>
    new CreditSalesOrderLinesCommand('so-1', reference, 'Talla equivocada', lines);

  it('emite la nota 07 por las líneas una sola vez por referencia', async () => {
    const { issue, credit, orders, invoices } = make();
    expect(unwrap(await issue.execute(new IssueSalesOrderInvoiceCommand(orders.order!.salesOrderId)))).toBe(
      'applied',
    );
    expect(unwrap(await credit.execute(command()))).toBe('applied');
    expect(invoices.requests.at(-1)).toMatchObject({ docType: 'nota_credito' });
    expect(unwrap(await credit.execute(command()))).toBe('duplicate');
  });

  it('sin comprobante → 409; anulado → stale; sin pedido facturable → 404', async () => {
    const { issue, annul, credit, orders } = make();
    expect(await credit.execute(command())).toMatchObject({
      ok: false,
      error: { code: 'billing.invoice_not_found' },
    });
    const salesOrderId = orders.order!.salesOrderId;
    unwrap(await issue.execute(new IssueSalesOrderInvoiceCommand(salesOrderId)));
    unwrap(await annul.execute(new AnnulSalesOrderInvoiceCommand(salesOrderId, 'POS-1', 'Anulada')));
    expect(unwrap(await credit.execute(command('pos-return:r-2')))).toBe('stale');
    orders.order = null;
    expect(await credit.execute(command('pos-return:r-3'))).toMatchObject({
      ok: false,
      error: { code: 'billing.order_not_found' },
    });
  });
});
