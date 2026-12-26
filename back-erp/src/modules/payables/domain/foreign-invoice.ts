import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { parseDecimal } from '../../purchasing/domain/amounts';
import { type UblInvoice, type UblInvoiceLine } from './ubl-invoice';

/**
 * Comprobante del proveedor extranjero (doc 20 §3): no tiene XML de SUNAT, se registra a mano con
 * el número del proveedor (serie fija `EXT`), sin IGV y en soles o dólares. Se arma como si fuera
 * una factura leída del XML (tipo 91) para pasar por el mismo match, cuenta por pagar y aprobación.
 */
export interface ForeignInvoiceInput {
  readonly number: string;
  readonly issueDate: string;
  /** Vencimiento (al crédito); sin él es al contado. */
  readonly dueDate: string | null;
  readonly currency: string;
  readonly lines: readonly {
    readonly description: string;
    /** Hasta 4 decimales. */
    readonly quantity: string;
    /** Valor unitario hasta 6 decimales, en la moneda de la factura. */
    readonly unitValue: string;
  }[];
}

export const FOREIGN_SERIES = 'EXT';
export const FOREIGN_LIMITS = { lines: 200, description: 250 } as const;
const NUMBER = /^[A-Z0-9][A-Z0-9/-]{0,19}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation('payables.invalid_foreign_invoice', message, details));

const realDate = (value: string): value is IsoDate =>
  ISO_DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export function buildForeignInvoice(
  input: ForeignInvoiceInput,
  today: IsoDate,
  companyRuc: string,
): Result<UblInvoice, DomainError> {
  const number = input.number.trim().toUpperCase();
  if (!NUMBER.test(number)) {
    return invalid('El número admite letras, dígitos, «-» y «/» (hasta 20)', { number: input.number });
  }
  if (!realDate(input.issueDate) || input.issueDate > today) {
    return invalid('La fecha de emisión no es válida o es futura', { issueDate: input.issueDate });
  }
  const dueDate = input.dueDate;
  if (dueDate !== null && (!realDate(dueDate) || dueDate < input.issueDate)) {
    return invalid('El vencimiento no es válido o es anterior a la emisión', { dueDate });
  }
  if (input.currency !== 'PEN' && input.currency !== 'USD') {
    return invalid('La moneda debe ser PEN o USD', { currency: input.currency });
  }
  if (input.lines.length === 0 || input.lines.length > FOREIGN_LIMITS.lines) {
    return invalid(`Indica entre 1 y ${FOREIGN_LIMITS.lines} líneas`);
  }
  const lines: UblInvoiceLine[] = [];
  for (const [index, line] of input.lines.entries()) {
    const at = { line: index + 1 };
    const description = line.description.trim();
    if (description.length < 1 || description.length > FOREIGN_LIMITS.description) {
      return invalid(`La descripción admite de 1 a ${FOREIGN_LIMITS.description} caracteres`, at);
    }
    const quantity = parseDecimal(line.quantity, 4);
    const unitValue = parseDecimal(line.unitValue, 6);
    if (quantity === null || quantity <= 0n || quantity > 10_000_000_000n) {
      return invalid('La cantidad debe ser positiva (hasta 4 decimales)', at);
    }
    if (unitValue === null || unitValue <= 0n || unitValue > 100_000_000_000_000n) {
      return invalid('El valor unitario debe ser positivo (hasta 6 decimales)', at);
    }
    // céntimos = cantidad (×10⁴) × valor (×10⁶) / 10⁸, redondeo mitad arriba.
    const cents = Number((quantity * unitValue + 50_000_000n) / 100_000_000n);
    if (cents <= 0) return invalid('La línea no puede valer cero', at);
    lines.push({
      lineNumber: index + 1,
      description,
      quantityTenThousandths: Number(quantity),
      unitCode: 'NIU',
      unitValueMicros: unitValue,
      lineExtensionCents: cents,
      igvCents: 0,
      // ⚠️ Sin IGV para nosotros (catálogo 07: 40 exportación desde el proveedor); validar con el contador.
      affectationCode: '40',
      sellersItemCode: null,
      gtin: null,
    });
  }
  const total = lines.reduce((sum, line) => sum + line.lineExtensionCents, 0);
  const credit = dueDate !== null && dueDate > input.issueDate;
  return ok({
    docCode: '91',
    series: FOREIGN_SERIES,
    number,
    issueDate: input.issueDate,
    dueDate,
    currency: input.currency,
    supplierRuc: '',
    supplierName: '',
    customerDocumentType: '6',
    customerDocumentNumber: companyRuc,
    lines,
    taxableCents: 0,
    igvCents: 0,
    exoneratedCents: 0,
    unaffectedCents: total,
    iscCents: 0,
    icbperCents: 0,
    otherTaxesCents: 0,
    lineExtensionCents: total,
    taxInclusiveCents: total,
    payableCents: total,
    paymentForm: credit ? 'credito' : 'contado',
    netPendingCents: credit ? total : null,
    installments: credit ? [{ number: 1, amountCents: total, dueDate: dueDate }] : [],
    detraction: null,
  });
}
