import { createIntegrationEvent, invoiceIssuedV1, settingsChangedV1 } from '@commerce/contracts';
import { FixedClock } from '@commerce/kernel';
import {
  NotificationSentLater,
  type NotificationOutcomeStatus,
  type NotificationRequest,
} from '../../../shared/application/notifications';
import { type Order } from '../domain/order';
import {
  GetOrderDocumentsHandler,
  GetOrderDocumentsQuery,
  type OrderDocument,
  OrderDocumentEmailSentLaterHandler,
  OrderDocumentEvents,
  type OrderDocumentStore,
} from './order-documents';
import { OrderNotifications } from './order-notifications';
import { type GuestOrderAccess, type OrderRepository } from './ports';

const ORDER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000d001';
const CUSTOMER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000d002';
const INVOICE_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000d003';

class InMemoryDocuments implements OrderDocumentStore {
  readonly rows = new Map<string, OrderDocument>();
  orders = new Set([ORDER_ID]);

  async record(document: OrderDocument) {
    if (!this.orders.has(document.orderId)) return 'unknown_order' as const;
    const current = this.rows.get(document.id);
    if (current?.sunatStatus === document.sunatStatus) return 'duplicate' as const;
    this.rows.set(document.id, document);
    return 'applied' as const;
  }

  async forOrder(orderId: string) {
    return [...this.rows.values()].filter((row) => row.orderId === orderId);
  }

  readonly emailed = new Map<string, Date>();
  async markEmailed(documentId: string, at: Date) {
    if (!this.emailed.has(documentId)) this.emailed.set(documentId, at);
  }
}

const NOW = new Date('2026-12-16T15:05:00Z');

function emailedOrder(customerId: string | null = CUSTOMER_ID) {
  return {
    cartId: null,
    customerId,
    belongsTo: (id: string) => id === customerId,
    snapshot: () => ({
      id: ORDER_ID,
      number: 10458,
      email: 'ana@example.pe',
      customerId,
      customerName: 'Ana Quispe',
    }),
  } as unknown as Order;
}

function eventsHandler(
  store: InMemoryDocuments,
  options: { status?: NotificationOutcomeStatus; order?: Order | null } = {},
) {
  const sent: NotificationRequest[] = [];
  const notifications = new OrderNotifications(
    {
      notify: async (request) => {
        sent.push(request);
        return { status: options.status ?? 'sent', logId: 'log-1' };
      },
    },
    { storefrontUrl: 'https://tienda.pe' },
  );
  const order = options.order === undefined ? emailedOrder() : options.order;
  const orders = { findById: async () => order } as unknown as OrderRepository;
  return { sent, handler: new OrderDocumentEvents(store, orders, new FixedClock(NOW), notifications) };
}

function invoiceIssued(overrides: { orderId?: string; sunatStatus?: 'accepted' | 'observed' } = {}) {
  return createIntegrationEvent(
    invoiceIssuedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000d0e1', occurredAt: new Date('2026-12-16T15:00:00Z') },
    {
      invoiceId: INVOICE_ID,
      orderId: overrides.orderId ?? ORDER_ID,
      docType: 'boleta',
      series: 'B001',
      number: 7,
      issueDate: '2026-12-16',
      issuedAt: '2026-12-16T15:00:00.000Z',
      currency: 'PEN',
      totalCents: 3_490,
      taxCents: 533,
      sunatStatus: overrides.sunatStatus ?? 'accepted',
      pdfUrl: 'https://pse.example/b001-7.pdf',
      xmlUrl: null,
      reference: null,
      reason: null,
    },
  );
}

describe('OrderDocumentEvents (InvoiceIssued del ERP)', () => {
  it('guarda el comprobante del pedido una sola vez y actualiza su estado', async () => {
    const store = new InMemoryDocuments();
    const { handler, sent } = eventsHandler(store);
    expect(await handler.handle(invoiceIssued())).toEqual({ ok: true, value: 'applied' });
    expect(store.rows.get(INVOICE_ID)).toMatchObject({
      orderId: ORDER_ID,
      docType: 'boleta',
      series: 'B001',
      number: 7,
      totalCents: 3_490,
      issuedAt: new Date('2026-12-16T15:00:00Z'),
      pdfUrl: 'https://pse.example/b001-7.pdf',
    });
    expect(await handler.handle(invoiceIssued())).toEqual({ ok: true, value: 'duplicate' });
    expect(await handler.handle(invoiceIssued({ sunatStatus: 'observed' }))).toEqual({
      ok: true,
      value: 'applied',
    });
    // El correo sale con la clave del comprobante: la actualización no genera otro envío.
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((r) => r.idempotencyKey))).toEqual(new Set([`invoice_issued:${INVOICE_ID}`]));
    expect(sent[0]).toMatchObject({
      template: 'invoice_issued',
      to: 'ana@example.pe',
      customerId: CUSTOMER_ID,
      source: { type: 'invoice.issued', id: INVOICE_ID },
      variables: {
        customerName: 'Ana Quispe',
        orderNumber: '#10458',
        documentName: 'boleta de venta electrónica',
        documentNumber: 'B001-00000007',
        creditNote: false,
        total: 'S/ 34.90',
        issuedAt: '16/12/2026',
        pdfUrl: 'https://pse.example/b001-7.pdf',
        xmlUrl: null,
        orderUrl: `https://tienda.pe/cuenta/pedidos/${ORDER_ID}`,
      },
    });
    expect(store.emailed.get(INVOICE_ID)).toEqual(NOW);
  });

  it('sin enviar ahora (falla, suprimido) no anota el envío; el reintento posterior sí', async () => {
    const store = new InMemoryDocuments();
    const { handler, sent } = eventsHandler(store, { status: 'failed', order: emailedOrder(null) });
    expect(await handler.handle(invoiceIssued())).toEqual({ ok: true, value: 'applied' });
    expect(sent[0]?.variables).toMatchObject({ orderUrl: null });
    expect(store.emailed.size).toBe(0);

    const later = new OrderDocumentEmailSentLaterHandler(store);
    const at = new Date('2026-12-16T16:00:00Z');
    await later.handle(
      new NotificationSentLater('log-1', 'refund_completed', { type: 'refund.completed', id: 'x' }, at),
    );
    await later.handle(
      new NotificationSentLater('log-1', 'invoice_issued', { type: 'invoice.issued', id: null }, at),
    );
    expect(store.emailed.size).toBe(0);
    await later.handle(
      new NotificationSentLater('log-1', 'invoice_issued', { type: 'invoice.issued', id: INVOICE_ID }, at),
    );
    expect(store.emailed.get(INVOICE_ID)).toEqual(at);

    // Un error al anotar no rompe el evento.
    store.markEmailed = () => Promise.reject(new Error('db'));
    await expect(
      later.handle(
        new NotificationSentLater('log-1', 'invoice_issued', { type: 'invoice.issued', id: INVOICE_ID }, at),
      ),
    ).resolves.toBeUndefined();
  });

  it('nota de crédito: lo dice el correo; si el pedido no se encuentra, no hay correo', async () => {
    const store = new InMemoryDocuments();
    const { handler, sent } = eventsHandler(store);
    const credit = invoiceIssued();
    const event = {
      ...credit,
      payload: { ...credit.payload, docType: 'nota_credito' as const, series: 'BC01' },
    };
    await handler.handle(event);
    expect(sent[0]?.variables).toMatchObject({
      documentName: 'nota de crédito electrónica',
      documentNumber: 'BC01-00000007',
      creditNote: true,
    });

    const missing = eventsHandler(new InMemoryDocuments(), { order: null });
    expect(await missing.handler.handle(invoiceIssued())).toEqual({ ok: true, value: 'applied' });
    expect(missing.sent).toHaveLength(0);
  });

  it('un pedido que no existe aquí es stale; otro tipo de evento se rechaza', async () => {
    const { handler, sent } = eventsHandler(new InMemoryDocuments());
    const unknown = await handler.handle(invoiceIssued({ orderId: '0193a1b2-c3d4-7e5f-8a6b-00000000d0ff' }));
    expect(unknown).toEqual({ ok: true, value: 'stale' });
    expect(sent).toHaveLength(0);
    const other = createIntegrationEvent(
      settingsChangedV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000d0e2', occurredAt: new Date() },
      {
        changes: [
          { kind: 'tax_parameter', key: 'igv_rate', value: 0.18, validFrom: '2026-01-01', validTo: null },
        ],
      },
    );
    const result = await handler.handle(other);
    expect(result.ok).toBe(false);
  });
});

describe('GetOrderDocumentsHandler', () => {
  const order = {
    cartId: null,
    customerId: CUSTOMER_ID,
    belongsTo: (customerId: string) => customerId === CUSTOMER_ID,
  } as unknown as Order;
  const orders = {
    findById: async (id: string) => (id === ORDER_ID ? order : null),
  } as unknown as OrderRepository;
  const guests: GuestOrderAccess = { cartIdForToken: async () => null };

  it('devuelve los comprobantes solo a quien puede ver el pedido', async () => {
    const store = new InMemoryDocuments();
    await eventsHandler(store).handler.handle(invoiceIssued());
    const handler = new GetOrderDocumentsHandler(orders, guests, store);
    const mine = await handler.execute(
      new GetOrderDocumentsQuery(ORDER_ID, { kind: 'customer', customerId: CUSTOMER_ID }),
    );
    expect(mine.ok && mine.value.map((d) => d.id)).toEqual([INVOICE_ID]);
    const staff = await handler.execute(
      new GetOrderDocumentsQuery(ORDER_ID, { kind: 'staff', staffId: 'u1' }),
    );
    expect(staff.ok).toBe(true);
    const other = await handler.execute(
      new GetOrderDocumentsQuery(ORDER_ID, {
        kind: 'customer',
        customerId: '0193a1b2-c3d4-7e5f-8a6b-00000000d0aa',
      }),
    );
    expect(other.ok).toBe(false);
    const guest = await handler.execute(
      new GetOrderDocumentsQuery(ORDER_ID, { kind: 'guest', cartToken: 'x' }),
    );
    expect(guest.ok).toBe(false);
  });
});
