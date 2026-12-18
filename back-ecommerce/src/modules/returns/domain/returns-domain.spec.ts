import {
  type DeliveredShipment,
  type RequestReturnInput,
  type ReturnableOrder,
  type ReturnReason,
  ReturnRequest,
  returnableLines,
  unitsShare,
} from './return-request';

const POLO = '0193a1b2-0000-7000-8000-000000000001';
const TAZA = '0193a1b2-0000-7000-8000-000000000002';
const GORRA = '0193a1b2-0000-7000-8000-000000000003';
const NOW = new Date('2026-12-20T15:00:00Z');
const DELIVERED_AT = new Date('2026-12-10T15:00:00Z');

const SIZE: ReturnReason = {
  code: 'size_fit',
  name: 'Talla / no me quedó',
  storePaysShipping: false,
  restockable: true,
  isDefect: false,
};
const WRONG: ReturnReason = {
  ...SIZE,
  code: 'wrong_item',
  name: 'Producto equivocado',
  storePaysShipping: true,
};
const DEFECT: ReturnReason = {
  code: 'defective',
  name: 'Producto defectuoso',
  storePaysShipping: true,
  restockable: false,
  isDefect: true,
};

const order: ReturnableOrder = {
  id: '0193a1b2-0000-7000-8000-0000000000aa',
  number: 10458,
  customerId: 'customer-1',
  customerName: 'Ana Quispe',
  email: 'ana@example.com',
  paid: true,
  lines: [
    {
      id: POLO,
      sku: 'POLO-M',
      productTitle: 'Polo',
      variantTitle: 'M',
      quantity: 2,
      totalCents: 9980,
      taxCents: 1522,
      isGift: false,
    },
    {
      id: TAZA,
      sku: 'TAZA',
      productTitle: 'Taza',
      variantTitle: null,
      quantity: 1,
      totalCents: 0,
      taxCents: 0,
      isGift: true,
    },
    {
      id: GORRA,
      sku: 'GORRA',
      productTitle: 'Gorra',
      variantTitle: null,
      quantity: 3,
      totalCents: 10000,
      taxCents: 1525,
      isGift: false,
    },
  ],
  shippingNetCents: 1000,
  shippingTaxCents: 153,
  windowDays: 30,
};

const delivered: DeliveredShipment[] = [
  {
    deliveredAt: DELIVERED_AT,
    items: [
      { orderLineId: POLO, quantity: 2 },
      { orderLineId: TAZA, quantity: 1 },
      { orderLineId: GORRA, quantity: 3 },
    ],
  },
];

let counter = 0;
function request(overrides: Partial<RequestReturnInput> = {}) {
  const items = overrides.items ?? [{ orderLineId: GORRA, quantity: 1 }];
  counter += 1;
  return ReturnRequest.request({
    id: `return-${counter}`,
    number: counter,
    order,
    shipments: delivered,
    previous: [],
    reason: SIZE,
    comment: null,
    now: NOW,
    ...overrides,
    items,
    itemIds: overrides.itemIds ?? items.map((_, index) => `item-${counter}-${index}`),
  });
}

function mustRequest(overrides: Partial<RequestReturnInput> = {}): ReturnRequest {
  const result = request(overrides);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const inspection = (target: ReturnRequest, accepted: (lineId: string) => boolean) => ({
  receiptNumber: 'DEV-1',
  receivedAt: new Date('2026-12-22T15:00:00Z'),
  inspectedAt: new Date('2026-12-22T16:00:00Z'),
  items: target.snapshot().items.map((item) => ({
    orderLineId: item.orderLineId,
    quantity: item.quantity,
    condition: 'resellable' as const,
    accepted: accepted(item.orderLineId),
    notes: accepted(item.orderLineId) ? null : '  Con señales de uso  ',
  })),
});

describe('Reparto de montos por unidad', () => {
  it('reparte por resto mayor y suma lo mismo por partes que todo junto', () => {
    expect(unitsShare(10000, 3, 0, 1)).toBe(3334);
    expect(unitsShare(10000, 3, 1, 1)).toBe(3333);
    expect(unitsShare(10000, 3, 1, 2)).toBe(6666);
    expect(unitsShare(10000, 3, 0, 1) + unitsShare(10000, 3, 1, 2)).toBe(10000);
    expect(unitsShare(0, 2, 0, 2)).toBe(0);
  });
});

describe('Qué se puede devolver', () => {
  it('cuenta lo entregado, el plazo de 30 días y lo ya devuelto; los regalos no', () => {
    const previous = [mustRequest({ items: [{ orderLineId: GORRA, quantity: 1 }] })];
    const lines = returnableLines(order, delivered, previous, NOW);
    expect(lines.find((line) => line.orderLineId === POLO)).toMatchObject({
      deliveredQuantity: 2,
      returnedQuantity: 0,
      returnableQuantity: 2,
      deadline: '2027-01-09',
      notReturnableReason: null,
    });
    expect(lines.find((line) => line.orderLineId === GORRA)).toMatchObject({
      returnedQuantity: 1,
      returnableQuantity: 2,
    });
    expect(lines.find((line) => line.orderLineId === TAZA)?.notReturnableReason).toBe('gift');
  });

  it('sin entrega no se devuelve; vencido el plazo, tampoco', () => {
    expect(returnableLines(order, [], [], NOW)[0]?.notReturnableReason).toBe('not_delivered');
    const late = returnableLines(order, delivered, [], new Date('2027-01-10T15:00:00Z'));
    expect(late[0]).toMatchObject({ notReturnableReason: 'window_expired', returnableQuantity: 0 });
    // Último día (hora de Lima): 9 de enero a las 23:00 todavía vale.
    expect(
      returnableLines(order, delivered, [], new Date('2027-01-10T04:00:00Z'))[0]?.notReturnableReason,
    ).toBe(null);
  });

  it('el plazo es el del pedido (política vigente al comprarlo)', () => {
    const short = { ...order, windowDays: 7 };
    // Entregado el 10/12: con 7 días, el 20/12 ya venció; con 30 sigue en plazo.
    expect(returnableLines(short, delivered, [], NOW)[0]?.notReturnableReason).toBe('window_expired');
    expect(returnableLines(order, delivered, [], NOW)[0]?.notReturnableReason).toBe(null);
  });

  it('lo que está todo en devoluciones vigentes ya no se devuelve; lo rechazado o cancelado se libera', () => {
    const all = mustRequest({ items: [{ orderLineId: POLO, quantity: 2 }] });
    expect(returnableLines(order, delivered, [all], NOW)[0]?.notReturnableReason).toBe('already_returned');
    const pending = mustRequest({
      items: [{ orderLineId: POLO, quantity: 2 }],
      reason: DEFECT,
      comment: 'Roto',
    });
    expect(pending.cancel(NOW).ok).toBe(true);
    expect(returnableLines(order, delivered, [pending], NOW)[0]?.returnableQuantity).toBe(2);
  });

  it('una línea entregada en dos despachos toma la última entrega para el plazo', () => {
    const split: DeliveredShipment[] = [
      { deliveredAt: DELIVERED_AT, items: [{ orderLineId: POLO, quantity: 1 }] },
      { deliveredAt: new Date('2026-12-15T15:00:00Z'), items: [{ orderLineId: POLO, quantity: 1 }] },
      { deliveredAt: new Date('2026-12-12T15:00:00Z'), items: [{ orderLineId: GORRA, quantity: 3 }] },
    ];
    expect(returnableLines(order, split, [], NOW)[0]).toMatchObject({
      deliveredQuantity: 2,
      deadline: '2027-01-14',
    });
  });
});

describe('Solicitud de devolución', () => {
  it('calcula el reembolso por unidad y se aprueba sola si el motivo es reponible', () => {
    const created = mustRequest({
      items: [
        { orderLineId: POLO, quantity: 1 },
        { orderLineId: GORRA, quantity: 2 },
      ],
      comment: '  Me   queda grande ',
    });
    const s = created.snapshot();
    expect(s).toMatchObject({
      status: 'approved',
      approvedAt: NOW,
      comment: 'Me queda grande',
      shippingRefundCents: 0,
      estimatedRefundCents: 4990 + 6667,
      orderNumber: 10458,
      email: 'ana@example.com',
    });
    expect(s.items.map((item) => [item.sku, item.refundCents, item.taxCents])).toEqual([
      ['POLO-M', 4990, 761],
      ['GORRA', 6667, 1017],
    ]);
    expect(created.belongsTo('customer-1')).toBe(true);
    expect(created.orderId).toBe(order.id);
  });

  it('las siguientes unidades de una línea toman el resto del reparto', () => {
    const first = mustRequest({ items: [{ orderLineId: GORRA, quantity: 1 }] });
    const second = mustRequest({ items: [{ orderLineId: GORRA, quantity: 2 }], previous: [first] });
    expect(first.snapshot().items[0]?.refundCents).toBe(3334);
    expect(second.snapshot().items[0]?.refundCents).toBe(6666);
  });

  it('devuelve el envío si la tienda paga el retorno, una sola vez por pedido', () => {
    const wrong = mustRequest({ reason: WRONG, items: [{ orderLineId: POLO, quantity: 1 }] });
    expect(wrong.snapshot()).toMatchObject({
      shippingRefundCents: 1000,
      shippingTaxCents: 153,
      estimatedRefundCents: 5990,
    });
    const again = mustRequest({ reason: WRONG, previous: [wrong] });
    expect(again.snapshot().shippingRefundCents).toBe(0);
  });

  it('un defecto exige comentario y queda esperando revisión', () => {
    expect(request({ reason: DEFECT })).toMatchObject({
      ok: false,
      error: { code: 'returns.comment_required' },
    });
    const defect = mustRequest({ reason: DEFECT, comment: 'No enciende' });
    expect(defect.snapshot()).toMatchObject({ status: 'requested', approvedAt: null });
  });

  it.each([
    [{ order: { ...order, paid: false } }, 'returns.order_not_returnable'],
    [{ items: [] }, 'returns.invalid_items'],
    [{ comment: 'x'.repeat(1001) }, 'returns.invalid_comment'],
    [{ items: [{ orderLineId: 'otra', quantity: 1 }] }, 'returns.line_not_found'],
    [
      {
        items: [
          { orderLineId: POLO, quantity: 1 },
          { orderLineId: POLO, quantity: 1 },
        ],
      },
      'returns.duplicate_line',
    ],
    [{ items: [{ orderLineId: TAZA, quantity: 1 }] }, 'returns.line_not_returnable'],
    [{ items: [{ orderLineId: POLO, quantity: 3 }] }, 'returns.invalid_quantity'],
    [{ items: [{ orderLineId: POLO, quantity: 1.5 }] }, 'returns.invalid_quantity'],
    [{ shipments: [] }, 'returns.line_not_returnable'],
  ] as [Partial<RequestReturnInput>, string][])('rechaza solicitudes inválidas (%#)', (overrides, code) => {
    expect(request(overrides)).toMatchObject({ ok: false, error: { code } });
  });

  it('explica por qué una línea no se devuelve', () => {
    const messages = [
      request({ items: [{ orderLineId: TAZA, quantity: 1 }] }),
      request({ shipments: [] }),
      request({ now: new Date('2027-02-01T15:00:00Z') }),
      request({ previous: [mustRequest({ items: [{ orderLineId: GORRA, quantity: 3 }] })] }),
    ].map((result) => (result.ok ? null : result.error.message));
    expect(messages).toEqual([
      'Taza es un regalo de la promoción: no se devuelve por separado',
      'Gorra aún no fue entregado',
      'El plazo para devolver Gorra venció el 09/01/2027',
      'Gorra ya está en otra devolución',
    ]);
  });

  it('exige un id por ítem', () => {
    expect(() => request({ itemIds: [] })).toThrow('Falta el id de un ítem');
  });
});

describe('Revisión, inspección y resolución', () => {
  it('el personal aprueba o rechaza una pendiente; no dos veces', () => {
    const pending = mustRequest({ reason: DEFECT, comment: 'Roto' });
    expect(pending.approve('staff-1', NOW).ok).toBe(true);
    expect(pending.snapshot()).toMatchObject({ status: 'approved', approvedByStaffId: 'staff-1' });
    expect(pending.approve('staff-1', NOW)).toMatchObject({
      ok: false,
      error: { code: 'returns.not_pending' },
    });

    const other = mustRequest({ reason: DEFECT, comment: 'Roto' });
    expect(other.reject('staff-1', 'no', NOW)).toMatchObject({
      ok: false,
      error: { code: 'returns.invalid_rejection_reason' },
    });
    expect(other.reject('staff-1', '  Las fotos   muestran uso ', NOW).ok).toBe(true);
    expect(other.snapshot()).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Las fotos muestran uso',
      rejectedAt: NOW,
    });
    expect(other.reject('staff-1', 'Otra vez', NOW).ok).toBe(false);
  });

  it('el cliente solo desiste mientras espera revisión', () => {
    const pending = mustRequest({ reason: DEFECT, comment: 'Roto' });
    expect(pending.cancel(NOW).ok).toBe(true);
    expect(pending.snapshot()).toMatchObject({ status: 'cancelled', cancelledAt: NOW });
    expect(mustRequest().cancel(NOW)).toMatchObject({
      ok: false,
      error: { code: 'returns.not_cancellable' },
    });
  });

  it('la inspección aprueba lo aceptado y el envío; luego el reembolso la resuelve', () => {
    const target = mustRequest({
      reason: WRONG,
      items: [
        { orderLineId: POLO, quantity: 1 },
        { orderLineId: GORRA, quantity: 1 },
      ],
    });
    expect(target.inspect(inspection(target, (line) => line === POLO))).toEqual({ ok: true, value: true });
    const s = target.snapshot();
    expect(s).toMatchObject({
      status: 'inspected',
      approvedRefundCents: 4990 + 1000,
      receiptNumber: 'DEV-1',
    });
    expect(s.items.map((item) => [item.accepted, item.inspectionNotes])).toEqual([
      [true, null],
      [false, 'Con señales de uso'],
    ]);
    expect(target.acceptedItems().map((item) => item.orderLineId)).toEqual([POLO]);
    // Repetido: no cambia nada.
    expect(target.inspect(inspection(target, () => false))).toEqual({ ok: true, value: false });

    expect(target.resolve(NOW)).toEqual({ ok: true, value: true });
    expect(target.snapshot()).toMatchObject({ status: 'resolved', resolvedAt: NOW });
    expect(target.resolve(NOW)).toEqual({ ok: true, value: false });
  });

  it('sin nada aceptado queda rechazada tras la inspección; con todo en cero, resuelta sin reembolso', () => {
    const rejected = mustRequest();
    expect(rejected.inspect(inspection(rejected, () => false)).ok).toBe(true);
    expect(rejected.snapshot()).toMatchObject({
      status: 'rejected_after_inspection',
      approvedRefundCents: 0,
    });

    const free = ReturnRequest.request({
      id: 'free',
      number: 99,
      order: {
        ...order,
        shippingNetCents: 0,
        lines: [{ ...order.lines[0]!, totalCents: 0, taxCents: 0 }],
      },
      shipments: delivered,
      previous: [],
      reason: SIZE,
      items: [{ orderLineId: POLO, quantity: 1 }],
      comment: null,
      itemIds: ['i'],
      now: NOW,
    });
    if (!free.ok) throw new Error(free.error.message);
    expect(free.value.inspect(inspection(free.value, () => true)).ok).toBe(true);
    expect(free.value.snapshot()).toMatchObject({ status: 'resolved', approvedRefundCents: 0 });
  });

  it('no inspecciona lo que no está aprobado ni lo que no coincide', () => {
    const pending = mustRequest({ reason: DEFECT, comment: 'Roto' });
    expect(pending.inspect(inspection(pending, () => true))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_approved' },
    });
    const approved = mustRequest();
    expect(approved.inspect({ ...inspection(approved, () => true), items: [] })).toMatchObject({
      ok: false,
      error: { code: 'returns.inspection_mismatch' },
    });
    expect(
      approved.inspect({
        ...inspection(approved, () => true),
        items: inspection(approved, () => true).items.map((item) => ({ ...item, quantity: 2 })),
      }),
    ).toMatchObject({ ok: false, error: { code: 'returns.inspection_mismatch' } });
  });

  it('no resuelve lo que no fue inspeccionado', () => {
    expect(mustRequest().resolve(NOW)).toMatchObject({ ok: false, error: { code: 'returns.not_inspected' } });
  });

  it('se restaura y guarda su versión', () => {
    const restored = ReturnRequest.restore(mustRequest().snapshot());
    restored.persistedAs(3);
    expect(restored.version).toBe(3);
    expect(restored.status).toBe('approved');
  });
});
