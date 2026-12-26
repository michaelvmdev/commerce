import { addBusinessDays } from '@commerce/peru';

import { type UblInvoiceSpec, ublInvoiceXml } from '../../../../test/support/ubl-invoices';
import {
  DEFAULT_TOLERANCE,
  expectedLineCents,
  type LineMatch,
  matchInvoice,
  type OrderLineForMatch,
  toleranceFrom,
} from './matching';
import { buildForeignInvoice, FOREIGN_SERIES } from './foreign-invoice';
import { lastDayOfMonth, type RegisterInput, SupplierInvoice } from './supplier-invoice';
import { readUblInvoice, type UblInvoice } from './ubl-invoice';
import { child, childrenNamed, decodeXml, parseXml, textAt } from './xml';

const SUPPLIER_RUC = '20601234565';
const OUR_RUC = '20100070970';

function spec(overrides: Partial<UblInvoiceSpec> = {}): UblInvoiceSpec {
  return {
    id: 'F001-00000123',
    issueDate: '2026-12-10',
    supplierRuc: SUPPLIER_RUC,
    customerRuc: OUR_RUC,
    lines: [
      {
        description: 'Polo algodón talla M',
        quantity: '10',
        unitValue: '25.00',
        lineExtensionCents: 25_000,
        igvCents: 4_500,
        sellersItemCode: 'polo-m',
      },
      {
        description: 'Libro exonerado',
        quantity: '2',
        unitValue: '40.00',
        lineExtensionCents: 8_000,
        igvCents: 0,
        affectation: '20',
        gtin: '7750000000017',
      },
    ],
    ...overrides,
  };
}

function read(overrides: Partial<UblInvoiceSpec> = {}): UblInvoice {
  const result = readUblInvoice(ublInvoiceXml(spec(overrides)));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function errorCode(xml: string): string {
  const result = readUblInvoice(xml);
  if (result.ok) throw new Error('se esperaba un error');
  return result.error.code;
}

describe('parseXml', () => {
  it('lee elementos, atributos, texto, CDATA y entidades, e ignora comentarios e instrucciones', () => {
    const result = parseXml(
      '\uFEFF<?xml version="1.0"?><!-- c --><a:Root x:id=\'1\' b="&lt;&amp;&#65;&#x42;&quot;&apos;&gt;">' +
        '<a:Child>uno &amp; dos</a:Child><Empty/><Child><![CDATA[<raw>]]></Child></a:Root>\n',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const root = result.value;
    expect(root.name).toBe('Root');
    expect(root.attributes).toEqual({ id: '1', b: '<&AB"\'>' });
    expect(textAt(root, 'Child')).toBe('uno & dos');
    expect(childrenNamed(root, 'Child').map((c) => c.text)).toEqual(['uno & dos', '<raw>']);
    expect(child(root, 'Empty')?.children).toEqual([]);
    expect(textAt(root, 'Missing', 'Deeper')).toBe('');
    expect(childrenNamed(undefined, 'x')).toEqual([]);
  });

  it.each([
    ['<!DOCTYPE x [<!ENTITY a "b">]><x/>', 'DOCTYPE'],
    ['<a>&ext;</a>', 'Entidad'],
    ['<a>&amp</a>', 'Entidad'],
    ['<a>&#x110000;</a>', 'Entidad'],
    ['<a b="&foo;"/>', 'atributo'],
    ['texto<a/>', 'fuera'],
    ['<a></b>', 'cierre'],
    ['</a>', 'cierre'],
    ['<a/><b/>', 'más de un'],
    ['<a><b></a>', 'cierre'],
    ['<a>', 'Falta cerrar'],
    ['<a><!-- x </a>', 'Comentario'],
    ['<?xml version="1.0"', 'Instrucción'],
    ['<a><![CDATA[x</a>', 'CDATA'],
    ['<![CDATA[x]]>', 'CDATA'],
    ['<a =1/>', 'Etiqueta inválida'],
    ['', 'raíz'],
    [`${'<a>'.repeat(65)}${'</a>'.repeat(65)}`, 'profundo'],
  ])('rechaza %s', (xml, message) => {
    const result = parseXml(xml);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('payables.invalid_xml');
      expect(result.error.message).toContain(message);
    }
  });
});

describe('readUblInvoice', () => {
  it('lee una factura al contado con líneas gravadas y exoneradas', () => {
    const invoice = read();
    expect(invoice).toMatchObject({
      docCode: '01',
      series: 'F001',
      number: '123',
      issueDate: '2026-12-10',
      dueDate: null,
      currency: 'PEN',
      supplierRuc: SUPPLIER_RUC,
      supplierName: 'Proveedor S.A.C.',
      customerDocumentType: '6',
      customerDocumentNumber: OUR_RUC,
      taxableCents: 25_000,
      igvCents: 4_500,
      exoneratedCents: 8_000,
      unaffectedCents: 0,
      lineExtensionCents: 33_000,
      taxInclusiveCents: 37_500,
      payableCents: 37_500,
      paymentForm: 'contado',
      netPendingCents: null,
      installments: [],
      detraction: null,
    });
    expect(invoice.lines[0]).toEqual({
      lineNumber: 1,
      description: 'Polo algodón talla M',
      quantityTenThousandths: 100_000,
      unitCode: 'NIU',
      unitValueMicros: 25_000_000n,
      lineExtensionCents: 25_000,
      igvCents: 4_500,
      affectationCode: '10',
      sellersItemCode: 'polo-m',
      gtin: null,
    });
    expect(invoice.lines[1]).toMatchObject({
      affectationCode: '20',
      gtin: '7750000000017',
      sellersItemCode: null,
    });
  });

  it('lee el crédito con cuotas y la detracción', () => {
    const invoice = read({
      dueDate: '2027-01-30',
      lines: [
        {
          description: 'Servicio',
          quantity: '1',
          unitValue: '1000',
          lineExtensionCents: 100_000,
          igvCents: 18_000,
        },
      ],
      credit: {
        installments: [
          { amountCents: 50_000, dueDate: '2027-01-09' },
          { amountCents: 53_840, dueDate: '2027-01-30' },
        ],
      },
      detraction: { code: '037', percent: '12.00', amountCents: 14_160 },
    });
    expect(invoice.paymentForm).toBe('credito');
    expect(invoice.netPendingCents).toBe(103_840);
    expect(invoice.installments).toEqual([
      { number: 1, amountCents: 50_000, dueDate: '2027-01-09' },
      { number: 2, amountCents: 53_840, dueDate: '2027-01-30' },
    ]);
    expect(invoice.detraction).toEqual({
      code: '037',
      percent: '12.00',
      amountCents: 14_160,
      account: '00-000-123456',
    });
    expect(invoice.dueDate).toBe('2027-01-30');
  });

  it('pone una descripción por defecto a la línea sin texto', () => {
    const invoice = read({
      lines: [
        { description: '   ', quantity: '1', unitValue: '10', lineExtensionCents: 1_000, igvCents: 180 },
      ],
    });
    expect(invoice.lines[0]?.description).toBe('Línea 1');
  });

  const xml = ublInvoiceXml(spec());

  it.each([
    [
      'otro documento',
      xml.replace(/<Invoice /, '<CreditNote ').replace('</Invoice>', '</CreditNote>'),
      'payables.unsupported_document',
    ],
    ['una boleta', xml.replace('listID="0101">01<', 'listID="0101">03<'), 'payables.unsupported_document'],
    [
      'UBL 2.0',
      xml.replace('<cbc:UBLVersionID>2.1', '<cbc:UBLVersionID>2.0'),
      'payables.invalid_invoice_xml',
    ],
    ['un número inválido', xml.replace('F001-00000123', 'F1-123'), 'payables.invalid_invoice_xml'],
    [
      'una fecha inválida',
      xml.replace('<cbc:IssueDate>2026-12-10', '<cbc:IssueDate>2026-13-40'),
      'payables.invalid_invoice_xml',
    ],
    [
      'otra moneda',
      xml.replace('<cbc:DocumentCurrencyCode>PEN', '<cbc:DocumentCurrencyCode>EUR'),
      'payables.invalid_invoice_xml',
    ],
    [
      'un emisor sin RUC',
      xml.replace(`schemeID="6">${SUPPLIER_RUC}`, `schemeID="1">${SUPPLIER_RUC}`),
      'payables.invalid_invoice_xml',
    ],
    ['XML roto', xml.slice(0, 200), 'payables.invalid_xml'],
  ])('rechaza %s', (_case, document, code) => {
    expect(errorCode(document)).toBe(code);
  });

  it.each<[string, Partial<UblInvoiceSpec>, string]>([
    ['vencimiento anterior a la emisión', { dueDate: '2026-12-01' }, 'vencimiento'],
    ['totales que no cuadran', { payableOverrideCents: 40_000 }, 'importe total'],
    [
      'cuotas que no suman el pendiente',
      { credit: { installments: [{ amountCents: 10_000, dueDate: '2027-01-09' }] } },
      'cuotas',
    ],
    ['crédito sin cuotas', { credit: { installments: [] } }, 'cuotas'],
    [
      'cuota vencida antes de la emisión',
      { credit: { installments: [{ amountCents: 37_500, dueDate: '2026-12-01' }] } },
      'Cuota001',
    ],
    [
      'detracción mayor al total',
      { detraction: { code: '037', percent: '12.00', amountCents: 99_999_00 } },
      'detracción',
    ],
    [
      'detracción incompleta',
      { detraction: { code: '37', percent: '12.00', amountCents: 100 } },
      'detracción',
    ],
  ])('rechaza %s', (_case, overrides, message) => {
    const result = readUblInvoice(ublInvoiceXml(spec(overrides)));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain(message);
  });

  it.each([
    [
      'sin líneas',
      (x: string) => x.replace(/<cac:InvoiceLine>[\s\S]*<\/cac:InvoiceLine>/, ''),
      'no tiene líneas',
    ],
    ['líneas repetidas', (x: string) => x.replace('<cbc:ID>2</cbc:ID>', '<cbc:ID>1</cbc:ID>'), 'repetidos'],
    [
      'línea sin número',
      (x: string) => x.replace('<cbc:ID>2</cbc:ID>', '<cbc:ID>x</cbc:ID>'),
      'Número inválido',
    ],
    ['cantidad cero', (x: string) => x.replace('unitCode="NIU">2<', 'unitCode="NIU">0<'), 'Cantidad'],
    ['valor unitario inválido', (x: string) => x.replace('>40.00<', '>abc<'), 'Valor unitario'],
    [
      'valor de línea inválido',
      (x: string) =>
        x.replace(
          '<cbc:LineExtensionAmount currencyID="PEN">80.00',
          '<cbc:LineExtensionAmount currencyID="PEN">8x',
        ),
      'Valor de venta',
    ],
    [
      'líneas que no suman',
      (x: string) =>
        x.replace(
          '<cbc:LineExtensionAmount currencyID="PEN">330.00',
          '<cbc:LineExtensionAmount currencyID="PEN">300.00',
        ),
      'suma de las líneas',
    ],
    [
      'impuestos que no suman',
      (x: string) =>
        x.replace(
          '<cbc:TaxInclusiveAmount currencyID="PEN">375.00',
          '<cbc:TaxInclusiveAmount currencyID="PEN">395.00',
        ),
      'precio de venta',
    ],
    [
      'monto total inválido',
      (x: string) =>
        x.replace('<cbc:PayableAmount currencyID="PEN">375.00', '<cbc:PayableAmount currencyID="PEN">x'),
      'importe total',
    ],
    [
      'monto de impuestos inválido',
      (x: string) =>
        x.replace(
          '<cbc:TaxAmount currencyID="PEN">45.00</cbc:TaxAmount>\n    <cac:TaxSubtotal>',
          '<cbc:TaxAmount currencyID="PEN">y</cbc:TaxAmount>\n    <cac:TaxSubtotal>',
        ),
      'Monto',
    ],
    [
      'tributo inválido',
      (x: string) =>
        x.replace(
          /(<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="PEN">45.00<\/cbc:TaxAmount>\s*<cac:TaxSubtotal><cbc:TaxableAmount currencyID="PEN">)250.00/,
          '$1z',
        ),
      'tributo',
    ],
    [
      'tributo de línea inválido',
      (x: string) =>
        x.replace('<cbc:TaxableAmount currencyID="PEN">80.00', '<cbc:TaxableAmount currencyID="PEN">w'),
      'tributo',
    ],
    [
      'descuento inválido',
      (x: string) =>
        x.replace(
          '<cac:LegalMonetaryTotal>',
          '<cac:LegalMonetaryTotal><cbc:AllowanceTotalAmount currencyID="PEN">q</cbc:AllowanceTotalAmount>',
        ),
      'descuentos',
    ],
    [
      'contado con cuotas',
      (x: string) =>
        x.replace(
          '<cac:TaxTotal>\n',
          '<cac:PaymentTerms><cbc:ID>FormaPago</cbc:ID><cbc:PaymentMeansID>Cuota001</cbc:PaymentMeansID><cbc:Amount>10.00</cbc:Amount><cbc:PaymentDueDate>2027-01-01</cbc:PaymentDueDate></cac:PaymentTerms><cac:TaxTotal>\n',
        ),
      'contado',
    ],
  ])('rechaza %s', (_case, mutate, message) => {
    const result = readUblInvoice(mutate(xml));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain(message);
  });

  it('rechaza un pendiente inválido o mayor al total', () => {
    const credit = ublInvoiceXml(
      spec({ credit: { installments: [{ amountCents: 37_500, dueDate: '2027-01-09' }] } }),
    );
    expect(
      readUblInvoice(
        credit.replace(
          /(PaymentMeansID>Credito<\/cbc:PaymentMeansID>\s*<cbc:Amount currencyID="PEN">)375.00/,
          '$1x',
        ),
      ).ok,
    ).toBe(false);
    const bigger = credit
      .replace(
        /(PaymentMeansID>Credito<\/cbc:PaymentMeansID>\s*<cbc:Amount currencyID="PEN">)375.00/,
        '$1400.00',
      )
      .replace(/(Cuota001<\/cbc:PaymentMeansID>\s*<cbc:Amount currencyID="PEN">)375.00/, '$1400.00');
    const result = readUblInvoice(bigger);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('supera');
  });

  it('acepta descuentos, cargos y anticipos globales que cuadran', () => {
    const adjusted = xml
      .replace(
        '<cac:LegalMonetaryTotal>',
        '<cac:LegalMonetaryTotal><cbc:AllowanceTotalAmount currencyID="PEN">10.00</cbc:AllowanceTotalAmount><cbc:ChargeTotalAmount currencyID="PEN">5.00</cbc:ChargeTotalAmount><cbc:PrepaidAmount currencyID="PEN">20.00</cbc:PrepaidAmount>',
      )
      .replace('<cbc:PayableAmount currencyID="PEN">375.00', '<cbc:PayableAmount currencyID="PEN">350.00');
    const result = readUblInvoice(adjusted);
    expect(result.ok && result.value.payableCents).toBe(35_000);
  });
});

describe('match de 3 vías', () => {
  const orderLine = (overrides: Partial<OrderLineForMatch> = {}): OrderLineForMatch => ({
    id: 'pol-1',
    variantId: 'var-1',
    sku: 'POLO-M',
    barcode: null,
    quantity: 10,
    quantityReceived: 10,
    quantityInvoiced: 0,
    unitPrice: '25.000000',
    discountPercent: null,
    ...overrides,
  });
  const lines = read().lines;

  it('lee la tolerancia de la política o usa la de la decisión §17.4', () => {
    expect(toleranceFrom({ percent: 2, amountCents: 50 })).toEqual({
      percentHundredths: 200,
      amountCents: 50,
    });
    expect(toleranceFrom({ percent: '0.5', amountCents: 0 })).toEqual({
      percentHundredths: 50,
      amountCents: 0,
    });
    expect(toleranceFrom(null)).toBe(DEFAULT_TOLERANCE);
    expect(toleranceFrom({ percent: 'x', amountCents: 1 })).toBe(DEFAULT_TOLERANCE);
    expect(toleranceFrom({ percent: 1, amountCents: -1 })).toBe(DEFAULT_TOLERANCE);
  });

  it('calcula el valor esperado con el precio neto de descuento', () => {
    expect(expectedLineCents(orderLine(), 100_000)).toBe(25_000);
    expect(expectedLineCents(orderLine({ discountPercent: '10.00' }), 100_000)).toBe(22_500);
    expect(expectedLineCents(orderLine({ unitPrice: '0.333333' }), 30_000)).toBe(100);
  });

  it('relaciona por código, calcula diferencias y respeta la tolerancia', () => {
    const book = orderLine({
      id: 'pol-2',
      variantId: 'var-2',
      sku: 'LIBRO',
      barcode: '7750000000017',
      unitPrice: '39.700000',
    });
    const result = matchInvoice({
      lines,
      orderLines: [orderLine(), book],
      sameCurrency: true,
      explicit: new Map(),
      tolerance: DEFAULT_TOLERANCE,
    });
    expect(result.get(1)).toEqual({
      result: 'match',
      purchaseOrderLineId: 'pol-1',
      variantId: 'var-1',
      priceDifferenceCents: null,
      quantityDifference: null,
    });
    // 2 × 39.70 = 79.40; factura 80.00 → 0.60 dentro de S/ 1
    expect(result.get(2)).toMatchObject({
      result: 'match',
      purchaseOrderLineId: 'pol-2',
      priceDifferenceCents: 60,
    });
  });

  it('marca diferencias de precio, cantidad, moneda, línea faltante y sin OC', () => {
    const cheap = orderLine({ unitPrice: '20.000000' });
    expect(
      matchInvoice({
        lines: lines.slice(0, 1),
        orderLines: [cheap],
        sameCurrency: true,
        explicit: new Map([[1, 'pol-1']]),
        tolerance: DEFAULT_TOLERANCE,
      }).get(1),
    ).toMatchObject({
      result: 'price_diff',
      priceDifferenceCents: 5_000,
    });
    const short = orderLine({ quantityReceived: 8, quantityInvoiced: 1 });
    expect(
      matchInvoice({
        lines: lines.slice(0, 1),
        orderLines: [short],
        sameCurrency: true,
        explicit: new Map(),
        tolerance: DEFAULT_TOLERANCE,
      }).get(1),
    ).toMatchObject({
      result: 'qty_diff',
      quantityDifference: 30_000,
    });
    expect(
      matchInvoice({
        lines: lines.slice(0, 1),
        orderLines: [orderLine()],
        sameCurrency: false,
        explicit: new Map(),
        tolerance: DEFAULT_TOLERANCE,
      }).get(1)?.result,
    ).toBe('currency_diff');
    expect(
      matchInvoice({
        lines: lines.slice(1),
        orderLines: [orderLine()],
        sameCurrency: true,
        explicit: new Map(),
        tolerance: DEFAULT_TOLERANCE,
      }).get(2)?.result,
    ).toBe('no_po_line');
    expect(
      matchInvoice({
        lines,
        orderLines: null,
        sameCurrency: true,
        explicit: new Map(),
        tolerance: DEFAULT_TOLERANCE,
      }).get(1)?.result,
    ).toBe('no_po');
  });

  it('usa la línea indicada, descarta una indicada ajena y no reutiliza una línea de la OC', () => {
    const polo = orderLine({ sku: 'OTRO' });
    const explicitUnknown = matchInvoice({
      lines,
      orderLines: [polo],
      sameCurrency: true,
      explicit: new Map([[1, 'ajena']]),
      tolerance: DEFAULT_TOLERANCE,
    });
    expect(explicitUnknown.get(1)?.result).toBe('no_po_line');
    // Sin código: la línea 1 cuadra por precio con la única libre; la 2 ya no la puede tomar.
    const byPrice = matchInvoice({
      lines,
      orderLines: [polo],
      sameCurrency: true,
      explicit: new Map(),
      tolerance: DEFAULT_TOLERANCE,
    });
    expect(byPrice.get(1)?.purchaseOrderLineId).toBe('pol-1');
    expect(byPrice.get(2)?.result).toBe('no_po_line');
    // Dos líneas de la factura sobre la misma línea de la OC acumulan lo facturado.
    const twice = matchInvoice({
      lines: [lines[0]!, { ...lines[0]!, lineNumber: 2 }],
      orderLines: [orderLine({ quantityReceived: 15 })],
      sameCurrency: true,
      explicit: new Map([
        [1, 'pol-1'],
        [2, 'pol-1'],
      ]),
      tolerance: DEFAULT_TOLERANCE,
    });
    expect(twice.get(1)?.result).toBe('match');
    expect(twice.get(2)).toMatchObject({ result: 'qty_diff', quantityDifference: 50_000 });
  });
});

describe('SupplierInvoice', () => {
  let counter = 0;
  const newId = () => `id-${++counter}`;
  const now = new Date('2026-12-14T15:00:00Z');
  const match = (result: LineMatch['result']): LineMatch => ({
    result,
    purchaseOrderLineId: 'pol-1',
    variantId: 'var-1',
    priceDifferenceCents: null,
    quantityDifference: null,
  });

  function register(overrides: Partial<RegisterInput> = {}) {
    return SupplierInvoice.register({
      ubl: read(),
      supplierId: 'sup-1',
      purchaseOrderId: 'po-1',
      matches: new Map([
        [1, match('match')],
        [2, match('match')],
      ]),
      exchangeRate: null,
      detractionRule: null,
      detractionDueDate: null,
      conformityDeadline: null,
      notes: null,
      createdBy: 'user-1',
      now,
      newId,
      ...overrides,
    });
  }

  function registered(overrides: Partial<RegisterInput> = {}): SupplierInvoice {
    const result = register(overrides);
    if (!result.ok) throw new Error(result.error.message);
    result.value.linkApproval('req-1');
    return result.value;
  }

  const serviceUbl = (overrides: Partial<UblInvoiceSpec> = {}) =>
    read({
      lines: [
        {
          description: 'Servicio',
          quantity: '1',
          unitValue: '1000',
          lineExtensionCents: 100_000,
          igvCents: 18_000,
        },
      ],
      detraction: { code: '037', percent: '12.00', amountCents: 14_160 },
      ...overrides,
    });
  const detractionRule = { id: 'dt-037', code: '037', ratePercent: '12.0000', minimumAmountCents: 70_000 };

  it('registra una factura al contado que cuadra: lista para pagar', () => {
    const invoice = registered();
    const props = invoice.toProps();
    expect(props).toMatchObject({
      status: 'validated',
      matchStatus: 'matched',
      approval: null,
      number: '123',
      taxPeriod: '2026-12',
      nonTaxableCents: 8_000,
      totalCents: 37_500,
      isNegotiable: false,
      conformityStatus: null,
      exchangeRate: null,
    });
    expect(props.payable).toMatchObject({ netToPayCents: 37_500, status: 'open', holdReason: null });
    expect(props.payable.installments).toEqual([
      {
        id: expect.any(String),
        number: 1,
        dueDate: '2026-12-10',
        amountCents: 37_500,
        paidCents: 0,
        status: 'open',
      },
    ]);
    expect(invoice.number).toBe('F001-123');
    expect(invoice.needsApproval).toBe(false);
    expect(SupplierInvoice.restore(props).toProps()).toBe(props);
  });

  it('retiene una factura con excepciones o sin OC hasta aprobarla', () => {
    const exception = registered({
      matches: new Map([
        [1, match('price_diff')],
        [2, match('match')],
      ]),
    });
    expect(exception.toProps()).toMatchObject({
      status: 'on_hold',
      matchStatus: 'exception',
      approval: 'pending',
    });
    expect(exception.toProps().payable.holdReason).toContain('Excepción');
    expect(exception.needsApproval).toBe(true);
    expect(exception.approvalClosed('req-1', 'approved', null)).toBe(true);
    expect(exception.toProps()).toMatchObject({
      status: 'validated',
      matchStatus: 'approved_exception',
      approval: 'approved',
      version: 1,
    });
    expect(exception.toProps().payable.installments[0]?.status).toBe('open');
    expect(exception.approvalClosed('req-1', 'approved', null)).toBe(false);

    const expense = registered({ purchaseOrderId: null, matches: null });
    expect(expense.toProps()).toMatchObject({
      status: 'on_hold',
      matchStatus: 'not_required',
      approval: 'pending',
    });
    expect(expense.approvalReason).toBe('Gasto sin orden de compra');
    expect(expense.approvalClosed('req-1', 'approved', 'ok')).toBe(true);
    expect(expense.toProps().matchStatus).toBe('not_required');
  });

  it('un rechazo deja la factura retenida con el motivo y se puede volver a pedir', () => {
    const invoice = registered({ purchaseOrderId: null, matches: null });
    expect(invoice.requestApprovalAgain()).toMatchObject({ ok: false });
    expect(invoice.approvalClosed('req-1', 'rejected', 'No corresponde')).toBe(true);
    expect(invoice.toProps()).toMatchObject({
      status: 'on_hold',
      approval: 'rejected',
      statusReason: 'Rechazada: No corresponde',
    });
    expect(invoice.toProps().payable.holdReason).toBe('Rechazada: No corresponde');
    expect(invoice.requestApprovalAgain().ok).toBe(true);
    expect(invoice.toProps()).toMatchObject({
      approval: 'pending',
      approvalRequestId: null,
      statusReason: null,
      version: 2,
    });
    invoice.linkApproval('req-2');
    expect(invoice.approvalClosed('req-1', 'approved', null)).toBe(false);
    expect(invoice.approvalClosed('req-2', 'cancelled', null)).toBe(true);
    expect(invoice.toProps().statusReason).toBe('Solicitud retirada');
    expect(invoice.approvalClosed('req-2', 'rejected', '')).toBe(false);
  });

  it('registra el crédito como factura negociable y su disconformidad dentro del plazo', () => {
    const ubl = read({
      credit: {
        installments: [
          { amountCents: 17_500, dueDate: '2027-01-09' },
          { amountCents: 20_000, dueDate: '2027-02-09' },
        ],
      },
    });
    const invoice = registered({ ubl, conformityDeadline: '2026-12-24' });
    expect(invoice.toProps()).toMatchObject({
      isNegotiable: true,
      conformityStatus: 'pending',
      conformityDeadline: '2026-12-24',
    });
    expect(invoice.toProps().payable.installments.map((i) => [i.number, i.amountCents, i.dueDate])).toEqual([
      [1, 17_500, '2027-01-09'],
      [2, 20_000, '2027-02-09'],
    ]);
    expect(invoice.registerDisconformity('corto', now)).toMatchObject({ ok: false });
    expect(
      invoice.registerDisconformity('Llegaron 2 polos manchados', new Date('2026-12-25T15:00:00Z')),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.conformity_deadline_passed' },
    });
    expect(invoice.registerDisconformity('Llegaron 2 polos manchados', now).ok).toBe(true);
    expect(invoice.toProps()).toMatchObject({
      status: 'on_hold',
      conformityStatus: 'disconformity',
      disconformityAt: now,
    });
    expect(invoice.toProps().payable.holdReason).toBe('Disconformidad registrada');
    expect(invoice.registerDisconformity('Llegaron 2 polos manchados', now)).toMatchObject({
      ok: false,
      error: { code: 'payables.disconformity_exists' },
    });
    expect(registered().registerDisconformity('Llegaron 2 polos manchados', now)).toMatchObject({
      ok: false,
      error: { code: 'payables.not_negotiable' },
    });
  });

  it('resta la detracción y valida su monto, código y moneda', () => {
    const invoice = registered({
      ubl: serviceUbl(),
      detractionRule,
      detractionDueDate: '2027-01-08',
      purchaseOrderId: null,
      matches: null,
    });
    expect(invoice.toProps().detraction).toEqual({
      id: expect.any(String),
      typeId: 'dt-037',
      code: '037',
      ratePercent: '12.0000',
      baseAmountCents: 118_000,
      amountCents: 14_160,
      dueDate: '2027-01-08',
      status: 'pending',
      depositedAt: null,
      certificateNumber: null,
      depositAccount: '00-000-123456',
    });
    expect(invoice.toProps().payable.netToPayCents).toBe(103_840);

    expect(register({ ubl: serviceUbl() })).toMatchObject({
      ok: false,
      error: { code: 'payables.detraction_type_unknown' },
    });
    expect(
      register({ ubl: serviceUbl({ currency: 'USD' }), detractionRule, detractionDueDate: '2027-01-08' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.detraction_usd_unsupported' },
    });
    expect(
      register({
        ubl: serviceUbl({ detraction: { code: '037', percent: '10.00', amountCents: 11_800 } }),
        detractionRule,
        detractionDueDate: '2027-01-08',
      }),
    ).toMatchObject({ ok: false, error: { code: 'payables.detraction_amount_mismatch' } });
  });

  it('exige que las cuotas del crédito sumen el total menos la detracción', () => {
    const ubl = serviceUbl({ credit: { installments: [{ amountCents: 103_840, dueDate: '2027-01-30' }] } });
    const tampered = { ...ubl, netPendingCents: 118_000 };
    expect(register({ ubl: tampered, detractionRule, detractionDueDate: '2027-01-08' })).toMatchObject({
      ok: false,
      error: { code: 'payables.net_pending_mismatch' },
    });
    expect(register({ ubl, detractionRule, detractionDueDate: '2027-01-08' }).ok).toBe(true);
  });

  it('guarda el tipo de cambio solo en dólares', () => {
    expect(registered({ exchangeRate: '3.750000' }).toProps().exchangeRate).toBeNull();
    expect(registered({ ubl: read({ currency: 'USD' }), exchangeRate: '3.750000' }).toProps()).toMatchObject({
      currency: 'USD',
      exchangeRate: '3.750000',
    });
  });

  it('anula una factura sin pagos y la deja fuera de toda operación', () => {
    const pending = registered({ purchaseOrderId: null, matches: null });
    expect(pending.cancel('Error de registro', now)).toMatchObject({
      ok: false,
      error: { code: 'payables.approval_pending' },
    });

    const invoice = registered();
    expect(invoice.cancel('x', now)).toMatchObject({
      ok: false,
      error: { code: 'payables.reason_required' },
    });
    expect(invoice.cancel('Factura duplicada', now).ok).toBe(true);
    expect(invoice.toProps()).toMatchObject({
      status: 'cancelled',
      statusReason: 'Factura duplicada',
      cancelledAt: now,
    });
    expect(invoice.toProps().payable).toMatchObject({ status: 'cancelled', holdReason: null });
    expect(invoice.toProps().payable.installments[0]?.status).toBe('cancelled');
    for (const result of [
      invoice.cancel('otra vez', now),
      invoice.requestApprovalAgain(),
      invoice.registerDisconformity('Llegaron 2 polos manchados', now),
      invoice.depositDetraction(
        { depositedAt: '2026-12-14', certificateNumber: '1', depositAccount: null },
        now,
      ),
    ]) {
      expect(result).toMatchObject({ ok: false });
    }
    expect(invoice.approvalClosed('req-1', 'approved', null)).toBe(false);
  });

  it('registra el depósito de la detracción', () => {
    expect(
      registered().depositDetraction(
        { depositedAt: '2026-12-14', certificateNumber: '1', depositAccount: null },
        now,
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'payables.detraction_not_found' },
    });
    const invoice = registered({ ubl: serviceUbl(), detractionRule, detractionDueDate: '2027-01-08' });
    const deposit = (depositedAt: string, certificateNumber = '12345678') =>
      invoice.depositDetraction({ depositedAt, certificateNumber, depositAccount: null }, now);
    expect(deposit('2026-12-15')).toMatchObject({
      ok: false,
      error: { code: 'payables.invalid_deposit_date' },
    });
    expect(deposit('2026-12-01')).toMatchObject({
      ok: false,
      error: { code: 'payables.invalid_deposit_date' },
    });
    expect(deposit('14/12/2026')).toMatchObject({
      ok: false,
      error: { code: 'payables.invalid_deposit_date' },
    });
    expect(deposit('2026-12-14', 'ABC')).toMatchObject({
      ok: false,
      error: { code: 'payables.invalid_certificate' },
    });
    expect(deposit('2026-12-14').ok).toBe(true);
    expect(invoice.toProps().detraction).toMatchObject({
      status: 'deposited',
      depositedAt: '2026-12-14',
      certificateNumber: '12345678',
    });
    expect(deposit('2026-12-14')).toMatchObject({
      ok: false,
      error: { code: 'payables.detraction_deposited' },
    });
    expect(invoice.cancel('Factura duplicada', now)).toMatchObject({
      ok: false,
      error: { code: 'payables.invoice_has_payments' },
    });
    const other = registered({ ubl: serviceUbl(), detractionRule, detractionDueDate: '2027-01-08' });
    expect(
      other.depositDetraction(
        { depositedAt: '2026-12-14', certificateNumber: '9', depositAccount: '00-111' },
        now,
      ).ok,
    ).toBe(true);
    expect(other.toProps().detraction?.depositAccount).toBe('00-111');
  });

  it('calcula el plazo de depósito de la detracción: quinto día hábil del mes siguiente', () => {
    const holidays = new Set(['2027-01-01']);
    expect(addBusinessDays(lastDayOfMonth('2026-12-14'), 5, holidays)).toBe('2027-01-08');
    expect(addBusinessDays(lastDayOfMonth('2026-02-03'), 5, holidays)).toBe('2026-03-06');
    expect(lastDayOfMonth('2028-02-10')).toBe('2028-02-29');
  });

  it('vuelve a pedir una aprobación que quedó sin solicitud', () => {
    const result = register({ purchaseOrderId: null, matches: null });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.requestApprovalAgain().ok).toBe(true);
  });
});

describe('decodeXml', () => {
  const bytes = (text: string, latin = false) =>
    latin ? Uint8Array.from([...text].map((c) => c.charCodeAt(0))) : new TextEncoder().encode(text);

  it('decodifica UTF-8 por defecto e ISO-8859-1 si se declara', () => {
    expect(decodeXml(bytes('<a>Señal</a>'))).toEqual({ ok: true, value: '<a>Señal</a>' });
    const latin = '<?xml version="1.0" encoding="ISO-8859-1"?><a>Año</a>';
    expect(decodeXml(bytes(latin, true))).toEqual({ ok: true, value: latin });
  });

  it('rechaza otra codificación o bytes que no son UTF-8', () => {
    expect(decodeXml(bytes('<?xml version="1.0" encoding="UTF-16"?><a/>'))).toMatchObject({ ok: false });
    expect(decodeXml(Uint8Array.from([0x3c, 0x61, 0x3e, 0xff, 0x3c]))).toMatchObject({
      ok: false,
      error: { code: 'payables.invalid_xml' },
    });
  });
});

describe('factura del exterior', () => {
  const today = '2026-12-26' as Parameters<typeof buildForeignInvoice>[1];
  const input = {
    number: ' inv-42 ',
    issueDate: '2026-12-10',
    dueDate: null as string | null,
    currency: 'USD',
    lines: [
      { description: 'Juguete A', quantity: '3', unitValue: '1.333333' },
      { description: 'Juguete B', quantity: '0.5', unitValue: '10' },
    ],
  };
  const code = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? 'ok' : result.error!.code);

  it('arma un comprobante 91 sin IGV, al contado o al crédito con una cuota', () => {
    const cash = buildForeignInvoice(input, today, OUR_RUC);
    expect(cash.ok && cash.value).toMatchObject({
      docCode: '91',
      series: FOREIGN_SERIES,
      number: 'INV-42',
      igvCents: 0,
      unaffectedCents: 400 + 500,
      payableCents: 900,
      paymentForm: 'contado',
      netPendingCents: null,
      installments: [],
      customerDocumentNumber: OUR_RUC,
    });
    expect(
      cash.ok && cash.value.lines.map((line) => [line.lineExtensionCents, line.affectationCode]),
    ).toEqual([
      [400, '40'],
      [500, '40'],
    ]);
    const credit = buildForeignInvoice({ ...input, dueDate: '2027-01-09' }, today, OUR_RUC);
    expect(credit.ok && credit.value).toMatchObject({
      paymentForm: 'credito',
      netPendingCents: 900,
      installments: [{ number: 1, amountCents: 900, dueDate: '2027-01-09' }],
    });
  });

  it('valida número, fechas, moneda y líneas', () => {
    const line = input.lines[0]!;
    for (const bad of [
      { ...input, number: '¿?' },
      { ...input, issueDate: '2026-12-27' },
      { ...input, issueDate: '2026-02-30' },
      { ...input, dueDate: '2026-12-01' },
      { ...input, currency: 'EUR' },
      { ...input, lines: [] },
      { ...input, lines: [{ ...line, description: ' ' }] },
      { ...input, lines: [{ ...line, quantity: '0' }] },
      { ...input, lines: [{ ...line, unitValue: '1.1234567' }] },
      { ...input, lines: [{ ...line, quantity: '0.0001', unitValue: '0.000001' }] },
    ]) {
      expect(code(buildForeignInvoice(bad, today, OUR_RUC))).toBe('payables.invalid_foreign_invoice');
    }
  });
});
