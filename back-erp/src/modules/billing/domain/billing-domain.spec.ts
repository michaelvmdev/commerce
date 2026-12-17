import {
  allocateByWeight,
  type BillableOrder,
  type BillableOrderLine,
  buildLines,
  creditNoteSeriesPrefix,
  Invoice,
  MAX_SUBMISSION_ATTEMPTS,
  type SubmissionOutcome,
} from './invoice';

const RATE = 1_800;
const NOW = new Date('2026-12-16T15:00:00.000Z');

function line(overrides: Partial<BillableOrderLine> = {}): BillableOrderLine {
  return {
    salesOrderLineId: 'sol-1',
    externalLineId: null,
    variantId: 'var-1',
    sku: 'POLO-M',
    description: 'Polo talla M',
    quantity: 2,
    unitPriceCents: 2490,
    discountCents: 490,
    totalCents: 4490,
    taxCategory: 'gravado',
    taxCents: 685,
    isGift: false,
    referenceUnitPriceCents: null,
    ...overrides,
  };
}

function order(overrides: Partial<BillableOrder> = {}): BillableOrder {
  return {
    salesOrderId: 'so-1',
    channel: 'ecommerce',
    externalOrderId: 'order-1',
    currency: 'PEN',
    invoiceKind: 'boleta',
    customer: {
      documentType: 'dni',
      documentNumber: '45678912',
      name: 'Ana Torres',
      address: null,
      email: 'ana@example.com',
    },
    shipping: { methodName: 'Estándar', priceCents: 1000, discountCents: 0 },
    taxCents: 685 + 153,
    lines: [line()],
    ...overrides,
  };
}

function issue(overrides: Partial<BillableOrder> = {}): Invoice {
  const result = Invoice.issueForOrder({
    id: 'inv-1',
    numbering: { series: 'B001', number: 7 },
    order: order(overrides),
    igvRateBasisPoints: RATE,
    issueDate: '2026-12-16',
    now: NOW,
  });
  if (!result.ok) throw result.error;
  return result.value;
}

const accepted: SubmissionOutcome = {
  kind: 'accepted',
  ack: {
    provider: 'fake',
    externalId: 'ext-1',
    code: '0',
    message: 'Aceptado',
    hashCode: 'abc',
    qrText: 'qr',
    pdfUrl: 'https://pse.example/b001-7.pdf',
    xmlUrl: null,
    cdrUrl: null,
  },
};

describe('billing: líneas del comprobante', () => {
  it('separa base e IGV, lleva el descuento al valor y suma el envío como servicio', () => {
    const result = buildLines(order(), RATE);
    if (!result.ok) throw result.error;
    const [goods, shipping] = result.value.lines;
    expect(goods).toMatchObject({
      lineNumber: 1,
      uomCode: 'NIU',
      unitPriceMicros: 24_900_000,
      unitValueMicros: 21_101_695,
      taxableBaseCents: 3805,
      igvCents: 685,
      discountCents: 415,
      totalCents: 4490,
      igvAffectationCode: '10',
      isFree: false,
    });
    expect(shipping).toMatchObject({
      lineNumber: 2,
      uomCode: 'ZZ',
      salesOrderLineId: null,
      description: 'Servicio de envío: Estándar',
      taxableBaseCents: 847,
      igvCents: 153,
      totalCents: 1000,
      discountCents: 0,
    });
    expect(result.value.totals).toEqual({
      taxableBaseCents: 4652,
      exemptCents: 0,
      unaffectedCents: 0,
      freeCents: 0,
      igvCents: 838,
      totalDiscountCents: 415,
      totalCents: 5490,
    });
  });

  it('registra exonerados, inafectos y regalos a valor referencial; sin envío cobrado no hay línea de envío', () => {
    const result = buildLines(
      order({
        shipping: { methodName: 'Gratis', priceCents: 1000, discountCents: 1000 },
        taxCents: 685,
        lines: [
          line(),
          line({
            sku: 'LIBRO',
            quantity: 1,
            unitPriceCents: 1500,
            discountCents: 0,
            totalCents: 1500,
            taxCents: 0,
            taxCategory: 'exonerado',
          }),
          line({
            sku: 'MAPA',
            quantity: 1,
            unitPriceCents: 800,
            discountCents: 0,
            totalCents: 800,
            taxCents: 0,
            taxCategory: 'inafecto',
          }),
          line({
            sku: 'REGALO',
            quantity: 2,
            unitPriceCents: 0,
            discountCents: 0,
            totalCents: 0,
            taxCents: 0,
            isGift: true,
            referenceUnitPriceCents: 1180,
          }),
          line({
            sku: 'REGALO-EXO',
            quantity: 1,
            unitPriceCents: 500,
            discountCents: 500,
            totalCents: 0,
            taxCents: 0,
            taxCategory: 'exonerado',
            isGift: true,
          }),
        ],
      }),
      RATE,
    );
    if (!result.ok) throw result.error;
    const lines = result.value.lines;
    expect(lines).toHaveLength(5);
    expect(lines.map((l) => l.igvAffectationCode)).toEqual(['10', '20', '30', '15', '21']);
    expect(lines[1]).toMatchObject({ unitValueMicros: 15_000_000, taxableBaseCents: 1500, igvCents: 0 });
    expect(lines[3]).toMatchObject({
      isFree: true,
      totalCents: 0,
      unitPriceMicros: 0,
      referenceUnitValueMicros: 10_000_000,
    });
    expect(lines[4]).toMatchObject({ isFree: true, referenceUnitValueMicros: 5_000_000 });
    expect(result.value.totals).toEqual({
      taxableBaseCents: 3805,
      exemptCents: 1500,
      unaffectedCents: 800,
      freeCents: 2500,
      igvCents: 685,
      totalDiscountCents: 415,
      totalCents: 6790,
    });
  });

  it('rechaza pedidos sin líneas, líneas inválidas y un IGV que no cuadra', () => {
    expect(buildLines(order({ lines: [] }), RATE)).toMatchObject({
      ok: false,
      error: { code: 'billing.empty' },
    });
    for (const bad of [{ quantity: 0 }, { quantity: 1.5 }, { taxCents: -1 }, { taxCents: 5000 }]) {
      expect(buildLines(order({ lines: [line(bad)] }), RATE)).toMatchObject({
        ok: false,
        error: { code: 'billing.invalid_line' },
      });
    }
    for (const taxCents of [600, 685 + 1001]) {
      expect(buildLines(order({ taxCents }), RATE)).toMatchObject({
        ok: false,
        error: { code: 'billing.invalid_line' },
      });
    }
  });
});

describe('billing: comprobante', () => {
  it('nace en cola con su número y los datos del pedido', () => {
    const invoice = issue();
    const s = invoice.snapshot();
    expect(s).toMatchObject({
      docType: 'boleta',
      series: 'B001',
      number: 7,
      status: 'queued',
      issueDate: '2026-12-16',
      origin: { salesOrderId: 'so-1', channel: 'ecommerce', externalOrderId: 'order-1' },
      nextAttemptAt: NOW,
      reference: null,
    });
    expect(invoice.fullNumber).toBe('B001-00000007');
    expect(invoice.sunatDocCode).toBe('03');
    expect(invoice.isPending).toBe(true);
    expect(invoice.pullStatusEvents()).toEqual([
      { status: 'queued', code: null, message: null, occurredAt: NOW },
    ]);
    expect(invoice.pullStatusEvents()).toEqual([]);
  });

  it('exige RUC y dirección para la factura, y nombre y documento siempre', () => {
    const factura = (customer: Partial<BillableOrder['customer']>) =>
      Invoice.issueForOrder({
        id: 'inv-2',
        numbering: { series: 'F001', number: 1 },
        order: order({ invoiceKind: 'factura', customer: { ...order().customer, ...customer } }),
        igvRateBasisPoints: RATE,
        issueDate: '2026-12-16',
        now: NOW,
      });
    expect(factura({})).toMatchObject({ ok: false, error: { code: 'billing.invalid_customer' } });
    expect(factura({ documentType: 'ruc', documentNumber: '20100070970', address: '  ' })).toMatchObject({
      ok: false,
    });
    expect(factura({ name: ' ' })).toMatchObject({ ok: false, error: { code: 'billing.invalid_customer' } });
    const ok = factura({ documentType: 'ruc', documentNumber: ' 20100070970 ', address: ' Av. Lima 123 ' });
    expect(ok).toMatchObject({
      ok: true,
      value: { docType: 'factura', sunatDocCode: '01' },
    });
    if (ok.ok)
      expect(ok.value.snapshot().customer).toMatchObject({
        documentNumber: '20100070970',
        address: 'Av. Lima 123',
      });
    const lines = Invoice.issueForOrder({
      id: 'inv-3',
      numbering: { series: 'B001', number: 2 },
      order: order({ lines: [] }),
      igvRateBasisPoints: RATE,
      issueDate: '2026-12-16',
      now: NOW,
    });
    expect(lines).toMatchObject({ ok: false, error: { code: 'billing.empty' } });
  });

  it('emite la nota de crédito por el total con referencia al original', () => {
    const original = issue();
    const note = original.creditNote({
      id: 'nc-1',
      numbering: { series: 'BC01', number: 1 },
      reasonCode: '01',
      reason: '  ',
      issueDate: '2026-12-17',
      now: NOW,
    });
    if (!note.ok) throw note.error;
    const s = note.value.snapshot();
    expect(s).toMatchObject({
      docType: 'nota_credito',
      series: 'BC01',
      status: 'queued',
      noteReasonCode: '01',
      noteReason: 'Anulación de la operación',
      reference: {
        invoiceId: 'inv-1',
        docType: 'boleta',
        series: 'B001',
        number: 7,
        issueDate: '2026-12-16',
      },
      totals: original.snapshot().totals,
    });
    expect(s.lines).toEqual(original.snapshot().lines);
    expect(note.value.sunatDocCode).toBe('07');
    expect(note.value.pullStatusEvents()).toHaveLength(1);
    expect(note.value.canBeSubmitted('queued')).toBe(false);
    expect(note.value.canBeSubmitted('observed')).toBe(true);
    expect(note.value.creditNote({ ...noteInput, id: 'nc-2' })).toMatchObject({
      ok: false,
      error: { code: 'billing.not_creditable' },
    });
    expect(creditNoteSeriesPrefix('B001')).toBe('B');
  });

  it('no emite notas sobre un comprobante rechazado o anulado', () => {
    const rejected = issue();
    rejected.recordOutcome(
      { kind: 'rejected', provider: 'fake', externalId: null, code: '2800', message: 'Mal' },
      NOW,
    );
    expect(rejected.creditNote(noteInput)).toMatchObject({
      ok: false,
      error: { code: 'billing.not_creditable' },
    });
    const voided = issue();
    voided.recordOutcome(accepted, NOW);
    voided.markVoided(NOW, 'BC01-00000001');
    expect(voided.status).toBe('voided');
    expect(voided.creditNote(noteInput)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('anulado') },
    });
  });
});

const noteInput = {
  id: 'nc-x',
  numbering: { series: 'BC01', number: 9 },
  reasonCode: '01' as const,
  reason: 'Cancelado',
  issueDate: '2026-12-17',
  now: NOW,
};

describe('billing: nota de crédito parcial por devolución', () => {
  const partial = (invoice: Invoice, overrides: Partial<Parameters<Invoice['partialCreditNote']>[0]> = {}) =>
    invoice.partialCreditNote({
      id: 'nc-p',
      numbering: { series: 'BC01', number: 3 },
      reason: 'Devolución de productos del pedido WEB-1001',
      externalReference: 'refund-1',
      items: [{ salesOrderLineId: 'sol-1', quantity: 1, totalCents: 2245, taxCents: 342 }],
      shipping: null,
      igvRateBasisPoints: RATE,
      issueDate: '2026-12-20',
      now: NOW,
      ...overrides,
    });

  it('acredita lo devuelto con los montos reembolsados (motivo 07) y referencia al original', () => {
    const note = partial(issue());
    if (!note.ok) throw note.error;
    const s = note.value.snapshot();
    expect(s).toMatchObject({
      docType: 'nota_credito',
      series: 'BC01',
      number: 3,
      noteReasonCode: '07',
      externalReference: 'refund-1',
      reference: { invoiceId: 'inv-1', series: 'B001', number: 7 },
      status: 'queued',
    });
    expect(s.lines).toEqual([
      expect.objectContaining({
        lineNumber: 1,
        salesOrderLineId: 'sol-1',
        sku: 'POLO-M',
        uomCode: 'NIU',
        quantity: 1,
        unitPriceMicros: 24_900_000,
        taxableBaseCents: 1903,
        igvCents: 342,
        totalCents: 2245,
        discountCents: 207,
        igvAffectationCode: '10',
      }),
    ]);
    expect(s.totals).toMatchObject({ taxableBaseCents: 1903, igvCents: 342, totalCents: 2245 });
  });

  it('suma el envío devuelto como servicio', () => {
    const note = partial(issue(), { shipping: { totalCents: 1000, taxCents: 153 } });
    if (!note.ok) throw note.error;
    expect(note.value.snapshot().lines[1]).toMatchObject({
      sku: null,
      uomCode: 'ZZ',
      totalCents: 1000,
      igvCents: 153,
      taxableBaseCents: 847,
    });
    expect(note.value.snapshot().totals.totalCents).toBe(3245);
  });

  it('respeta la afectación de líneas exoneradas e inafectas y omite lo que no se cobró', () => {
    const invoice = issue({
      shipping: { methodName: 'Recojo', priceCents: 0, discountCents: 0 },
      taxCents: 0,
      lines: [
        line({ salesOrderLineId: 'exo', taxCategory: 'exonerado', taxCents: 0 }),
        line({ salesOrderLineId: 'ina', taxCategory: 'inafecto', taxCents: 0 }),
      ],
    });
    const note = partial(invoice, {
      items: [
        { salesOrderLineId: 'exo', quantity: 1, totalCents: 2245, taxCents: 0 },
        { salesOrderLineId: 'ina', quantity: 1, totalCents: 0, taxCents: 0 },
      ],
    });
    if (!note.ok) throw note.error;
    expect(note.value.snapshot().lines.map((l) => [l.salesOrderLineId, l.igvAffectationCode])).toEqual([
      ['exo', '20'],
    ]);
    expect(note.value.snapshot().totals).toMatchObject({ exemptCents: 2245, igvCents: 0 });
  });

  it.each([
    [{ items: [{ salesOrderLineId: 'otra', quantity: 1, totalCents: 100, taxCents: 15 }] }],
    [{ items: [{ salesOrderLineId: 'sol-1', quantity: 3, totalCents: 100, taxCents: 15 }] }],
    [{ items: [{ salesOrderLineId: 'sol-1', quantity: 1, totalCents: 4491, taxCents: 15 }] }],
    [{ items: [{ salesOrderLineId: 'sol-1', quantity: 1, totalCents: 100, taxCents: 686 }] }],
    [{ items: [{ salesOrderLineId: 'sol-1', quantity: 1, totalCents: 10, taxCents: 15 }] }],
    [{ items: [], shipping: { totalCents: 1001, taxCents: 153 } }],
    [{ items: [], shipping: { totalCents: 0, taxCents: 0 } }],
    [{ items: [] }],
  ])('rechaza lo que supera lo facturado o no tiene monto (%#)', (overrides) => {
    expect(partial(issue(), overrides)).toMatchObject({
      ok: false,
      error: { code: 'billing.invalid_credit_line' },
    });
  });

  it('sin envío facturado no se puede devolver envío; sobre un rechazado, no se emite', () => {
    const noShipping = issue({
      shipping: { methodName: 'Recojo', priceCents: 0, discountCents: 0 },
      taxCents: 685,
    });
    expect(partial(noShipping, { shipping: { totalCents: 100, taxCents: 15 } })).toMatchObject({
      ok: false,
      error: { code: 'billing.invalid_credit_line' },
    });
    const rejected = issue();
    rejected.recordOutcome(
      { kind: 'rejected', provider: 'fake', externalId: null, code: '2', message: 'x' },
      NOW,
    );
    expect(partial(rejected)).toMatchObject({ ok: false, error: { code: 'billing.not_creditable' } });
  });
});

describe('billing: nota de crédito por un monto (sin devolución)', () => {
  const amount = (invoice: Invoice, amountCents: number, priorNotes: Invoice[] = []) =>
    invoice.amountCreditNote({
      id: 'nc-m',
      numbering: { series: 'BC01', number: 4 },
      reason: 'Reembolso del pedido WEB-1001',
      externalReference: 'refund-m',
      amountCents,
      priorNotes,
      igvRateBasisPoints: RATE,
      issueDate: '2026-12-20',
      now: NOW,
    });
  const returned = (invoice: Invoice) => {
    const note = invoice.partialCreditNote({
      id: 'nc-p',
      numbering: { series: 'BC01', number: 3 },
      reason: 'Devolución',
      externalReference: 'refund-p',
      items: [{ salesOrderLineId: 'sol-1', quantity: 1, totalCents: 2245, taxCents: 342 }],
      shipping: null,
      igvRateBasisPoints: RATE,
      issueDate: '2026-12-20',
      now: NOW,
    });
    if (!note.ok) throw note.error;
    return note.value;
  };

  it('reparte el monto por resto mayor entre las líneas cobradas, con el IGV proporcional (motivo 04)', () => {
    const note = amount(issue(), 1_000);
    if (!note.ok) throw note.error;
    const s = note.value.snapshot();
    expect(s).toMatchObject({
      noteReasonCode: '04',
      noteReason: 'Reembolso del pedido WEB-1001',
      externalReference: 'refund-m',
      reference: { invoiceId: 'inv-1', series: 'B001', number: 7 },
    });
    // 1 000 × 4 490 / 5 490 = 817,85 → 818; el envío, 182. IGV: 818 × 685 / 4 490 = 124,8 → 125.
    expect(s.lines.map((l) => [l.salesOrderLineId, l.uomCode, l.quantity, l.totalCents, l.igvCents])).toEqual(
      [
        ['sol-1', 'NIU', 1, 818, 125],
        [null, 'ZZ', 1, 182, 28],
      ],
    );
    expect(s.totals).toMatchObject({ totalCents: 1_000, igvCents: 153, taxableBaseCents: 847 });
  });

  it('descuenta las notas anteriores (no las rechazadas) y acredita exacto lo que queda', () => {
    const invoice = issue();
    const prior = returned(invoice);
    expect(invoice.creditable([prior]).map((c) => [c.totalCents, c.taxCents])).toEqual([
      [2_245, 343],
      [1_000, 153],
    ]);
    const rest = amount(invoice, 3_245, [prior]);
    if (!rest.ok) throw rest.error;
    expect(rest.value.snapshot().totals).toMatchObject({ totalCents: 3_245, igvCents: 496 });
    expect(amount(invoice, 3_246, [prior])).toMatchObject({
      ok: false,
      error: { code: 'billing.credit_exceeds_invoice', details: { remainingCents: 3_245 } },
    });
    // Una nota rechazada o de otro comprobante no cuenta.
    const rejected = returned(invoice);
    rejected.recordOutcome(
      { kind: 'rejected', provider: 'fake', externalId: null, code: '2', message: 'x' },
      NOW,
    );
    const other = returned(issue());
    (other as unknown as { props: { reference: { invoiceId: string } } }).props.reference.invoiceId = 'otro';
    expect(invoice.creditable([rejected, other]).map((c) => c.totalCents)).toEqual([4_490, 1_000]);
  });

  it('mantiene la afectación de cada línea y no reparte sobre los regalos', () => {
    const invoice = issue({
      shipping: { methodName: 'Recojo', priceCents: 0, discountCents: 0 },
      taxCents: 685,
      lines: [
        line(),
        line({
          salesOrderLineId: 'exo',
          quantity: 1,
          totalCents: 1_000,
          discountCents: 0,
          unitPriceCents: 1_000,
          taxCents: 0,
          taxCategory: 'exonerado',
        }),
        line({
          salesOrderLineId: 'gift',
          quantity: 1,
          unitPriceCents: 0,
          discountCents: 0,
          totalCents: 0,
          taxCents: 0,
          isGift: true,
          referenceUnitPriceCents: 1_990,
        }),
      ],
    });
    const note = amount(invoice, 549);
    if (!note.ok) throw note.error;
    expect(
      note.value.snapshot().lines.map((l) => [l.salesOrderLineId, l.igvAffectationCode, l.totalCents]),
    ).toEqual([
      ['sol-1', '10', 449],
      ['exo', '20', 100],
    ]);
    expect(note.value.snapshot().totals).toMatchObject({ exemptCents: 100, igvCents: 69 });
  });

  it('rechaza montos no positivos y comprobantes rechazados', () => {
    expect(amount(issue(), 0)).toMatchObject({ ok: false, error: { code: 'billing.invalid_credit_amount' } });
    expect(amount(issue(), 1.5)).toMatchObject({
      ok: false,
      error: { code: 'billing.invalid_credit_amount' },
    });
    const rejected = issue();
    rejected.recordOutcome(
      { kind: 'rejected', provider: 'fake', externalId: null, code: '2', message: 'x' },
      NOW,
    );
    expect(amount(rejected, 100)).toMatchObject({ ok: false, error: { code: 'billing.not_creditable' } });
  });

  it('allocateByWeight no pierde ni inventa céntimos, también con montos grandes', () => {
    expect(allocateByWeight(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(allocateByWeight(0, [5, 5])).toEqual([0, 0]);
    expect(allocateByWeight(5, [0, 0])).toEqual([0, 0]);
    const big = allocateByWeight(9_000_000_000_001, [9_000_000_000_000, 4_000_000_000_000]);
    expect(big.reduce((a, b) => a + b, 0)).toBe(9_000_000_000_001);
  });
});

describe('billing: respuesta del PSE', () => {
  it('aceptado: guarda la respuesta, los enlaces y deja de reintentar', () => {
    const invoice = issue();
    invoice.pullStatusEvents();
    invoice.recordOutcome(accepted, NOW);
    expect(invoice.snapshot()).toMatchObject({
      status: 'accepted',
      pse: {
        provider: 'fake',
        externalId: 'ext-1',
        responseCode: '0',
        hashCode: 'abc',
        pdfUrl: expect.any(String),
      },
      sentAt: NOW,
      acceptedAt: NOW,
      nextAttemptAt: null,
    });
    expect(invoice.isValid).toBe(true);
    expect(invoice.pullStatusEvents()).toEqual([
      { status: 'accepted', code: '0', message: 'Aceptado', occurredAt: NOW },
    ]);
    invoice.recordOutcome({ kind: 'failed', message: 'tarde' }, NOW);
    expect(invoice.snapshot().lastError).toBeNull();
    expect(invoice.canBeSubmitted(null)).toBe(false);
  });

  it('observado también es válido', () => {
    const invoice = issue();
    invoice.recordOutcome({ ...accepted, kind: 'observed' }, NOW);
    expect(invoice.status).toBe('observed');
    expect(invoice.isValid).toBe(true);
  });

  it('enviado: consulta otra vez con una espera que crece hasta 1 h', () => {
    const invoice = issue();
    invoice.pullStatusEvents();
    invoice.recordOutcome({ kind: 'pending', provider: 'fake', externalId: 'ext-9' }, NOW);
    expect(invoice.snapshot()).toMatchObject({
      status: 'sent',
      sentAt: NOW,
      pse: { externalId: 'ext-9' },
      nextAttemptAt: new Date(NOW.getTime() + 30_000),
    });
    expect(invoice.pullStatusEvents()).toHaveLength(1);
    const later = new Date(NOW.getTime() + 600_000);
    invoice.recordOutcome({ kind: 'pending', provider: 'fake', externalId: 'ext-9' }, later);
    expect(invoice.snapshot().nextAttemptAt).toEqual(new Date(later.getTime() + 600_000));
    const muchLater = new Date(NOW.getTime() + 86_400_000);
    invoice.recordOutcome({ kind: 'pending', provider: 'fake', externalId: 'ext-9' }, muchLater);
    expect(invoice.snapshot().nextAttemptAt).toEqual(new Date(muchLater.getTime() + 3_600_000));
    expect(invoice.pullStatusEvents()).toEqual([]);
  });

  it('rechazado: queda con el código de SUNAT y sin reintentos', () => {
    const invoice = issue();
    invoice.recordOutcome(
      { kind: 'rejected', provider: 'fake', externalId: 'ext-2', code: '2017', message: 'RUC' },
      NOW,
    );
    expect(invoice.snapshot()).toMatchObject({
      status: 'rejected',
      pse: { externalId: 'ext-2', responseCode: '2017', responseMessage: 'RUC' },
      lastError: 'RUC',
      nextAttemptAt: null,
    });
    expect(invoice.isPending).toBe(false);
    expect(invoice.retryNow(NOW)).toMatchObject({ ok: false, error: { code: 'billing.not_pending' } });
  });

  it('falla: reintenta con espera exponencial y para a los 10 intentos; a mano vuelve a empezar', () => {
    const invoice = issue();
    invoice.recordOutcome({ kind: 'failed', message: 'PSE caído' }, NOW);
    expect(invoice.snapshot()).toMatchObject({
      status: 'queued',
      retryCount: 1,
      lastError: 'PSE caído',
      nextAttemptAt: new Date(NOW.getTime() + 30_000),
    });
    invoice.recordOutcome({ kind: 'failed', message: 'PSE caído' }, NOW);
    expect(invoice.snapshot().nextAttemptAt).toEqual(new Date(NOW.getTime() + 60_000));
    for (let i = 2; i < MAX_SUBMISSION_ATTEMPTS - 1; i++)
      invoice.recordOutcome({ kind: 'failed', message: 'x' }, NOW);
    expect(invoice.snapshot().nextAttemptAt).toEqual(new Date(NOW.getTime() + 3_600_000));
    invoice.recordOutcome({ kind: 'failed', message: 'x' }, NOW);
    expect(invoice.snapshot()).toMatchObject({ retryCount: MAX_SUBMISSION_ATTEMPTS, nextAttemptAt: null });
    expect(invoice.retryNow(NOW)).toEqual({ ok: true, value: undefined });
    expect(invoice.snapshot()).toMatchObject({ retryCount: 0, nextAttemptAt: NOW });
    expect(invoice.canBeSubmitted(null)).toBe(true);
  });

  it('solo anula lo que es válido', () => {
    const invoice = issue();
    invoice.markVoided(NOW, 'BC01-00000001');
    expect(invoice.status).toBe('queued');
    invoice.recordOutcome(accepted, NOW);
    invoice.pullStatusEvents();
    invoice.markVoided(NOW, 'BC01-00000001');
    expect(invoice.pullStatusEvents()).toEqual([
      {
        status: 'voided',
        code: null,
        message: 'Anulado con la nota de crédito BC01-00000001',
        occurredAt: NOW,
      },
    ]);
    expect(Invoice.fromSnapshot(invoice.snapshot()).status).toBe('voided');
  });
});
