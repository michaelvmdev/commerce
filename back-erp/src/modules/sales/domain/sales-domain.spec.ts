import { unwrap } from '@commerce/kernel';
import { orderPaid } from '../../../../test/support/ecommerce-orders';
import { ecommerceOrderNumber, SalesOrder } from './sales-order';

const ORDER = '0193a1b2-c3d4-7e5f-8a6b-000000000a01';
const POLO = '0193a1b2-c3d4-7e5f-8a6b-0000000000c1';
const TAZA = '0193a1b2-c3d4-7e5f-8a6b-0000000000c2';
const L1 = '0193a1b2-c3d4-7e5f-8a6b-000000000b01';
const L2 = '0193a1b2-c3d4-7e5f-8a6b-000000000b02';
const NOW = new Date('2026-12-18T15:00:00.000Z');

const paid = (
  lines = [
    { orderLineId: L1, variantId: POLO, sku: 'POLO-M', quantity: 2, discountCents: 500 },
    { orderLineId: L2, variantId: TAZA, sku: 'TAZA', quantity: 1 },
  ],
) =>
  orderPaid({ eventId: ORDER, orderId: ORDER, orderNumber: 10004, lines, paidAt: NOW, shippingCents: 1_000 })
    .payload;

const create = (lines?: Parameters<typeof paid>[0]) =>
  unwrap(SalesOrder.fromEcommerce({ id: 's-1', lineIds: ['sl-1', 'sl-2'], order: paid(lines) }));

describe('SalesOrder', () => {
  it('nace aprobado desde OrderPaid con totales, cliente y líneas', () => {
    const order = create();
    const s = order.snapshot();
    expect(ecommerceOrderNumber(10004)).toBe('WEB-10004');
    expect(s).toMatchObject({
      number: 'WEB-10004',
      channel: 'ecommerce',
      externalReference: ORDER,
      status: 'approved',
      invoiceKind: 'boleta',
      warehouseId: null,
      buyer: { documentType: 'dni', documentNumber: '45678912', email: 'ana@example.com' },
      totals: { itemsSubtotalCents: 7_470, discountCents: 500, shippingCents: 1_000, totalCents: 7_970 },
      approvedAt: NOW,
      version: 0,
    });
    expect(s.lines.map((line) => [line.lineNumber, line.id, line.externalLineId, line.totalCents])).toEqual([
      [1, 'sl-1', L1, 4_480],
      [2, 'sl-2', L2, 2_490],
    ]);
    expect(order.pendingAllocation()).toHaveLength(2);
  });

  it('rechaza un pedido sin líneas o con una línea sin SKU del ERP', () => {
    const empty = SalesOrder.fromEcommerce({ id: 's', lineIds: [], order: { ...paid(), lines: [] } });
    expect(!empty.ok && empty.error.code).toBe('sales.empty_order');
    const missing = SalesOrder.fromEcommerce({
      id: 's',
      lineIds: ['a'],
      order: paid([{ orderLineId: L1, variantId: null, sku: 'BORRADO', quantity: 1 }] as never),
    });
    expect(!missing.ok && missing.error.code).toBe('sales.variant_missing');
    expect(() => SalesOrder.fromEcommerce({ id: 's', lineIds: [], order: paid() })).toThrow(/Faltan ids/);
  });

  it('anota la asignación de almacén y recalcula el estado', () => {
    const order = create();
    expect(order.applyAllocation([{ orderLineId: L1, warehouseId: 'w1' }])).toBe(true);
    expect(order.status).toBe('approved');
    expect(order.snapshot().warehouseId).toBeNull();
    expect(order.pendingAllocation().map((line) => line.externalLineId)).toEqual([L2]);
    expect(
      order.applyAllocation([
        { orderLineId: L1, warehouseId: 'w1' },
        { orderLineId: 'otra', warehouseId: 'w1' },
      ]),
    ).toBe(false);
    expect(order.applyAllocation([{ orderLineId: L2, warehouseId: 'w1' }])).toBe(true);
    expect(order.status).toBe('in_fulfillment');
    expect(order.snapshot().warehouseId).toBe('w1');
    expect(order.version).toBe(2);
  });

  it('despacha por almacén: exige elegir si son varios y marca lo despachado con su costo', () => {
    const order = create();
    expect(order.planDispatch(null).ok ? null : unwrapError(order.planDispatch(null))).toBe(
      'sales.nothing_to_dispatch',
    );
    order.applyAllocation([
      { orderLineId: L1, warehouseId: 'w2' },
      { orderLineId: L2, warehouseId: 'w1' },
    ]);
    expect(order.snapshot().warehouseId).toBeNull();
    const ambiguous = order.planDispatch(null);
    expect(!ambiguous.ok && ambiguous.error).toMatchObject({
      code: 'sales.warehouse_required',
      details: { warehouses: ['w1', 'w2'] },
    });
    expect(unwrapError(order.planDispatch('w9'))).toBe('sales.nothing_to_dispatch');
    const plan = unwrap(order.planDispatch('w2'));
    expect(plan.lines.map((line) => line.id)).toEqual(['sl-1']);
    order.markDispatched(new Map([['sl-1', 1_250.5]]));
    expect(order.status).toBe('partially_shipped');
    expect(order.snapshot().lines[0]).toMatchObject({ quantityShipped: 2, unitCostAtSaleCents: 1_250.5 });
    expect(unwrap(order.planDispatch(null)).warehouseId).toBe('w1');
    order.markDispatched(new Map([['sl-2', 800]]));
    expect(order.status).toBe('shipped');
    expect(order.pendingAllocation()).toEqual([]);
  });

  it('se anula si no salió nada; despachado, no', () => {
    const order = create();
    expect(unwrap(order.cancel('  Cliente desistió  ', NOW))).toBe(true);
    expect(order.snapshot()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Cliente desistió',
      cancelledAt: NOW,
    });
    expect(unwrap(order.cancel('otra vez', NOW))).toBe(false);
    expect(order.pendingAllocation()).toEqual([]);
    expect(unwrapError(order.planDispatch(null))).toBe('sales.order_cancelled');

    const blank = create();
    unwrap(blank.cancel('   ', NOW));
    expect(blank.snapshot().cancelReason).toBe('Anulado');

    const shipped = create();
    shipped.applyAllocation([{ orderLineId: L1, warehouseId: 'w1' }]);
    shipped.markDispatched(new Map([['sl-1', 100]]));
    expect(unwrapError(shipped.cancel('tarde', NOW))).toBe('sales.order_already_shipped');
    expect(SalesOrder.restore(shipped.snapshot()).id).toBe('s-1');
  });
});

function unwrapError(result: { ok: boolean; error?: { code: string } }): string | null {
  return result.ok ? null : (result.error?.code ?? null);
}
