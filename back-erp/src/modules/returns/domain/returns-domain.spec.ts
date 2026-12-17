import { InventoryDocument } from '../../inventory/domain/inventory-document';
import { type InspectionInput, ReturnReceipt, type ReturnSource } from './return-receipt';

const NOW = new Date('2026-12-22T15:00:00Z');
const APPROVED_AT = new Date('2026-12-20T15:00:00Z');
const STAFF = { userId: 'user-1', name: 'Rosa Almacén' };

const source: ReturnSource = {
  salesOrderId: 'so-1',
  salesOrderNumber: 'WEB-10458',
  lines: [
    {
      id: 'line-polo',
      externalLineId: 'ext-polo',
      variantId: 'v-polo',
      sku: 'POLO-M',
      productName: 'Polo M',
      returnableQuantity: 2,
      unitCostCents: 2500.5,
      warehouseId: 'wh-1',
    },
    {
      id: 'line-gorra',
      externalLineId: 'ext-gorra',
      variantId: 'v-gorra',
      sku: 'GORRA',
      productName: 'Gorra',
      returnableQuantity: 1,
      unitCostCents: null,
      warehouseId: 'wh-1',
    },
    {
      id: 'line-taza',
      externalLineId: 'ext-taza',
      variantId: 'v-taza',
      sku: 'TAZA',
      productName: 'Taza',
      returnableQuantity: 0,
      unitCostCents: 800,
      warehouseId: null,
    },
  ],
};

const request = (items: { orderLineId: string; quantity: number; refundCents?: number }[]) => ({
  returnId: 'ret-1',
  returnNumber: 7,
  orderId: 'order-1',
  reason: { code: 'size_fit', name: 'Talla', restockable: true, isDefect: false },
  comment: '  Me queda grande ',
  customer: { name: 'Ana', email: 'ana@example.com' },
  items: items.map((item) => ({ refundCents: 4990, ...item })),
  approvedAt: APPROVED_AT,
});

function build(items: { orderLineId: string; quantity: number }[], src: ReturnSource = source) {
  return ReturnReceipt.fromEcommerce({
    id: 'rec-1',
    itemIds: items.map((_, index) => `item-${index}`),
    request: request(items),
    source: src,
    now: NOW,
  });
}

function mustBuild(items: { orderLineId: string; quantity: number }[]): ReturnReceipt {
  const result = build(items);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const inspection = (items: InspectionInput['items'], receivedAt: Date | null = null): InspectionInput => ({
  receivedAt,
  items,
  by: STAFF,
  now: NOW,
});

describe('Recepción de una devolución (ReturnRequested)', () => {
  it('toma las líneas del pedido de venta, el costo con que salieron y el almacén del despacho', () => {
    const receipt = mustBuild([{ orderLineId: 'ext-polo', quantity: 2 }]);
    expect(receipt.snapshot()).toMatchObject({
      number: 'DEV-7',
      status: 'awaiting',
      warehouseId: 'wh-1',
      salesOrderNumber: 'WEB-10458',
      customerComment: 'Me queda grande',
      items: [{ salesOrderLineId: 'line-polo', sku: 'POLO-M', quantity: 2, unitCostCents: 2500.5 }],
    });
    expect(receipt.id).toBe('rec-1');
    expect(receipt.version).toBe(0);
  });

  it.each([
    [[], 'returns.invalid_items'],
    [[{ orderLineId: 'otra', quantity: 1 }], 'returns.line_not_found'],
    [
      [
        { orderLineId: 'ext-polo', quantity: 1 },
        { orderLineId: 'ext-polo', quantity: 1 },
      ],
      'returns.duplicate_line',
    ],
    [[{ orderLineId: 'ext-polo', quantity: 3 }], 'returns.quantity_exceeds_shipped'],
    [[{ orderLineId: 'ext-polo', quantity: 0 }], 'returns.quantity_exceeds_shipped'],
  ])('rechaza solicitudes que no calzan con el pedido (%#)', (items, code) => {
    expect(build(items)).toMatchObject({ ok: false, error: { code } });
  });

  it('sin despacho registrado pide reintentar', () => {
    const src = { ...source, lines: source.lines.map((line) => ({ ...line, warehouseId: null })) };
    expect(build([{ orderLineId: 'ext-polo', quantity: 1 }], src)).toMatchObject({
      ok: false,
      error: { code: 'returns.not_shipped' },
    });
  });

  it('exige un id por ítem', () => {
    expect(() =>
      ReturnReceipt.fromEcommerce({
        id: 'x',
        itemIds: [],
        request: request([{ orderLineId: 'ext-polo', quantity: 1 }]),
        source,
        now: NOW,
      }),
    ).toThrow('Falta el id de un ítem');
  });
});

describe('Inspección', () => {
  it('acepta lo revendible al stock y rechaza con nota; agrupa por SKU y estado', () => {
    const receipt = mustBuild([
      { orderLineId: 'ext-polo', quantity: 2 },
      { orderLineId: 'ext-gorra', quantity: 1 },
    ]);
    const result = receipt.inspect(
      inspection([
        { itemId: 'item-0', condition: 'resellable', accepted: true, destination: 'stock', notes: '  ok  ' },
        {
          itemId: 'item-1',
          condition: 'damaged',
          accepted: false,
          destination: 'scrap',
          notes: 'Con manchas',
        },
      ]),
    );
    expect(result.ok).toBe(true);
    expect(receipt.snapshot()).toMatchObject({
      status: 'inspected',
      receivedAt: NOW,
      inspectedAt: NOW,
      inspectedBy: STAFF,
      version: 1,
      items: [
        { accepted: true, destination: 'stock', notes: 'ok' },
        { accepted: false, destination: null, notes: 'Con manchas' },
      ],
    });
    expect(receipt.restockLines()).toEqual([
      { variantId: 'v-polo', toStatus: 'available', quantity: 2, unitCostCents: 2501 },
    ]);
    expect([...receipt.acceptedBySalesLine()]).toEqual([['line-polo', 2]]);
    receipt.attachDocument('doc-1');
    expect(receipt.snapshot().inventoryDocumentId).toBe('doc-1');
    expect(receipt.inspect(inspection([]))).toMatchObject({
      ok: false,
      error: { code: 'returns.already_inspected' },
    });
  });

  it('cada destino entra al estado que le corresponde', () => {
    for (const [destination, status] of [
      ['quarantine', 'quarantine'],
      ['scrap', 'damaged'],
      ['supplier', 'quarantine'],
    ] as const) {
      const receipt = mustBuild([{ orderLineId: 'ext-polo', quantity: 1 }]);
      expect(
        receipt.inspect(
          inspection([
            { itemId: 'item-0', condition: 'defective', accepted: true, destination, notes: null },
          ]),
        ).ok,
      ).toBe(true);
      expect(receipt.restockLines()[0]?.toStatus).toBe(status);
    }
  });

  it.each([
    [[], 'returns.inspection_incomplete'],
    [
      [
        { itemId: 'item-0', condition: 'resellable', accepted: true, destination: 'stock', notes: null },
        { itemId: 'item-0', condition: 'resellable', accepted: true, destination: 'stock', notes: null },
      ],
      'returns.inspection_incomplete',
    ],
    [
      [{ itemId: 'otro', condition: 'resellable', accepted: true, destination: 'stock', notes: null }],
      'returns.inspection_incomplete',
    ],
    [
      [{ itemId: 'item-0', condition: 'nuevo', accepted: true, destination: 'stock', notes: null }],
      'returns.invalid_condition',
    ],
    [
      [{ itemId: 'item-0', condition: 'resellable', accepted: true, destination: null, notes: null }],
      'returns.destination_required',
    ],
    [
      [{ itemId: 'item-0', condition: 'damaged', accepted: true, destination: 'stock', notes: null }],
      'returns.not_resellable',
    ],
    [
      [{ itemId: 'item-0', condition: 'damaged', accepted: false, destination: null, notes: 'no' }],
      'returns.rejection_notes_required',
    ],
    [
      [
        {
          itemId: 'item-0',
          condition: 'damaged',
          accepted: false,
          destination: null,
          notes: 'x'.repeat(501),
        },
      ],
      'returns.invalid_notes',
    ],
  ] as [InspectionInput['items'], string][])('rechaza inspecciones inválidas (%#)', (items, code) => {
    const receipt = mustBuild([{ orderLineId: 'ext-polo', quantity: 1 }]);
    expect(receipt.inspect(inspection(items))).toMatchObject({ ok: false, error: { code } });
    expect(receipt.status).toBe('awaiting');
  });

  it('la fecha de recepción no es futura ni anterior a la aprobación', () => {
    const items = [
      { itemId: 'item-0', condition: 'resellable', accepted: true, destination: 'stock', notes: null },
    ] as const;
    for (const at of [new Date('2026-12-23T00:00:00Z'), new Date('2026-12-19T00:00:00Z')]) {
      expect(
        mustBuild([{ orderLineId: 'ext-polo', quantity: 1 }]).inspect(inspection(items, at)),
      ).toMatchObject({
        ok: false,
        error: { code: 'returns.invalid_received_at' },
      });
    }
    const receipt = mustBuild([{ orderLineId: 'ext-polo', quantity: 1 }]);
    expect(receipt.inspect(inspection(items, new Date('2026-12-21T10:00:00Z'))).ok).toBe(true);
    expect(receipt.snapshot().receivedAt).toEqual(new Date('2026-12-21T10:00:00Z'));
  });

  it('aceptar algo sin costo conocido no se puede (no entraría valorizado)', () => {
    const receipt = mustBuild([{ orderLineId: 'ext-gorra', quantity: 1 }]);
    expect(
      receipt.inspect(
        inspection([
          { itemId: 'item-0', condition: 'resellable', accepted: true, destination: 'stock', notes: null },
        ]),
      ),
    ).toMatchObject({ ok: false, error: { code: 'returns.cost_missing' } });
  });

  it('sin nada aceptado no hay nada que devolver al stock', () => {
    const receipt = mustBuild([{ orderLineId: 'ext-polo', quantity: 1 }]);
    receipt.inspect(
      inspection([
        { itemId: 'item-0', condition: 'damaged', accepted: false, destination: null, notes: 'Usado' },
      ]),
    );
    expect(receipt.restockLines()).toEqual([]);
    expect(receipt.acceptedBySalesLine().size).toBe(0);
  });

  it('se rehidrata tal cual', () => {
    const snapshot = mustBuild([{ orderLineId: 'ext-polo', quantity: 1 }]).snapshot();
    expect(ReturnReceipt.rehydrate(snapshot).snapshot()).toEqual(snapshot);
  });
});

describe('Documento de inventario customer_return', () => {
  const base = {
    id: 'doc-1',
    number: 'INV-000001',
    type: 'customer_return' as const,
    warehouseId: 'wh-1',
    reason: 'Devolución DEV-7',
    reference: 'DEV-7',
    occurredAt: NOW,
    createdBy: STAFF,
    now: NOW,
    lineIds: ['l1'],
  };

  it('entra con el costo y estado indicados, sin aprobación (SUNAT 05)', () => {
    const doc = InventoryDocument.create({
      ...base,
      lines: [
        { variantId: 'v', locationId: 'loc', quantity: 1, toStatus: 'quarantine', unitCostCents: 2500 },
      ],
    });
    expect(doc.ok && doc.value.snapshot()).toMatchObject({
      status: 'posted',
      lines: [{ direction: 'in', toStatus: 'quarantine', unitCostCents: 2500 }],
    });
    expect(doc.ok && doc.value.needsApproval).toBe(false);
    const available = InventoryDocument.create({
      ...base,
      lines: [{ variantId: 'v', locationId: 'loc', quantity: 1, unitCostCents: 2500 }],
    });
    expect(available.ok && available.value.snapshot().lines[0]?.toStatus).toBe('available');
  });

  it('exige el costo con que salió', () => {
    expect(
      InventoryDocument.create({ ...base, lines: [{ variantId: 'v', locationId: 'loc', quantity: 1 }] }),
    ).toMatchObject({ ok: false, error: { code: 'inventory.cost_required' } });
  });
});
