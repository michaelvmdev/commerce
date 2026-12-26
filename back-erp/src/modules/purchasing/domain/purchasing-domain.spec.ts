import {
  formatDecimal,
  igvCents,
  lineValueCents,
  microsToCents,
  parseDecimal,
  roundDiv,
  toPenCents,
  unitCostMicrosPen,
} from './amounts';
import { receiveGoods, type ReceiptInput } from './goods-receipt';
import { type OrderHeaderInput, type OrderLineInput, PurchaseOrder } from './purchase-order';
import { type BankAccountInput, DETRACTION_BANK, Supplier, type SupplierData } from './supplier';

const NOW = new Date('2026-12-28T15:00:00Z');
const STAFF = { userId: 'user-1', name: 'Ana Compras' };
const OTHER = { userId: 'user-2', name: 'Luis Gerente' };

const data: SupplierData = {
  legalName: '  Distribuidora Andina S.A.C. ',
  tradeName: 'Andina',
  kind: 'goods',
  country: 'pe',
  fiscalAddress: 'Av. Argentina 123, Lima',
  ubigeoCode: '150101',
  paymentTermsDays: 30,
  currency: 'PEN',
  isPerceptionAgent: false,
  isWithholdingAgent: false,
  isGoodTaxpayer: true,
  email: 'Ventas@Andina.pe',
  phone: '014445555',
  website: null,
  notes: null,
};

function supplier(overrides: Partial<SupplierData> = {}): Supplier {
  const created = Supplier.create({
    id: 'sup-1',
    documentType: 'ruc',
    documentNumber: '20100070970',
    data: { ...data, ...overrides },
    contacts: [{ name: 'Carla Ventas', role: 'Ventas', email: 'carla@andina.pe', isPrimary: true }],
    contactIds: ['c-1'],
    now: NOW,
  });
  if (!created.ok) throw new Error(created.error.message);
  return created.value;
}

const header: OrderHeaderInput = {
  supplierId: 'sup-1',
  warehouseId: 'wh-1',
  currency: 'PEN',
  exchangeRate: null,
  paymentTermsDays: 30,
  expectedAt: '2027-01-05',
  deliveryAddress: null,
  notes: ' Entregar por la mañana ',
};

const lines: OrderLineInput[] = [
  {
    variantId: 'v-polo',
    description: 'Polo algodón M',
    purchaseUomCode: 'cja',
    uomFactor: 12,
    quantity: 10,
    unitPrice: '120.5',
    discountPercent: '10',
    taxCategory: 'gravado',
    expectedAt: null,
  },
  {
    variantId: 'v-libro',
    description: 'Libro de cocina',
    purchaseUomCode: null,
    uomFactor: 1,
    quantity: 3,
    unitPrice: '33.333333',
    discountPercent: null,
    taxCategory: 'exonerado',
    expectedAt: null,
  },
];

function order(overrides: Partial<OrderHeaderInput> = {}, orderLines = lines): PurchaseOrder {
  const created = PurchaseOrder.create({
    id: 'po-1',
    number: 'OC-000001',
    header: { ...header, ...overrides },
    lines: orderLines,
    lineIds: orderLines.map((_, index) => `pol-${index + 1}`),
    igvRateBasisPoints: 1800,
    createdByUserId: STAFF.userId,
    now: NOW,
  });
  if (!created.ok) throw new Error(created.error.message);
  return created.value;
}

function approved(overrides: Partial<OrderHeaderInput> = {}): PurchaseOrder {
  const po = order(overrides);
  po.awaitApproval('req-1');
  po.approve(NOW);
  return po;
}

describe('importes de compras', () => {
  it('lee y escribe decimales exactos', () => {
    expect(parseDecimal('12.5', 6)).toBe(12_500_000n);
    expect(parseDecimal('0.000001', 6)).toBe(1n);
    expect(parseDecimal('7', 2)).toBe(700n);
    expect(parseDecimal(' 42 ', 2)).toBe(4200n);
    expect(parseDecimal('1.2345678', 6)).toBeNull();
    expect(parseDecimal('-1', 6)).toBeNull();
    expect(parseDecimal('123456789', 6, 8)).toBeNull();
    expect(formatDecimal(12_500_000n, 6)).toBe('12.500000');
    expect(formatDecimal(-5n, 2)).toBe('-0.05');
    expect(formatDecimal(42n, 0)).toBe('42');
  });

  it('redondea la mitad hacia arriba', () => {
    expect(roundDiv(5n, 10n)).toBe(1n);
    expect(roundDiv(4n, 10n)).toBe(0n);
    expect(roundDiv(15n, 10n)).toBe(2n);
  });

  it('calcula valor, IGV, costo por unidad base y conversión a soles', () => {
    // 10 cajas × 120,50 × 0,90 = 1 084,50
    expect(lineValueCents({ quantity: 10, unitPriceMicros: 120_500_000n, discountHundredths: 1_000n })).toBe(
      108_450,
    );
    // 3 × 33,333333 = 99,999999 → 100,00
    expect(lineValueCents({ quantity: 3, unitPriceMicros: 33_333_333n, discountHundredths: 0n })).toBe(
      10_000,
    );
    expect(igvCents(108_450, 1800)).toBe(19_521);
    // 120,50 × 0,90 ÷ 12 = 9,0375 por unidad
    const cost = unitCostMicrosPen(
      { unitPriceMicros: 120_500_000n, discountHundredths: 1_000n },
      12,
      1_000_000n,
    );
    expect(cost).toBe(9_037_500n);
    expect(microsToCents(cost)).toBe(904);
    // 3,75 soles por dólar
    expect(toPenCents(10_000, 3_750_000n)).toBe(37_500);
  });
});

describe('proveedor', () => {
  it('nace como prospecto con el documento validado y los datos normalizados', () => {
    const s = supplier().snapshot();
    expect(s.status).toBe('prospect');
    expect(s.documentNumber).toBe('20100070970');
    expect(s.legalName).toBe('Distribuidora Andina S.A.C.');
    expect(s.country).toBe('PE');
    expect(s.email).toBe('ventas@andina.pe');
    expect(s.contacts).toEqual([
      {
        id: 'c-1',
        name: 'Carla Ventas',
        role: 'Ventas',
        email: 'carla@andina.pe',
        phone: null,
        isPrimary: true,
      },
    ]);
  });

  it('rechaza un RUC inválido y un documento que no cuadra con el país', () => {
    const base = { id: 's', data, contacts: [], contactIds: [], now: NOW };
    const badRuc = Supplier.create({ ...base, documentType: 'ruc', documentNumber: '20100070971' });
    expect(!badRuc.ok && badRuc.error.code).toBe('ruc.invalid_check_digit');
    const foreignInPeru = Supplier.create({
      ...base,
      documentType: 'foreign_tax_id',
      documentNumber: 'US-12345',
    });
    expect(!foreignInPeru.ok && foreignInPeru.error.code).toBe('purchasing.document_country_mismatch');
    const nonDomiciled = Supplier.create({
      ...base,
      documentType: 'ruc',
      documentNumber: '20100070970',
      data: { ...data, kind: 'non_domiciled' },
    });
    expect(!nonDomiciled.ok && nonDomiciled.error.code).toBe('purchasing.document_country_mismatch');
    const vercel = Supplier.create({
      ...base,
      documentType: 'foreign_tax_id',
      documentNumber: ' 82-1234567 ',
      data: { ...data, kind: 'non_domiciled', country: 'US', ubigeoCode: null },
    });
    expect(vercel.ok && vercel.value.snapshot().documentNumber).toBe('82-1234567');
    const badTax = Supplier.create({
      ...base,
      documentType: 'foreign_tax_id',
      documentNumber: '#',
      data: { ...data, country: 'US', ubigeoCode: null },
    });
    expect(!badTax.ok && badTax.error.code).toBe('purchasing.invalid_document');
    const dni = Supplier.create({
      ...base,
      documentType: 'dni',
      documentNumber: '12345678',
      data: { ...data, kind: 'individual' },
    });
    expect(dni.ok).toBe(true);
  });

  it('valida los datos editables', () => {
    const s = supplier();
    const cases: [Partial<SupplierData>, string][] = [
      [{ legalName: 'A' }, 'purchasing.invalid_legal_name'],
      [{ country: 'Peru' }, 'purchasing.invalid_country'],
      [{ email: 'no-es-correo' }, 'purchasing.invalid_email'],
      [{ ubigeoCode: '15' }, 'purchasing.invalid_ubigeo'],
      [{ paymentTermsDays: 400 }, 'purchasing.invalid_payment_terms'],
      [{ notes: 'x'.repeat(2_001) }, 'purchasing.invalid_text'],
    ];
    for (const [change, code] of cases) {
      const result = s.update({ ...data, ...change }, [], []);
      expect(!result.ok && result.error.code).toBe(code);
    }
    expect(s.version).toBe(0);
    expect(s.update({ ...data, tradeName: ' ', email: null }, [], []).ok).toBe(true);
    expect(s.snapshot()).toMatchObject({ tradeName: null, email: null, contacts: [], version: 1 });
  });

  it('valida los contactos', () => {
    const s = supplier();
    const two = s.update(
      data,
      [
        { name: 'A1', isPrimary: true },
        { name: 'B2', isPrimary: true },
      ],
      ['1', '2'],
    );
    expect(!two.ok && two.error.code).toBe('purchasing.invalid_contacts');
    const short = s.update(data, [{ name: 'A' }], ['1']);
    expect(!short.ok && short.error.code).toBe('purchasing.invalid_contacts');
    const email = s.update(data, [{ name: 'Ana', email: 'mal' }], ['1']);
    expect(!email.ok && email.error.code).toBe('purchasing.invalid_email');
    const many = s.update(
      data,
      Array.from({ length: 21 }, () => ({ name: 'Ana' })),
      Array.from({ length: 21 }, (_, i) => `${i}`),
    );
    expect(!many.ok && many.error.code).toBe('purchasing.too_many_contacts');
  });

  it('cambia de estado solo por las transiciones permitidas y solo se le compra activo', () => {
    const s = supplier();
    expect(!s.canBuyFrom().ok).toBe(true);
    const blocked = s.changeStatus('blocked');
    expect(!blocked.ok && blocked.error.code).toBe('purchasing.invalid_status_change');
    expect(s.changeStatus('active').ok).toBe(true);
    expect(s.canBuyFrom().ok).toBe(true);
    expect(s.changeStatus('active').ok).toBe(true);
    expect(s.version).toBe(1);
    s.changeStatus('blocked');
    const buy = s.canBuyFrom();
    expect(!buy.ok && buy.error.message).toContain('bloqueado');
    expect(s.changeStatus('inactive').ok).toBe(true);
    expect(s.changeStatus('active').ok).toBe(true);
  });

  it('registra cuentas bancarias pendientes y las resuelve con la aprobación', () => {
    const s = supplier();
    const added = s.addBankAccount(
      {
        kind: 'regular',
        bankName: 'BCP',
        currency: 'PEN',
        accountNumber: '193-1234567-0-12',
        cci: '00219300123456701210',
        holderName: 'Distribuidora Andina S.A.C.',
      },
      'acc-1',
      STAFF,
      NOW,
    );
    expect(added.ok && added.value.verificationStatus).toBe('pending');
    const duplicate = s.addBankAccount(
      {
        kind: 'regular',
        bankName: 'BCP',
        currency: 'PEN',
        accountNumber: '19312345670 12',
        cci: null,
        holderName: 'X Y',
      },
      'acc-2',
      STAFF,
      NOW,
    );
    expect(!duplicate.ok && duplicate.error.code).toBe('purchasing.invalid_bank_account');
    const sameNumber = s.addBankAccount(
      {
        kind: 'regular',
        bankName: 'BCP',
        currency: 'PEN',
        accountNumber: '1931234567012',
        cci: null,
        holderName: 'X Y',
      },
      'acc-2',
      STAFF,
      NOW,
    );
    expect(!sameNumber.ok && sameNumber.error.code).toBe('purchasing.bank_account_exists');
    const pending = s.deactivateBankAccount('acc-1');
    expect(!pending.ok && pending.error.code).toBe('purchasing.approval_pending');
    expect(s.resolveBankAccount('acc-1', 'verified', OTHER, NOW).ok).toBe(true);
    expect(s.bankAccount('acc-1')).toMatchObject({
      verificationStatus: 'verified',
      verificationMethod: 'approval',
      verifiedByUserId: OTHER.userId,
      verifiedAt: NOW,
    });
    const again = s.resolveBankAccount('acc-1', 'rejected', OTHER, NOW);
    expect(!again.ok && again.error.code).toBe('purchasing.bank_account_not_pending');
    expect(s.deactivateBankAccount('acc-1').ok).toBe(true);
    expect(s.deactivateBankAccount('acc-1').ok).toBe(true);
    expect(s.bankAccount('acc-1')?.isActive).toBe(false);
    const missing = s.deactivateBankAccount('nope');
    expect(!missing.ok && missing.error.code).toBe('purchasing.bank_account_not_found');
  });

  it('valida las cuentas bancarias', () => {
    const s = supplier();
    const base: BankAccountInput = {
      kind: 'regular',
      bankName: 'BBVA',
      currency: 'USD',
      accountNumber: '0011-0123-45',
      cci: null,
      holderName: 'Andina',
    };
    const cases: [Partial<BankAccountInput>, string][] = [
      [{ bankName: 'B' }, 'purchasing.invalid_bank_account'],
      [{ holderName: '' }, 'purchasing.invalid_bank_account'],
      [{ accountNumber: '12' }, 'purchasing.invalid_bank_account'],
      [{ cci: '123' }, 'purchasing.invalid_cci'],
      [{ kind: 'detraction' }, 'purchasing.invalid_detraction_account'],
    ];
    for (const [change, code] of cases) {
      const result = s.addBankAccount({ ...base, ...change }, 'a', STAFF, NOW);
      expect(!result.ok && result.error.code).toBe(code);
    }
    const detraction = s.addBankAccount(
      {
        ...base,
        kind: 'detraction',
        bankName: DETRACTION_BANK,
        currency: 'PEN',
        accountNumber: '00-123-456789',
      },
      'det',
      STAFF,
      NOW,
    );
    expect(detraction.ok).toBe(true);
    s.resolveBankAccount('det', 'rejected', OTHER, NOW);
    expect(s.bankAccount('det')).toMatchObject({ verificationStatus: 'rejected', verifiedByUserId: null });
    for (let i = 0; i < 9; i += 1) {
      s.addBankAccount({ ...base, accountNumber: `555-000-${i}0` }, `x${i}`, STAFF, NOW);
    }
    const tooMany = s.addBankAccount({ ...base, accountNumber: '777-000-10' }, 'y', STAFF, NOW);
    expect(!tooMany.ok && tooMany.error.code).toBe('purchasing.too_many_bank_accounts');
  });
});

describe('orden de compra', () => {
  it('calcula líneas y totales sin IGV y con IGV solo en lo gravado', () => {
    const s = order().snapshot();
    expect(s.status).toBe('draft');
    expect(s.notes).toBe('Entregar por la mañana');
    expect(
      s.lines.map((line) => [
        line.lineNumber,
        line.purchaseUomCode,
        line.unitPrice,
        line.discountPercent,
        line.lineTotalCents,
      ]),
    ).toEqual([
      [1, 'CJA', '120.500000', '10.00', 108_450],
      [2, null, '33.333333', null, 10_000],
    ]);
    expect(s.subtotalCents).toBe(118_450);
    expect(s.taxCents).toBe(19_521);
    expect(s.totalCents).toBe(137_971);
    expect(order().totalPenCents).toBe(137_971);
  });

  it('guarda el incoterm de una compra al exterior y rechaza uno desconocido', () => {
    expect(order().snapshot().incoterm).toBeNull();
    expect(order({ incoterm: 'FOB' }).snapshot().incoterm).toBe('FOB');
    const bad = PurchaseOrder.create({
      id: 'po',
      number: 'OC-1',
      header: { ...header, incoterm: 'XYZ' as never },
      lines,
      lineIds: ['a', 'b'],
      igvRateBasisPoints: 1800,
      createdByUserId: STAFF.userId,
      now: NOW,
    });
    expect(!bad.ok && bad.error.code).toBe('purchasing.invalid_incoterm');
  });

  it('en dólares exige el tipo de cambio y aprueba por el total en soles', () => {
    const missing = PurchaseOrder.create({
      id: 'po',
      number: 'OC-1',
      header: { ...header, currency: 'USD' },
      lines,
      lineIds: ['a', 'b'],
      igvRateBasisPoints: 1800,
      createdByUserId: STAFF.userId,
      now: NOW,
    });
    expect(!missing.ok && missing.error.code).toBe('purchasing.exchange_rate_required');
    const usd = order({ currency: 'USD', exchangeRate: '3.75' });
    expect(usd.snapshot().exchangeRate).toBe('3.750000');
    expect(usd.totalPenCents).toBe(Math.round(137_971 * 3.75));
    expect(order({ exchangeRate: '3.75' }).snapshot().exchangeRate).toBeNull();
  });

  it('valida las líneas', () => {
    const line = lines[0]!;
    const cases: [Partial<OrderLineInput>, string][] = [
      [{ description: 'x' }, 'purchasing.invalid_description'],
      [{ quantity: 0 }, 'purchasing.invalid_quantity'],
      [{ quantity: 1.5 }, 'purchasing.invalid_quantity'],
      [{ uomFactor: 0 }, 'purchasing.invalid_uom_factor'],
      [{ purchaseUomCode: 'CAJAS1' }, 'purchasing.invalid_uom'],
      [{ unitPrice: '1.1234567' }, 'purchasing.invalid_price'],
      [{ unitPrice: '123456789' }, 'purchasing.invalid_price'],
      [{ discountPercent: '100.01' }, 'purchasing.invalid_discount'],
      [{ quantity: 1_000_000, unitPrice: '99999999' }, 'purchasing.amount_too_large'],
    ];
    const po = order();
    for (const [change, code] of cases) {
      const result = po.update({
        header,
        lines: [{ ...line, ...change }],
        lineIds: ['l'],
        igvRateBasisPoints: 1800,
      });
      expect(!result.ok && result.error.code).toBe(code);
    }
    const duplicate = po.update({
      header,
      lines: [line, line],
      lineIds: ['a', 'b'],
      igvRateBasisPoints: 1800,
    });
    expect(!duplicate.ok && duplicate.error.code).toBe('purchasing.duplicate_line');
    const empty = po.update({ header, lines: [], lineIds: [], igvRateBasisPoints: 1800 });
    expect(!empty.ok && empty.error.code).toBe('purchasing.invalid_lines');
    const terms = po.update({
      header: { ...header, paymentTermsDays: -1 },
      lines,
      lineIds: ['a', 'b'],
      igvRateBasisPoints: 1800,
    });
    expect(!terms.ok && terms.error.code).toBe('purchasing.invalid_payment_terms');
    const text = po.update({
      header: { ...header, notes: 'x'.repeat(2_001) },
      lines,
      lineIds: ['a', 'b'],
      igvRateBasisPoints: 1800,
    });
    expect(!text.ok && text.error.code).toBe('purchasing.invalid_text');
    expect(po.version).toBe(0);
    expect(po.update({ header, lines: [line], lineIds: ['l'], igvRateBasisPoints: 1800 }).ok).toBe(true);
    expect(po.snapshot()).toMatchObject({ subtotalCents: 108_450, version: 1 });
  });

  it('pasa por aprobación, envío y anulación', () => {
    const po = order();
    expect(po.awaitApproval('req-1').ok).toBe(true);
    const edit = po.update({ header, lines, lineIds: ['a', 'b'], igvRateBasisPoints: 1800 });
    expect(!edit.ok && edit.error.code).toBe('purchasing.invalid_order_status');
    const cancelPending = po.cancel('Ya no se necesita', NOW);
    expect(!cancelPending.ok && cancelPending.error.code).toBe('purchasing.approval_pending');
    expect(po.returnToDraft('Precio alto').ok).toBe(true);
    expect(po.snapshot()).toMatchObject({
      status: 'draft',
      statusReason: 'Precio alto',
      approvalRequestId: 'req-1',
    });
    expect(po.returnToDraft(null).ok).toBe(false);
    expect(po.approve(NOW).ok).toBe(false);
    expect(po.send(NOW).ok).toBe(false);
    po.awaitApproval('req-2');
    expect(po.awaitApproval('req-3').ok).toBe(false);
    expect(po.approve(NOW).ok).toBe(true);
    expect(po.send(NOW).ok).toBe(true);
    expect(po.snapshot()).toMatchObject({ status: 'sent', sentAt: NOW, approvedAt: NOW, statusReason: null });
    const noReason = po.cancel(' ', NOW);
    expect(!noReason.ok && noReason.error.code).toBe('purchasing.reason_required');
    expect(po.cancel('Proveedor sin stock', NOW).ok).toBe(true);
    expect(po.snapshot()).toMatchObject({
      status: 'cancelled',
      cancelledAt: NOW,
      statusReason: 'Proveedor sin stock',
    });
    expect(po.cancel('Otra vez', NOW).ok).toBe(false);
    expect(po.closeShort('Faltante', NOW).ok).toBe(false);
  });
});

describe('recepción', () => {
  const receiptInput = (overrides: Partial<ReceiptInput> = {}): ReceiptInput => ({
    supplierGuideSeries: 't001',
    supplierGuideNumber: '123',
    receivedAt: null,
    notes: null,
    lines: [
      {
        orderLineId: 'pol-1',
        quantityReceived: 4,
        quantityRejected: 1,
        rejectionReason: 'Caja mojada',
        toStatus: 'available',
      },
      {
        orderLineId: 'pol-2',
        quantityReceived: 3,
        quantityRejected: 0,
        rejectionReason: null,
        toStatus: 'quarantine',
      },
    ],
    ...overrides,
  });
  const ids = { receipt: 'gr-1', number: 'REC-000001', lines: ['grl-1', 'grl-2', 'grl-3'] };

  it('suma lo aceptado a la orden y arma la entrada al stock en unidades base al costo en soles', () => {
    const po = approved();
    const planned = receiveGoods(po, receiptInput(), ids, STAFF, NOW);
    if (!planned.ok) throw new Error(planned.error.message);
    expect(planned.value.receipt).toMatchObject({
      number: 'REC-000001',
      supplierGuideSeries: 'T001',
      supplierGuideNumber: '123',
      receivedAt: NOW,
      inventoryDocumentId: null,
    });
    expect(planned.value.receipt.lines).toEqual([
      {
        id: 'grl-1',
        purchaseOrderLineId: 'pol-1',
        variantId: 'v-polo',
        quantityReceived: 4,
        quantityAccepted: 3,
        quantityRejected: 1,
        rejectionReason: 'Caja mojada',
        toStatus: 'available',
        unitCost: '108.450000',
      },
      {
        id: 'grl-2',
        purchaseOrderLineId: 'pol-2',
        variantId: 'v-libro',
        quantityReceived: 3,
        quantityAccepted: 3,
        quantityRejected: 0,
        rejectionReason: null,
        toStatus: 'quarantine',
        unitCost: '33.333333',
      },
    ]);
    expect(planned.value.stock).toEqual([
      { variantId: 'v-polo', quantity: 36, toStatus: 'available', unitCostCents: 904 },
      { variantId: 'v-libro', quantity: 3, toStatus: 'quarantine', unitCostCents: 3_333 },
    ]);
    expect(po.status).toBe('partially_received');
    expect(po.line('pol-1')?.quantityReceived).toBe(3);
    // El resto llega después; luego, todo recibido.
    const rest = receiveGoods(
      po,
      receiptInput({
        supplierGuideSeries: null,
        supplierGuideNumber: null,
        lines: [
          {
            orderLineId: 'pol-1',
            quantityReceived: 7,
            quantityRejected: 0,
            rejectionReason: null,
            toStatus: 'available',
          },
        ],
      }),
      ids,
      STAFF,
      NOW,
    );
    expect(rest.ok).toBe(true);
    expect(po.status).toBe('received');
    expect(po.closeShort('Ya llegó todo', NOW).ok).toBe(false);
  });

  it('valora en soles una compra en dólares', () => {
    const po = approved({ currency: 'USD', exchangeRate: '3.8' });
    const planned = receiveGoods(
      po,
      receiptInput({
        lines: [
          {
            orderLineId: 'pol-2',
            quantityReceived: 1,
            quantityRejected: 0,
            rejectionReason: null,
            toStatus: 'available',
          },
        ],
      }),
      ids,
      STAFF,
      NOW,
    );
    expect(planned.ok && planned.value.stock).toEqual([
      { variantId: 'v-libro', quantity: 1, toStatus: 'available', unitCostCents: 12_667 },
    ]);
    expect(planned.ok && planned.value.receipt.lines[0]?.unitCost).toBe('126.666665');
  });

  it('no acepta sobrantes, líneas ajenas ni datos inválidos y no cambia la orden', () => {
    const po = approved();
    const line = {
      orderLineId: 'pol-2',
      quantityReceived: 1,
      quantityRejected: 0,
      rejectionReason: null,
      toStatus: 'available' as const,
    };
    const cases: [Partial<ReceiptInput>, string][] = [
      [{ lines: [] }, 'purchasing.invalid_receipt_lines'],
      [{ receivedAt: new Date(NOW.getTime() + 60_000) }, 'purchasing.future_date'],
      [{ supplierGuideNumber: null }, 'purchasing.invalid_guide'],
      [{ supplierGuideSeries: 'T1' }, 'purchasing.invalid_guide'],
      [{ notes: 'x'.repeat(501) }, 'purchasing.invalid_text'],
      [{ lines: [{ ...line, orderLineId: 'otra' }] }, 'purchasing.unknown_order_line'],
      [{ lines: [line, line] }, 'purchasing.duplicate_line'],
      [{ lines: [{ ...line, quantityReceived: 0 }] }, 'purchasing.invalid_quantity'],
      [{ lines: [{ ...line, quantityRejected: 2 }] }, 'purchasing.invalid_quantity'],
      [{ lines: [{ ...line, quantityRejected: 1 }] }, 'purchasing.rejection_reason_required'],
      [{ lines: [{ ...line, quantityReceived: 4 }] }, 'purchasing.over_receipt'],
    ];
    for (const [change, code] of cases) {
      const result = receiveGoods(po, receiptInput(change), ids, STAFF, NOW);
      expect(!result.ok && result.error.code).toBe(code);
    }
    expect(po.status).toBe('approved');
    expect(po.version).toBe(2);
    const draft = order();
    const notReady = receiveGoods(draft, receiptInput({ lines: [line] }), ids, STAFF, NOW);
    expect(!notReady.ok && notReady.error.code).toBe('purchasing.invalid_order_status');
  });

  it('todo rechazado no mueve stock ni la orden, y se puede cerrar con faltante', () => {
    const po = approved();
    const rejected = receiveGoods(
      po,
      receiptInput({
        lines: [
          {
            orderLineId: 'pol-2',
            quantityReceived: 2,
            quantityRejected: 2,
            rejectionReason: 'Vencido',
            toStatus: 'available',
          },
        ],
      }),
      ids,
      STAFF,
      NOW,
    );
    expect(rejected.ok && rejected.value.stock).toEqual([]);
    expect(po.status).toBe('approved');
    receiveGoods(
      po,
      receiptInput({
        lines: [
          {
            orderLineId: 'pol-2',
            quantityReceived: 2,
            quantityRejected: 0,
            rejectionReason: null,
            toStatus: 'available',
          },
        ],
      }),
      ids,
      STAFF,
      NOW,
    );
    expect(po.cancel('Ya llegó algo', NOW).ok).toBe(false);
    const noReason = po.closeShort('', NOW);
    expect(!noReason.ok && noReason.error.code).toBe('purchasing.reason_required');
    expect(po.closeShort('El proveedor no tiene más', NOW).ok).toBe(true);
    expect(po.snapshot()).toMatchObject({ status: 'closed_short', closedAt: NOW });
  });
});
