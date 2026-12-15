import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { IdentityDocument, type IdentityDocumentType } from '@commerce/peru';

/**
 * Datos del comprobante elegidos ANTES de pagar (doc 04 §2.3): cambiarlos después exige nota de
 * crédito y un comprobante nuevo, por eso el pedido los congela.
 * - **Boleta** (consumidor): DNI, carné de extranjería o pasaporte + nombre.
 * - **Factura** (empresa): RUC válido (dígito verificador) + razón social + domicilio fiscal.
 */

export type InvoiceKind = 'boleta' | 'factura';

export interface InvoiceDataProps {
  readonly kind: InvoiceKind;
  readonly documentType: IdentityDocumentType;
  readonly documentNumber: string;
  /** Nombre del cliente (boleta) o razón social (factura). */
  readonly name: string;
  /** Solo factura. */
  readonly fiscalAddress: string | null;
}

export interface InvoiceDataInput {
  readonly kind: string;
  readonly documentType: string;
  readonly documentNumber: string;
  readonly name: string;
  readonly fiscalAddress: string | null;
}

export const INVOICE_LIMITS = { name: 200, fiscalAddress: 250 } as const;

const DOCUMENT_TYPES: readonly IdentityDocumentType[] = ['dni', 'ce', 'ruc', 'passport'];

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

export function validateInvoiceData(input: InvoiceDataInput): Result<InvoiceDataProps, DomainError> {
  if (input.kind !== 'boleta' && input.kind !== 'factura') {
    return invalid('orders.invalid_invoice_kind', 'Elige boleta o factura');
  }
  const documentType = DOCUMENT_TYPES.find((type) => type === input.documentType);
  if (documentType === undefined) {
    return invalid('orders.invalid_document_type', 'Tipo de documento no admitido', {
      allowed: DOCUMENT_TYPES,
    });
  }
  if (input.kind === 'factura' && documentType !== 'ruc') {
    return invalid('orders.factura_requires_ruc', 'La factura se emite a un RUC');
  }
  if (input.kind === 'boleta' && documentType === 'ruc') {
    return invalid(
      'orders.boleta_requires_person_document',
      'Para la boleta usa DNI, carné de extranjería o pasaporte; con RUC elige factura',
    );
  }
  const document = IdentityDocument.create(documentType, input.documentNumber);
  if (!document.ok) return document;

  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length === 0 || name.length > INVOICE_LIMITS.name) {
    return invalid(
      'orders.invalid_invoice_name',
      input.kind === 'factura'
        ? 'Escribe la razón social (hasta 200 caracteres)'
        : 'Escribe el nombre para la boleta (hasta 200 caracteres)',
    );
  }

  let fiscalAddress: string | null = null;
  if (input.kind === 'factura') {
    fiscalAddress = (input.fiscalAddress ?? '').trim();
    if (fiscalAddress.length === 0 || fiscalAddress.length > INVOICE_LIMITS.fiscalAddress) {
      return invalid(
        'orders.fiscal_address_required',
        'La factura necesita el domicilio fiscal (hasta 250 caracteres)',
      );
    }
  }

  return ok({
    kind: input.kind,
    documentType,
    documentNumber: document.value.number,
    name,
    fiscalAddress,
  });
}
