import {
  createIntegrationEvent,
  orderCancelledV1,
  parseIntegrationEvent,
  returnRequestedV1,
} from '@commerce/contracts';
import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type ReturnReceipt, type ReturnSource } from '../domain/return-receipt';
import {
  type ReturnInspection,
  type ReturnReceiptFilter,
  type ReturnReceiptQueries,
  type ReturnReceiptRepository,
  type ReturnSources,
} from './ports';
import {
  GetReturnReceiptHandler,
  GetReturnReceiptQuery,
  InspectReturnCommand,
  InspectReturnHandler,
  ListReturnReceiptsHandler,
  ListReturnReceiptsQuery,
  ReturnRequestedEvents,
} from './return-commands';
import { returnInspectedMessage } from './return-events';

const RETURN_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000d001';
const ORDER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000d002';
const LINE_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000d003';
const NOW = new Date('2026-12-22T15:00:00Z');

const source: ReturnSource = {
  salesOrderId: 'so-1',
  salesOrderNumber: 'WEB-10458',
  lines: [
    {
      id: 'line-1',
      externalLineId: LINE_ID,
      variantId: 'v-1',
      sku: 'POLO-M',
      productName: 'Polo M',
      returnableQuantity: 2,
      unitCostCents: 2500,
      warehouseId: 'wh-1',
    },
  ],
};

const requested = (quantity = 1) =>
  createIntegrationEvent(
    returnRequestedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e001', occurredAt: NOW },
    {
      returnId: RETURN_ID,
      returnNumber: 7,
      orderId: ORDER_ID,
      orderNumber: 10458,
      reason: {
        code: 'size_fit',
        name: 'Talla',
        storePaysShipping: false,
        restockable: true,
        isDefect: false,
      },
      comment: null,
      customer: { name: 'Ana Torres', email: 'ana@example.com' },
      items: [{ orderLineId: LINE_ID, sku: 'POLO-M', quantity, refundCents: 4990 }],
      shippingRefundCents: 0,
      approvedAt: '2026-12-20T15:00:00.000Z',
    },
  );

class MemoryReceipts implements ReturnReceiptRepository {
  readonly rows = new Map<string, ReturnReceipt>();
  /** Simula que otra entrega del mismo evento la creó antes. */
  raced = false;
  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }
  async findByExternal(externalReturnId: string) {
    return (
      [...this.rows.values()].find((row) => row.snapshot().externalReturnId === externalReturnId) ?? null
    );
  }
  async create(receipt: ReturnReceipt) {
    if (this.raced) return false;
    this.rows.set(receipt.id, receipt);
    return true;
  }
}

class FakeSources implements ReturnSources {
  value: ReturnSource | null = source;
  async forEcommerceOrder() {
    return this.value;
  }
}

/** Simula la transacción: carga, revisa la versión y aplica la decisión. */
class FakeInspection implements ReturnInspection {
  constructor(private readonly receipts: MemoryReceipts) {}
  async inspect(
    input: Parameters<ReturnInspection['inspect']>[0],
  ): Promise<Result<ReturnReceipt, DomainError>> {
    const receipt = await this.receipts.findById(input.receiptId);
    if (receipt === null) return err(DomainError.notFound('returns.not_found', 'No'));
    if (receipt.version !== input.expectedVersion) {
      return err(DomainError.conflict('returns.version_mismatch', 'Otra versión'));
    }
    const decided = input.decide(receipt);
    return decided.ok ? ok(receipt) : decided;
  }
}

let seq = 0;
const ids = { next: () => `0193a1b2-c3d4-7e5f-8a6b-${String(++seq).padStart(12, '0')}` };
const clock = { now: () => NOW };
const staff = { userId: 'user-1', name: 'Rosa' } as AuthenticatedStaff;

function setup() {
  const receipts = new MemoryReceipts();
  const sources = new FakeSources();
  return {
    receipts,
    sources,
    events: new ReturnRequestedEvents(receipts, sources, ids, clock),
    inspect: new InspectReturnHandler(new FakeInspection(receipts), clock),
    get: new GetReturnReceiptHandler(receipts),
  };
}

describe('ReturnRequested (devolución aprobada en la tienda)', () => {
  it('abre la recepción esperando el producto; repetido = duplicate', async () => {
    const ctx = setup();
    expect(await ctx.events.handle(requested())).toEqual({ ok: true, value: 'applied' });
    const [receipt] = ctx.receipts.rows.values();
    expect(receipt?.snapshot()).toMatchObject({
      number: 'DEV-7',
      status: 'awaiting',
      externalReturnId: RETURN_ID,
      reason: { code: 'size_fit', restockable: true },
      customer: { name: 'Ana Torres' },
      items: [{ sku: 'POLO-M', quantity: 1, requestedRefundCents: 4990 }],
    });
    expect(await ctx.events.handle(requested())).toEqual({ ok: true, value: 'duplicate' });
  });

  it('una carrera con otra entrega es duplicate; sin pedido de venta, reintentar', async () => {
    const ctx = setup();
    ctx.receipts.raced = true;
    expect(await ctx.events.handle(requested())).toEqual({ ok: true, value: 'duplicate' });
    ctx.receipts.raced = false;
    ctx.sources.value = null;
    expect(await ctx.events.handle(requested())).toMatchObject({
      ok: false,
      error: { code: 'returns.order_not_received' },
    });
  });

  it('una solicitud que no calza con el pedido es un error; otros eventos no se consumen', async () => {
    const ctx = setup();
    expect(await ctx.events.handle(requested(5))).toMatchObject({
      ok: false,
      error: { code: 'returns.quantity_exceeds_shipped' },
    });
    const other = createIntegrationEvent(
      orderCancelledV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e002', occurredAt: NOW },
      {
        orderId: ORDER_ID,
        orderNumber: 10458,
        reason: 'x',
        cancelledBy: 'system',
        wasPaid: false,
        cancelledAt: NOW.toISOString(),
      },
    );
    expect(await ctx.events.handle(other)).toMatchObject({
      ok: false,
      error: { code: 'integration.unsupported_event' },
    });
  });
});

describe('Inspección desde el almacén', () => {
  it('aplica la decisión del almacén y arma ReturnInspected con los ids de la tienda', async () => {
    const ctx = setup();
    await ctx.events.handle(requested());
    const [receipt] = ctx.receipts.rows.values();
    const itemId = receipt!.snapshot().items[0]!.id;
    expect(returnInspectedMessage(receipt!, 'e0')).toBeNull();
    const result = await ctx.inspect.execute(
      new InspectReturnCommand(
        receipt!.id,
        0,
        {
          receivedAt: null,
          items: [{ itemId, condition: 'resellable', accepted: true, destination: 'stock', notes: null }],
        },
        staff,
      ),
    );
    expect(result.ok && result.value).toMatchObject({
      status: 'inspected',
      inspectedBy: { userId: 'user-1', name: 'Rosa' },
    });
    const message = returnInspectedMessage(receipt!, '0193a1b2-c3d4-7e5f-8a6b-00000000e003')!;
    expect(message).toMatchObject({ eventType: 'ReturnInspected', aggregateType: 'ReturnReceipt' });
    expect(
      parseIntegrationEvent({
        eventId: message.eventId,
        eventType: message.eventType,
        eventVersion: message.eventVersion,
        producer: 'erp',
        occurredAt: message.occurredAt.toISOString(),
        payload: message.payload,
      }),
    ).toMatchObject({
      ok: true,
      event: {
        payload: {
          returnId: RETURN_ID,
          orderId: ORDER_ID,
          receiptNumber: 'DEV-7',
          items: [
            { orderLineId: LINE_ID, quantity: 1, condition: 'resellable', accepted: true, notes: null },
          ],
        },
      },
    });
  });

  it('devuelve los errores del agregado y de la transacción', async () => {
    const ctx = setup();
    await ctx.events.handle(requested());
    const [receipt] = ctx.receipts.rows.values();
    expect(
      await ctx.inspect.execute(
        new InspectReturnCommand(receipt!.id, 0, { receivedAt: null, items: [] }, staff),
      ),
    ).toMatchObject({ ok: false, error: { code: 'returns.inspection_incomplete' } });
    expect(
      await ctx.inspect.execute(
        new InspectReturnCommand(receipt!.id, 3, { receivedAt: null, items: [] }, staff),
      ),
    ).toMatchObject({ ok: false, error: { code: 'returns.version_mismatch' } });
  });

  it('consulta el detalle y la bandeja', async () => {
    const ctx = setup();
    await ctx.events.handle(requested());
    const [receipt] = ctx.receipts.rows.values();
    expect((await ctx.get.execute(new GetReturnReceiptQuery(receipt!.id))).ok).toBe(true);
    expect(await ctx.get.execute(new GetReturnReceiptQuery('otra'))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_found' },
    });
    const seen: ReturnReceiptFilter[] = [];
    const queries: ReturnReceiptQueries = {
      list: async (filter) => {
        seen.push(filter);
        return { items: [], total: 0 };
      },
    };
    const filter = { status: 'awaiting' as const, q: 'DEV-7', page: 1, pageSize: 20 };
    expect(await new ListReturnReceiptsHandler(queries).execute(new ListReturnReceiptsQuery(filter))).toEqual(
      {
        items: [],
        total: 0,
      },
    );
    expect(seen).toEqual([filter]);
  });
});
