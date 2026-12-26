import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { parseDecimal, roundDiv } from '../../purchasing/domain/amounts';
import { child, childrenNamed, parseXml, textAt, type XmlElement } from './xml';

/**
 * Factura electrónica de un proveedor leída de su XML UBL 2.1 (formato SUNAT). Solo facturas
 * (tipo 01) por ahora: boletas, notas de crédito/débito y recibos por honorarios llegan después.
 */
export interface UblInvoiceLine {
  readonly lineNumber: number;
  readonly description: string;
  /** Cantidad en diezmilésimas (4 decimales). */
  readonly quantityTenThousandths: number;
  readonly unitCode: string;
  /** Valor unitario sin IGV en millonésimas (6 decimales). */
  readonly unitValueMicros: bigint;
  /** Valor de venta de la línea (sin IGV, con descuentos de línea). */
  readonly lineExtensionCents: number;
  readonly igvCents: number;
  /** Afectación del IGV (catálogo 07: 10 gravado, 20 exonerado, 30 inafecto…). */
  readonly affectationCode: string | null;
  /** Código del proveedor y GTIN, para relacionar la línea con un SKU. */
  readonly sellersItemCode: string | null;
  readonly gtin: string | null;
}

export interface UblInstallment {
  readonly number: number;
  readonly amountCents: number;
  readonly dueDate: IsoDate;
}

export interface UblDetraction {
  /** Código del bien o servicio (catálogo 54). */
  readonly code: string;
  readonly percent: string;
  readonly amountCents: number;
  readonly account: string | null;
}

export interface UblInvoice {
  /** 01 factura electrónica (desde su XML); 91 comprobante del exterior (registrado a mano). */
  readonly docCode: '01' | '91';
  readonly series: string;
  readonly number: string;
  readonly issueDate: IsoDate;
  readonly dueDate: IsoDate | null;
  readonly currency: 'PEN' | 'USD';
  readonly supplierRuc: string;
  readonly supplierName: string;
  readonly customerDocumentType: string;
  readonly customerDocumentNumber: string;
  readonly lines: readonly UblInvoiceLine[];
  readonly taxableCents: number;
  readonly igvCents: number;
  readonly exoneratedCents: number;
  readonly unaffectedCents: number;
  readonly iscCents: number;
  readonly icbperCents: number;
  readonly otherTaxesCents: number;
  readonly lineExtensionCents: number;
  readonly taxInclusiveCents: number;
  readonly payableCents: number;
  readonly paymentForm: 'contado' | 'credito';
  /** Monto neto pendiente de pago (al crédito: total − detracción − retención). */
  readonly netPendingCents: number | null;
  readonly installments: readonly UblInstallment[];
  readonly detraction: UblDetraction | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SERIES_NUMBER = /^([A-Z0-9]{4})-(\d{1,8})$/;
/** SUNAT tolera ±1 sol entre los montos declarados y los recalculados. */
export const UBL_TOLERANCE_CENTS = 100;

const invalid = (message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation('payables.invalid_invoice_xml', message, details));

/** Monto UBL ("1180.00") en céntimos; null si no es un monto válido de hasta 2 decimales. */
function cents(text: string): number | null {
  const value = parseDecimal(text, 2, 13);
  return value === null ? null : Number(value);
}

/** Lee un monto obligatorio u opcional (vacío = 0). */
function amount(element: XmlElement | undefined, path: string[], required: boolean, what: string) {
  const text = textAt(element, ...path);
  if (text === '' && !required) return ok(0);
  const value = cents(text);
  return value === null ? invalid(`Monto inválido en ${what}: «${text}»`) : ok(value);
}

function date(text: string): IsoDate | null {
  return ISO_DATE.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) ? (text as IsoDate) : null;
}

/** Suma de impuestos por código de tributo (catálogo 05). */
function taxesByScheme(
  taxTotal: XmlElement | undefined,
): Result<Map<string, { base: number; tax: number }>, DomainError> {
  const totals = new Map<string, { base: number; tax: number }>();
  for (const subtotal of childrenNamed(taxTotal, 'TaxSubtotal')) {
    const scheme = textAt(subtotal, 'TaxCategory', 'TaxScheme', 'ID');
    const base = cents(textAt(subtotal, 'TaxableAmount') || '0');
    const tax = cents(textAt(subtotal, 'TaxAmount'));
    if (base === null || tax === null) return invalid(`Monto inválido en el tributo ${scheme}`);
    const current = totals.get(scheme) ?? { base: 0, tax: 0 };
    totals.set(scheme, { base: current.base + base, tax: current.tax + tax });
  }
  return ok(totals);
}

function readLine(line: XmlElement, index: number): Result<UblInvoiceLine, DomainError> {
  const where = `la línea ${index + 1}`;
  const lineNumber = Number(textAt(line, 'ID'));
  const quantity = parseDecimal(textAt(line, 'InvoicedQuantity'), 4, 12);
  const unitValue = parseDecimal(textAt(line, 'Price', 'PriceAmount'), 10, 12);
  const extension = cents(textAt(line, 'LineExtensionAmount'));
  const igv = taxesByScheme(child(line, 'TaxTotal'));
  if (!igv.ok) return igv;
  if (!Number.isInteger(lineNumber) || lineNumber < 1) return invalid(`Número inválido en ${where}`);
  if (quantity === null || quantity === 0n) return invalid(`Cantidad inválida en ${where}`);
  if (unitValue === null) return invalid(`Valor unitario inválido en ${where}`);
  if (extension === null) return invalid(`Valor de venta inválido en ${where}`);
  const description = textAt(line, 'Item', 'Description').replace(/\s+/g, ' ').slice(0, 500);
  const affectation = child(
    child(line, 'TaxTotal'),
    'TaxSubtotal',
    'TaxCategory',
    'TaxExemptionReasonCode',
  )?.text;
  return ok({
    lineNumber,
    description: description === '' ? `Línea ${lineNumber}` : description,
    quantityTenThousandths: Number(quantity),
    unitCode: child(line, 'InvoicedQuantity')?.attributes.unitCode ?? 'NIU',
    unitValueMicros: roundDiv(unitValue, 10_000n),
    lineExtensionCents: extension,
    igvCents: igv.value.get('1000')?.tax ?? 0,
    affectationCode: affectation ?? null,
    sellersItemCode: textAt(line, 'Item', 'SellersItemIdentification', 'ID') || null,
    gtin: textAt(line, 'Item', 'StandardItemIdentification', 'ID') || null,
  });
}

function readPaymentTerms(root: XmlElement, issueDate: IsoDate) {
  let paymentForm: 'contado' | 'credito' = 'contado';
  let netPendingCents: number | null = null;
  const installments: UblInstallment[] = [];
  let detraction: UblDetraction | null = null;
  for (const terms of childrenNamed(root, 'PaymentTerms')) {
    const id = textAt(terms, 'ID');
    const means = textAt(terms, 'PaymentMeansID');
    if (id === 'Detraccion') {
      const detractionAmount = cents(textAt(terms, 'Amount'));
      const percent = textAt(terms, 'PaymentPercent');
      if (!/^\d{3}$/.test(means) || detractionAmount === null || parseDecimal(percent, 4, 3) === null) {
        return invalid('La detracción del XML está incompleta (código, porcentaje y monto)');
      }
      const account = childrenNamed(root, 'PaymentMeans')
        .filter((candidate) => textAt(candidate, 'ID') === 'Detraccion')
        .map((candidate) => textAt(candidate, 'PayeeFinancialAccount', 'ID'))[0];
      detraction = { code: means, percent, amountCents: detractionAmount, account: account || null };
    } else if (id === 'FormaPago' && means === 'Credito') {
      paymentForm = 'credito';
      netPendingCents = cents(textAt(terms, 'Amount'));
      if (netPendingCents === null) return invalid('Monto pendiente de pago inválido');
    } else if (id === 'FormaPago' && /^Cuota\d{3}$/.test(means)) {
      const installmentAmount = cents(textAt(terms, 'Amount'));
      const due = date(textAt(terms, 'PaymentDueDate'));
      if (installmentAmount === null || installmentAmount <= 0 || due === null || due < issueDate) {
        return invalid(`La ${means} tiene monto o vencimiento inválido`);
      }
      installments.push({ number: Number(means.slice(5)), amountCents: installmentAmount, dueDate: due });
    }
  }
  return ok({ paymentForm, netPendingCents, installments, detraction });
}

/** Lee y valida la factura (estructura, emisor, montos y cuotas). */
export function readUblInvoice(xml: string): Result<UblInvoice, DomainError> {
  const parsed = parseXml(xml);
  if (!parsed.ok) return parsed;
  const root = parsed.value;
  if (root.name !== 'Invoice') {
    return err(
      DomainError.validation(
        'payables.unsupported_document',
        'Por ahora solo se registran facturas (tipo 01)',
        {
          root: root.name,
        },
      ),
    );
  }
  const typeCode = textAt(root, 'InvoiceTypeCode');
  if (typeCode !== '01') {
    return err(
      DomainError.validation(
        'payables.unsupported_document',
        'Por ahora solo se registran facturas (tipo 01)',
        {
          typeCode,
        },
      ),
    );
  }
  if (textAt(root, 'UBLVersionID') !== '2.1') return invalid('Solo se aceptan comprobantes UBL 2.1');
  const id = SERIES_NUMBER.exec(textAt(root, 'ID'));
  if (id === null) return invalid('Serie y número inválidos (F001-123)', { id: textAt(root, 'ID') });
  const issueDate = date(textAt(root, 'IssueDate'));
  if (issueDate === null) return invalid('Fecha de emisión inválida');
  const dueText = textAt(root, 'DueDate');
  const dueDate = dueText === '' ? null : date(dueText);
  if (dueText !== '' && (dueDate === null || dueDate < issueDate))
    return invalid('Fecha de vencimiento inválida');
  const currency = textAt(root, 'DocumentCurrencyCode');
  if (currency !== 'PEN' && currency !== 'USD') {
    return invalid('Moneda no soportada (PEN o USD)', { currency });
  }

  const supplier = child(root, 'AccountingSupplierParty', 'Party');
  const supplierId = child(supplier, 'PartyIdentification', 'ID');
  if (supplierId?.attributes.schemeID !== '6' || !/^\d{11}$/.test(supplierId.text)) {
    return invalid('El emisor debe identificarse con su RUC');
  }
  const customerId = child(root, 'AccountingCustomerParty', 'Party', 'PartyIdentification', 'ID');

  const lines: UblInvoiceLine[] = [];
  for (const [index, line] of childrenNamed(root, 'InvoiceLine').entries()) {
    const read = readLine(line, index);
    if (!read.ok) return read;
    lines.push(read.value);
  }
  if (lines.length === 0) return invalid('La factura no tiene líneas');
  if (new Set(lines.map((line) => line.lineNumber)).size !== lines.length)
    return invalid('Números de línea repetidos');

  const taxes = taxesByScheme(child(root, 'TaxTotal'));
  if (!taxes.ok) return taxes;
  const totals = child(root, 'LegalMonetaryTotal');
  const lineExtension = amount(totals, ['LineExtensionAmount'], true, 'el valor de venta');
  const taxInclusive = amount(totals, ['TaxInclusiveAmount'], true, 'el precio de venta');
  const allowance = amount(totals, ['AllowanceTotalAmount'], false, 'los descuentos');
  const charge = amount(totals, ['ChargeTotalAmount'], false, 'los cargos');
  const prepaid = amount(totals, ['PrepaidAmount'], false, 'los anticipos');
  const payable = amount(totals, ['PayableAmount'], true, 'el importe total');
  for (const result of [lineExtension, taxInclusive, allowance, charge, prepaid, payable]) {
    if (!result.ok) return result;
  }
  const value = (r: Result<number, DomainError>) => (r.ok ? r.value : 0);
  const scheme = (code: string) => taxes.value.get(code) ?? { base: 0, tax: 0 };
  const taxAmount = cents(textAt(root, 'TaxTotal', 'TaxAmount'));
  if (taxAmount === null) return invalid('Monto total de impuestos inválido');

  const sumLines = lines.reduce((sum, line) => sum + line.lineExtensionCents, 0);
  if (Math.abs(sumLines - value(lineExtension)) > UBL_TOLERANCE_CENTS) {
    return invalid('La suma de las líneas no cuadra con el valor de venta', {
      lines: sumLines,
      declared: value(lineExtension),
    });
  }
  if (Math.abs(value(lineExtension) + taxAmount - value(taxInclusive)) > UBL_TOLERANCE_CENTS) {
    return invalid('Valor de venta + impuestos no cuadra con el precio de venta');
  }
  const expectedPayable = value(taxInclusive) - value(allowance) + value(charge) - value(prepaid);
  if (Math.abs(expectedPayable - value(payable)) > UBL_TOLERANCE_CENTS) {
    return invalid('El importe total no cuadra con el precio de venta, descuentos, cargos y anticipos');
  }

  const terms = readPaymentTerms(root, issueDate);
  if (!terms.ok) return terms;
  const { paymentForm, netPendingCents, installments, detraction } = terms.value;
  if (paymentForm === 'credito') {
    const sum = installments.reduce((total, installment) => total + installment.amountCents, 0);
    if (installments.length === 0 || netPendingCents === null || sum !== netPendingCents) {
      return invalid('Al crédito, las cuotas deben sumar el monto pendiente de pago', {
        netPending: netPendingCents,
        installments: sum,
      });
    }
    if (netPendingCents > value(payable)) return invalid('El monto pendiente supera el importe total');
  } else if (installments.length > 0) {
    return invalid('Una factura al contado no lleva cuotas');
  }
  if (detraction !== null && detraction.amountCents > value(payable)) {
    return invalid('La detracción supera el importe total');
  }

  return ok({
    docCode: '01',
    series: id[1] ?? '',
    number: String(Number(id[2])),
    issueDate,
    dueDate,
    currency,
    supplierRuc: supplierId.text,
    supplierName: textAt(supplier, 'PartyLegalEntity', 'RegistrationName').slice(0, 250),
    customerDocumentType: customerId?.attributes.schemeID ?? '',
    customerDocumentNumber: customerId?.text ?? '',
    lines: [...lines].sort((a, b) => a.lineNumber - b.lineNumber),
    taxableCents: scheme('1000').base,
    igvCents: scheme('1000').tax,
    exoneratedCents: scheme('9997').base,
    unaffectedCents: scheme('9998').base,
    iscCents: scheme('2000').tax,
    icbperCents: scheme('7152').tax,
    otherTaxesCents: scheme('9999').tax,
    lineExtensionCents: value(lineExtension),
    taxInclusiveCents: value(taxInclusive),
    payableCents: value(payable),
    paymentForm,
    netPendingCents,
    installments: [...installments].sort((a, b) => a.number - b.number),
    detraction,
  });
}
