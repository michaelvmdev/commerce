import { unwrap } from '@commerce/kernel';
import { LOW_STOCK_THRESHOLD, onlineAvailable, onlineStockStatus, sellableOnline } from './availability';
import {
  InventoryDocument,
  type CreateDocumentInput,
  type LineInput,
  MANUAL_DOCUMENT_TYPES,
  sunatOperationType,
} from './inventory-document';
import { balanceKey, type BalanceKey, planPosting, type PostingSnapshot } from './posting';
import {
  holdsNetworkStock,
  isExpired,
  planConfirmation,
  planRelease,
  planReservation,
  type ReservationLine,
} from './reservations';
import { type AllocationCandidate, closeness, planAllocation, rankCandidates } from './allocation';
import { averageUnitCostCents, EMPTY_VALUATION, issue, receive, type Valuation } from './valuation';
import { normalizeCode, validateNewWarehouse, validateWarehouseSettings } from './warehouse';

const NOW = new Date('2026-12-17T15:00:00.000Z');
const STAFF = { userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000f1', name: 'Ana Almacén' };
const WAREHOUSE = '0193a1b2-c3d4-7e5f-8a6b-0000000000a1';
const GENERAL = '0193a1b2-c3d4-7e5f-8a6b-0000000000b1';
const SHELF = '0193a1b2-c3d4-7e5f-8a6b-0000000000b2';
const POLO = '0193a1b2-c3d4-7e5f-8a6b-0000000000c1';
const TAZA = '0193a1b2-c3d4-7e5f-8a6b-0000000000c2';

function document(
  type: CreateDocumentInput['type'],
  lines: LineInput[],
  reason: string | null = 'Conteo de diciembre',
) {
  return InventoryDocument.create({
    id: '0193a1b2-c3d4-7e5f-8a6b-0000000000d1',
    number: 'INV-000001',
    type,
    warehouseId: WAREHOUSE,
    reason,
    reference: null,
    occurredAt: NOW,
    createdBy: STAFF,
    now: NOW,
    lineIds: lines.map((_, index) => `0193a1b2-c3d4-7e5f-8a6b-0000000001${String(index).padStart(2, '0')}`),
    lines,
  });
}

function snapshot(
  valuations: Record<string, Valuation> = {},
  balances: [BalanceKey, number][] = [],
): PostingSnapshot {
  const map = new Map(balances.map(([key, quantity]) => [balanceKey(key), quantity]));
  return {
    valuation: (variantId) => valuations[variantId] ?? EMPTY_VALUATION,
    balance: (key) => map.get(balanceKey(key)) ?? 0,
  };
}

describe('valorización por promedio ponderado móvil', () => {
  it('recalcula el promedio con cada entrada (ejemplo del doc 13 §10.2)', () => {
    const start = receive(EMPTY_VALUATION, 40, 40_000);
    const after = receive(start, 60, 75_000);
    expect(after).toEqual({ quantity: 100, valueCents: 115_000 });
    expect(averageUnitCostCents(after)).toBe(1_150);
    expect(averageUnitCostCents(EMPTY_VALUATION)).toBeNull();
  });

  it('las salidas van al promedio y la última unidad se lleva lo que queda', () => {
    const stock = { quantity: 3, valueCents: 1_000 };
    const first = unwrap(issue(stock, 1));
    expect(first.costCents).toBe(333);
    const rest = unwrap(issue(first.valuation, 2));
    expect(rest).toEqual({ valuation: EMPTY_VALUATION, costCents: 667 });
    const tooMuch = issue(stock, 4);
    expect(tooMuch.ok ? null : tooMuch.error.code).toBe('inventory.valuation_underflow');
  });
});

describe('documento de inventario', () => {
  it('el saldo inicial exige costo y se contabiliza sin aprobación', () => {
    const missing = document(
      'initial_balance',
      [{ variantId: POLO, locationId: GENERAL, quantity: 10 }],
      null,
    );
    expect(missing.ok ? null : missing.error.code).toBe('inventory.cost_required');
    const created = unwrap(
      document(
        'initial_balance',
        [{ variantId: POLO, locationId: GENERAL, quantity: 10, unitCostCents: 2_000 }],
        null,
      ),
    );
    expect(created.needsApproval).toBe(false);
    expect(created.isPosted).toBe(false);
    expect(created.snapshot()).toMatchObject({ reasonCode: null, notes: null, status: 'posted' });
    expect(created.snapshot().lines[0]).toMatchObject({
      direction: 'in',
      toStatus: 'available',
      unitCostCents: 2_000,
    });
  });

  it('los ajustes exigen motivo, esperan aprobación y validan dirección y cantidades', () => {
    const noReason = document('shrinkage', [{ variantId: POLO, locationId: GENERAL, quantity: 1 }], ' ');
    expect(noReason.ok ? null : noReason.error.code).toBe('inventory.reason_required');
    const shrink = unwrap(
      document('shrinkage', [{ variantId: POLO, locationId: GENERAL, quantity: 2 }], 'Humedad'),
    );
    expect(shrink.needsApproval).toBe(true);
    expect(shrink.snapshot()).toMatchObject({
      status: 'pending_approval',
      reasonCode: 'shrinkage',
      notes: 'Humedad',
    });
    expect(shrink.snapshot().lines[0]).toMatchObject({ direction: 'out', fromStatus: 'available' });

    const inbound = document('theft', [
      { variantId: POLO, locationId: GENERAL, quantity: 1, direction: 'in' },
    ]);
    expect(inbound.ok ? null : inbound.error.code).toBe('inventory.invalid_direction');
    const noDirection = document('count_adjustment', [{ variantId: POLO, locationId: GENERAL, quantity: 1 }]);
    expect(noDirection.ok ? null : noDirection.error.code).toBe('inventory.direction_required');
    const count = unwrap(
      document('count_adjustment', [
        { variantId: POLO, locationId: GENERAL, quantity: 1, direction: 'in' },
        { variantId: TAZA, locationId: GENERAL, quantity: 2, direction: 'out' },
      ]),
    );
    expect(count.snapshot().lines.map((line) => line.direction)).toEqual(['in', 'out']);

    const fractional = document('damage', [{ variantId: POLO, locationId: GENERAL, quantity: 1.5 }]);
    expect(fractional.ok ? null : fractional.error.code).toBe('inventory.invalid_quantity');
    const badCost = document(
      'initial_balance',
      [{ variantId: POLO, locationId: GENERAL, quantity: 1, unitCostCents: -1 }],
      null,
    );
    expect(badCost.ok ? null : badCost.error.code).toBe('inventory.invalid_cost');
    const empty = document('damage', []);
    expect(empty.ok ? null : empty.error.code).toBe('inventory.invalid_lines');
    const repeated = document('damage', [
      { variantId: POLO, locationId: GENERAL, quantity: 1 },
      { variantId: POLO, locationId: GENERAL, quantity: 2 },
    ]);
    expect(repeated.ok ? null : repeated.error.code).toBe('inventory.duplicate_line');
    const longReason = document(
      'damage',
      [{ variantId: POLO, locationId: GENERAL, quantity: 1 }],
      'x'.repeat(501),
    );
    expect(longReason.ok ? null : longReason.error.code).toBe('inventory.invalid_reason');
  });

  it('valida fechas, referencias y cambios de estado', () => {
    const future = InventoryDocument.create({
      ...{
        id: 'x',
        number: 'INV-1',
        type: 'status_change' as const,
        warehouseId: WAREHOUSE,
        reason: 'Inspección',
        reference: null,
        createdBy: STAFF,
        now: NOW,
        lineIds: ['l1'],
        lines: [
          {
            variantId: POLO,
            locationId: GENERAL,
            quantity: 1,
            fromStatus: 'available' as const,
            toStatus: 'damaged' as const,
          },
        ],
      },
      occurredAt: new Date(NOW.getTime() + 60_000),
    });
    expect(future.ok ? null : future.error.code).toBe('inventory.future_date');
    const same = document('status_change', [
      { variantId: POLO, locationId: GENERAL, quantity: 1, fromStatus: 'available', toStatus: 'available' },
    ]);
    expect(same.ok ? null : same.error.code).toBe('inventory.invalid_status_change');
    const change = unwrap(
      document('status_change', [
        { variantId: POLO, locationId: GENERAL, quantity: 1, fromStatus: 'available', toStatus: 'damaged' },
      ]),
    );
    expect(change.needsApproval).toBe(false);
    expect(change.snapshot().lines[0]?.direction).toBe('none');
    const longReference = InventoryDocument.create({
      id: 'x',
      number: 'INV-1',
      type: 'damage',
      warehouseId: WAREHOUSE,
      reason: 'Golpe',
      reference: 'r'.repeat(121),
      occurredAt: NOW,
      createdBy: STAFF,
      now: NOW,
      lineIds: ['l1'],
      lines: [{ variantId: POLO, locationId: GENERAL, quantity: 1 }],
    });
    expect(longReference.ok ? null : longReference.error.code).toBe('inventory.invalid_reference');
    expect(() =>
      InventoryDocument.create({
        id: 'x',
        number: 'INV-1',
        type: 'damage',
        warehouseId: WAREHOUSE,
        reason: 'Golpe',
        reference: ' OC-12 ',
        occurredAt: NOW,
        createdBy: STAFF,
        now: NOW,
        lineIds: [],
        lines: [{ variantId: POLO, locationId: GENERAL, quantity: 1 }],
      }),
    ).toThrow('Falta el id');
  });

  it('la recepción de compra exige el costo y entra al estado indicado', () => {
    const missing = document(
      'purchase_receipt',
      [{ variantId: POLO, locationId: GENERAL, quantity: 1 }],
      null,
    );
    expect(missing.ok ? null : missing.error.message).toBe('La recepción exige el costo de la compra');
    const doc = unwrap(
      document(
        'purchase_receipt',
        [{ variantId: POLO, locationId: GENERAL, quantity: 3, toStatus: 'quarantine', unitCostCents: 904 }],
        'Recepción REC-000001',
      ),
    );
    expect(doc.snapshot()).toMatchObject({ status: 'posted', reasonCode: 'purchase_receipt' });
    expect(doc.snapshot().lines[0]).toMatchObject({
      direction: 'in',
      toStatus: 'quarantine',
      unitCostCents: 904,
    });
    expect(doc.needsApproval).toBe(false);
  });

  it('se contabiliza una vez; solo un ajuste pendiente se anula', () => {
    const shrink = unwrap(
      document('shrinkage', [{ variantId: POLO, locationId: GENERAL, quantity: 2 }], 'Humedad'),
    );
    shrink.awaitApproval('0193a1b2-c3d4-7e5f-8a6b-0000000000e1');
    expect(shrink.snapshot().approvalRequestId).toBe('0193a1b2-c3d4-7e5f-8a6b-0000000000e1');
    unwrap(shrink.markPosted(STAFF, NOW));
    expect(shrink.snapshot()).toMatchObject({ status: 'posted', postedAt: NOW, postedBy: STAFF, version: 2 });
    expect(shrink.isPosted).toBe(true);
    const again = shrink.markPosted(STAFF, NOW);
    expect(again.ok ? null : again.error.code).toBe('inventory.document_not_postable');
    const cancelPosted = shrink.cancel('Ya no', NOW);
    expect(cancelPosted.ok ? null : cancelPosted.error.code).toBe('inventory.document_not_pending');

    const other = unwrap(
      document('damage', [{ variantId: POLO, locationId: GENERAL, quantity: 1 }], 'Golpe'),
    );
    unwrap(other.cancel('  ', NOW));
    expect(other.snapshot()).toMatchObject({ status: 'cancelled', cancelReason: 'Anulado', version: 1 });
    const postCancelled = other.markPosted(STAFF, NOW);
    expect(postCancelled.ok).toBe(false);
  });

  it('asigna el tipo de operación SUNAT del kardex', () => {
    expect(sunatOperationType('initial_balance')).toBe('16');
    expect(sunatOperationType('shrinkage')).toBe('13');
    expect(sunatOperationType('customer_return')).toBe('05');
    expect(sunatOperationType('damage')).toBe('14');
    expect(sunatOperationType('internal_consumption')).toBe('12');
    expect(sunatOperationType('theft')).toBe('99');
    expect(sunatOperationType('count_adjustment')).toBe('99');
    expect(sunatOperationType('status_change')).toBeNull();
    expect(sunatOperationType('sale_shipment')).toBe('01');
    expect(sunatOperationType('purchase_receipt')).toBe('02');
    expect(MANUAL_DOCUMENT_TYPES).not.toContain('sale_shipment');
    const sale = unwrap(
      document('sale_shipment', [{ variantId: POLO, locationId: GENERAL, quantity: 2 }], null),
    );
    expect(sale.snapshot()).toMatchObject({
      status: 'posted',
      reasonCode: 'sale_shipment',
      lines: [{ direction: 'out', fromStatus: 'available', toStatus: null }],
    });
    expect(sale.needsApproval).toBe(false);
  });
});

describe('motor de contabilización', () => {
  it('la revaloración sube el valor de lo que queda; lo vendido no entra al inventario', () => {
    const doc = unwrap(
      document(
        'cost_revaluation',
        [{ variantId: POLO, locationId: GENERAL, quantity: 100, valueCents: 10_000 }],
        'Liquidación LIQ-000001',
      ),
    );
    expect(doc.snapshot().lines[0]).toMatchObject({
      direction: 'none',
      unitCostCents: null,
      valueCents: 10_000,
    });
    const plan = unwrap(
      planPosting(doc.snapshot(), snapshot({ [POLO]: { quantity: 60, valueCents: 60_000 } })),
    );
    expect(plan.movements[0]).toMatchObject({
      direction: 'none',
      quantity: 0,
      totalCostCents: 6_000,
      balanceQuantityAfter: 60,
      sunatOperationType: null,
    });
    expect(plan.valuations.get(POLO)).toEqual({ quantity: 60, valueCents: 66_000 });
    expect(plan.balances.size).toBe(0);
    const soldOut = unwrap(planPosting(doc.snapshot(), snapshot()));
    expect(soldOut.movements[0]).toMatchObject({ totalCostCents: 0, unitCostCents: 0 });
  });

  it('la revaloración exige un valor entero positivo', () => {
    for (const valueCents of [undefined, 0, 1.5, 10_000_000_001]) {
      const doc = document(
        'cost_revaluation',
        [{ variantId: POLO, locationId: GENERAL, quantity: 1, valueCents }],
        'Liq',
      );
      expect(doc.ok ? 'ok' : doc.error.code).toBe('inventory.invalid_value');
    }
    expect(sunatOperationType('cost_revaluation')).toBeNull();
  });

  it('el saldo inicial entra al costo indicado con el kardex valorizado', () => {
    const doc = unwrap(
      document(
        'initial_balance',
        [
          { variantId: POLO, locationId: GENERAL, quantity: 40, unitCostCents: 1_000 },
          { variantId: POLO, locationId: SHELF, quantity: 60, unitCostCents: 1_250 },
        ],
        null,
      ),
    );
    const plan = unwrap(planPosting(doc.snapshot(), snapshot()));
    expect(
      plan.movements.map((m) => [m.totalCostCents, m.balanceQuantityAfter, m.averageCostAfterCents]),
    ).toEqual([
      [40_000, 40, 1_000],
      [75_000, 100, 1_150],
    ]);
    expect(plan.movements[0]).toMatchObject({
      direction: 'in',
      toStatus: 'available',
      sunatOperationType: '16',
    });
    expect(plan.valuations.get(POLO)).toEqual({ quantity: 100, valueCents: 115_000 });
    expect([...plan.balances.values()].map((b) => [b.locationId, b.status, b.quantity])).toEqual([
      [GENERAL, 'available', 40],
      [SHELF, 'available', 60],
    ]);
  });

  it('las salidas exigen stock en la ubicación y el estado de origen, y salen al promedio', () => {
    const doc = unwrap(
      document('shrinkage', [{ variantId: POLO, locationId: GENERAL, quantity: 5 }], 'Humedad'),
    );
    const short = planPosting(
      doc.snapshot(),
      snapshot({ [POLO]: { quantity: 10, valueCents: 11_500 } }, [
        [{ variantId: POLO, locationId: GENERAL, status: 'available' }, 3],
      ]),
    );
    expect(short.ok ? null : short.error).toMatchObject({
      code: 'inventory.insufficient_stock',
      details: { requested: 5, available: 3, status: 'available' },
    });
    const plan = unwrap(
      planPosting(
        doc.snapshot(),
        snapshot({ [POLO]: { quantity: 10, valueCents: 11_500 } }, [
          [{ variantId: POLO, locationId: GENERAL, status: 'available' }, 10],
        ]),
      ),
    );
    expect(plan.movements[0]).toMatchObject({
      direction: 'out',
      totalCostCents: 5_750,
      unitCostCents: 1_150,
      balanceQuantityAfter: 5,
      sunatOperationType: '13',
    });
  });

  it('una entrada por conteo usa el promedio o exige costo si no hay', () => {
    const doc = unwrap(
      document('count_adjustment', [{ variantId: TAZA, locationId: GENERAL, quantity: 2, direction: 'in' }]),
    );
    const noCost = planPosting(doc.snapshot(), snapshot());
    expect(noCost.ok ? null : noCost.error.code).toBe('inventory.cost_required');
    const plan = unwrap(
      planPosting(doc.snapshot(), snapshot({ [TAZA]: { quantity: 3, valueCents: 1_000 } })),
    );
    expect(plan.movements[0]).toMatchObject({ totalCostCents: 667, balanceQuantityAfter: 5 });
    const withCost = unwrap(
      document('count_adjustment', [
        { variantId: TAZA, locationId: GENERAL, quantity: 2, direction: 'in', unitCostCents: 400 },
      ]),
    );
    expect(unwrap(planPosting(withCost.snapshot(), snapshot())).movements[0]?.totalCostCents).toBe(800);
  });

  it('el cambio de estado mueve cantidad entre estados sin tocar la valorización', () => {
    const doc = unwrap(
      document('status_change', [
        { variantId: POLO, locationId: GENERAL, quantity: 2, fromStatus: 'available', toStatus: 'damaged' },
      ]),
    );
    const plan = unwrap(
      planPosting(
        doc.snapshot(),
        snapshot({ [POLO]: { quantity: 4, valueCents: 4_000 } }, [
          [{ variantId: POLO, locationId: GENERAL, status: 'available' }, 4],
        ]),
      ),
    );
    expect(plan.movements[0]).toMatchObject({
      direction: 'none',
      totalCostCents: 2_000,
      sunatOperationType: null,
    });
    expect(plan.valuations.get(POLO)).toEqual({ quantity: 4, valueCents: 4_000 });
    expect([...plan.balances.values()].map((b) => [b.status, b.quantity])).toEqual([
      ['available', 2],
      ['damaged', 2],
    ]);
    const empty = unwrap(
      planPosting(
        doc.snapshot(),
        snapshot({}, [[{ variantId: POLO, locationId: GENERAL, status: 'available' }, 2]]),
      ),
    );
    expect(empty.movements[0]?.unitCostCents).toBe(0);
  });

  it('una salida sin unidades valorizadas falla (saldos inconsistentes)', () => {
    const doc = unwrap(
      document('theft', [{ variantId: POLO, locationId: GENERAL, quantity: 1 }], 'Denuncia 123'),
    );
    const result = planPosting(
      doc.snapshot(),
      snapshot({}, [[{ variantId: POLO, locationId: GENERAL, status: 'available' }, 1]]),
    );
    expect(result.ok ? null : result.error.code).toBe('inventory.valuation_underflow');
  });
});

describe('disponible online', () => {
  const line = {
    onHand: 10,
    blocked: 2,
    reserved: 1,
    sellsOnline: true,
    isActive: true,
    onlineBufferUnits: 0,
  };

  it('suma los almacenes activos que venden online, con colchón y sin bajar de cero', () => {
    expect(
      onlineAvailable([
        line,
        { ...line, onlineBufferUnits: 2 },
        { ...line, sellsOnline: false },
        { ...line, isActive: false },
        { ...line, onHand: 1, blocked: 0, reserved: 0, onlineBufferUnits: 2 },
      ]),
    ).toBe(7 + 5);
    expect(sellableOnline(12, 4)).toBe(8);
    expect(sellableOnline(2, 4)).toBe(0);
  });

  it('informa agotado, poco stock o disponible', () => {
    expect(onlineStockStatus(0)).toBe('out_of_stock');
    expect(onlineStockStatus(LOW_STOCK_THRESHOLD)).toBe('low_stock');
    expect(onlineStockStatus(LOW_STOCK_THRESHOLD + 1)).toBe('in_stock');
  });
});

describe('reservas de red', () => {
  const L1 = '0193a1b2-c3d4-7e5f-8a6b-0000000010a1';
  const L2 = '0193a1b2-c3d4-7e5f-8a6b-0000000010a2';
  const L3 = '0193a1b2-c3d4-7e5f-8a6b-0000000010a3';
  const held = (
    orderLineId: string,
    status: ReservationLine['status'],
    quantity = 1,
    variantId = POLO,
  ): ReservationLine => ({
    id: `r-${orderLineId}`,
    orderLineId,
    variantId,
    quantity,
    status,
    expiresAt: status === 'soft' ? NOW : null,
    warehouseId: status === 'allocated' ? 'w-1' : null,
  });

  it('suma la demanda por SKU y es idempotente por línea', () => {
    const fresh = unwrap(
      planReservation(
        [],
        [
          { orderLineId: L1, variantId: POLO, quantity: 2 },
          { orderLineId: L2, variantId: POLO, quantity: 1 },
          { orderLineId: L3, variantId: TAZA, quantity: 1 },
        ],
      ),
    );
    expect([...fresh.demand.entries()]).toEqual([
      [POLO, 3],
      [TAZA, 1],
    ]);
    const repeated = unwrap(
      planReservation(
        [held(L1, 'soft', 2), held(L2, 'confirmed'), held(L3, 'expired', 1, TAZA)],
        [
          { orderLineId: L1, variantId: POLO, quantity: 2 },
          { orderLineId: L2, variantId: POLO, quantity: 1 },
          { orderLineId: L3, variantId: TAZA, quantity: 1 },
        ],
      ),
    );
    expect(repeated.toRefresh.map((line) => line.orderLineId)).toEqual([L1]);
    expect(repeated.toHold.map((line) => line.orderLineId)).toEqual([L3]);
    expect([...repeated.demand.entries()]).toEqual([[TAZA, 1]]);
  });

  it('rechaza líneas repetidas o con otro SKU o cantidad', () => {
    const duplicated = planReservation(
      [],
      [
        { orderLineId: L1, variantId: POLO, quantity: 1 },
        { orderLineId: L1, variantId: POLO, quantity: 1 },
      ],
    );
    expect(duplicated.ok ? null : duplicated.error.code).toBe('inventory.duplicate_order_line');
    const mismatch = planReservation(
      [held(L1, 'soft', 2)],
      [{ orderLineId: L1, variantId: POLO, quantity: 3 }],
    );
    expect(mismatch.ok ? null : mismatch.error.code).toBe('inventory.reservation_mismatch');
  });

  it('confirma, vuelve a tomar lo vencido, libera y vence', () => {
    const lines = [held(L1, 'soft'), held(L2, 'expired', 2), held(L3, 'confirmed')];
    const confirmation = planConfirmation(lines);
    expect(confirmation.toConfirm.map((line) => line.orderLineId)).toEqual([L1]);
    expect(confirmation.toRehold.map((line) => line.orderLineId)).toEqual([L2]);
    expect([...confirmation.demand.entries()]).toEqual([[POLO, 2]]);
    expect(planRelease(lines).map((line) => line.orderLineId)).toEqual([L1, L3]);
    expect(
      planRelease([held(L1, 'allocated'), held(L2, 'consumed')]).map((line) => line.orderLineId),
    ).toEqual([L1]);
    expect(holdsNetworkStock('allocated')).toBe(false);
    expect(isExpired(held(L1, 'soft'), NOW)).toBe(true);
    expect(isExpired(held(L1, 'soft'), new Date(NOW.getTime() - 1))).toBe(false);
    expect(isExpired(held(L3, 'confirmed'), NOW)).toBe(false);
  });
});

describe('abastecimiento de pedidos', () => {
  const candidate = (
    warehouseId: string,
    stock: Record<string, number>,
    options: { priority?: number; ubigeoCode?: string | null } = {},
  ): AllocationCandidate => ({
    warehouseId,
    code: warehouseId.toUpperCase(),
    priority: options.priority ?? 0,
    ubigeoCode: options.ubigeoCode === undefined ? null : options.ubigeoCode,
    available: new Map(Object.entries(stock)),
  });
  const lines = [
    { key: 'l1', variantId: POLO, quantity: 2 },
    { key: 'l2', variantId: TAZA, quantity: 1 },
  ];

  it('mide la cercanía por Ubigeo', () => {
    expect(closeness('150122', '150122')).toBe(3);
    expect(closeness('150101', '150122')).toBe(2);
    expect(closeness('150201', '150122')).toBe(1);
    expect(closeness('040101', '150122')).toBe(0);
    expect(closeness(null, '150122')).toBe(0);
    expect(closeness('150122', null)).toBe(0);
  });

  it('prefiere un solo almacén para todo el pedido; entre ellos, el más cercano y de mayor prioridad', () => {
    const far = candidate('alm01', { [POLO]: 10, [TAZA]: 10 }, { priority: 10, ubigeoCode: '040101' });
    const near = candidate('tda01', { [POLO]: 5, [TAZA]: 5 }, { ubigeoCode: '150122' });
    const nearPartial = candidate('tda02', { [POLO]: 5 }, { ubigeoCode: '150122', priority: 99 });
    const plan = planAllocation(lines, [far, nearPartial, near], '150122');
    expect([...plan.assignments.values()]).toEqual(['tda01', 'tda01']);
    expect(plan.pending).toEqual([]);
    expect(rankCandidates([far, near], null).map((c) => c.warehouseId)).toEqual(['alm01', 'tda01']);
    expect(rankCandidates([candidate('b', {}), candidate('a', {})], null).map((c) => c.warehouseId)).toEqual([
      'a',
      'b',
    ]);
  });

  it('si ninguno cubre todo, divide por línea y deja pendiente lo que no cabe', () => {
    const polos = candidate('alm01', { [POLO]: 3 });
    const tazas = candidate('tda01', { [TAZA]: 1 });
    const split = planAllocation(
      [...lines, { key: 'l3', variantId: POLO, quantity: 2 }],
      [polos, tazas],
      null,
    );
    expect(Object.fromEntries(split.assignments)).toEqual({ l1: 'alm01', l2: 'tda01' });
    expect(split.pending).toEqual(['l3']);
    expect(planAllocation(lines, [], '150122')).toEqual({ assignments: new Map(), pending: ['l1', 'l2'] });
  });
});

describe('almacenes', () => {
  const settings = {
    name: ' Tienda Miraflores ',
    ubigeoCode: '150122',
    address: ' Av. Larco 123 ',
    sellsOnline: true,
    onlineBufferUnits: 2,
    priority: 10,
    isActive: true,
  };

  it('normaliza el código y valida la configuración', () => {
    expect(normalizeCode(' tda-01 ', 20)).toBe('TDA-01');
    expect(normalizeCode('con espacio', 20)).toBeNull();
    expect(unwrap(validateNewWarehouse({ ...settings, code: 'tda01', kind: 'store' }))).toMatchObject({
      code: 'TDA01',
      name: 'Tienda Miraflores',
      address: 'Av. Larco 123',
    });
    const badCode = validateNewWarehouse({ ...settings, code: '-x', kind: 'store' });
    expect(badCode.ok ? null : badCode.error.code).toBe('inventory.invalid_code');
    const badName = validateNewWarehouse({ ...settings, name: ' ', code: 'TDA01', kind: 'store' });
    expect(badName.ok ? null : badName.error.code).toBe('inventory.invalid_name');
    const cases: [Partial<typeof settings>, string][] = [
      [{ ubigeoCode: '15' }, 'inventory.invalid_ubigeo'],
      [{ address: 'x'.repeat(251) }, 'inventory.invalid_address'],
      [{ onlineBufferUnits: -1 }, 'inventory.invalid_buffer'],
      [{ priority: 1.5 }, 'inventory.invalid_priority'],
    ];
    for (const [patch, code] of cases) {
      const result = validateWarehouseSettings({ ...settings, ...patch });
      expect(result.ok ? null : result.error.code).toBe(code);
    }
    expect(
      unwrap(validateWarehouseSettings({ ...settings, address: null, ubigeoCode: null })).address,
    ).toBeNull();
  });
});
