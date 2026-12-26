import { type FileClassification } from '@commerce/files';

/**
 * A qué documento del ERP se puede adjuntar un archivo y con qué permisos (doc 17 §3.8).
 * Cada tipo dueño define quién lo ve (`read`), quién adjunta y borra (`write`; null = solo el
 * sistema, p. ej. el CSV de una importación) y la clasificación de lo que se adjunta: los
 * fiscales se conservan `FISCAL_RETENTION_YEARS` y no se pueden borrar antes.
 */
export interface AttachmentOwnerRule {
  readonly label: string;
  readonly read: string;
  readonly write: string | null;
  readonly classification: Exclude<FileClassification, 'public'>;
}

/** ⚠️ Plazo a validar con el contador (mismo que el XML de las facturas de proveedor). */
export const FISCAL_RETENTION_YEARS = 10;

export const ATTACHMENT_OWNERS = {
  supplier: {
    label: 'Proveedor (contratos, fichas, constancias)',
    read: 'erp:purchasing.read',
    write: 'erp:suppliers.write',
    classification: 'private',
  },
  purchase_order: {
    label: 'Orden de compra (cotizaciones, conformidad)',
    read: 'erp:purchasing.read',
    write: 'erp:purchasing.write',
    classification: 'private',
  },
  goods_receipt: {
    label: 'Recepción (guía de remisión del proveedor)',
    read: 'erp:purchasing.read',
    write: 'erp:inventory.move',
    classification: 'fiscal',
  },
  supplier_invoice: {
    label: 'Factura de proveedor (PDF, CDR, sustentos)',
    read: 'erp:payables.read',
    write: 'erp:payables.write',
    classification: 'fiscal',
  },
  inventory_document: {
    label: 'Documento de inventario (acta de destrucción, informe de merma)',
    read: 'erp:inventory.read',
    write: 'erp:inventory.adjust',
    classification: 'fiscal',
  },
  return_receipt: {
    label: 'Recepción de devolución (informe técnico, fotos)',
    read: 'erp:sales.read',
    write: 'erp:returns.inspect',
    classification: 'private',
  },
  bank_statement: {
    label: 'Extracto bancario (archivo original del banco)',
    read: 'erp:treasury.read',
    write: 'erp:treasury.reconcile',
    classification: 'fiscal',
  },
  manual_journal_entry: {
    label: 'Asiento manual (sustento)',
    read: 'erp:accounting.read',
    write: 'erp:accounting.post',
    classification: 'fiscal',
  },
  import_file: {
    label: 'Expediente de importación (DAM, conocimiento de embarque, facturas)',
    read: 'erp:customs.read',
    write: 'erp:customs.manage',
    classification: 'fiscal',
  },
  import_job: {
    label: 'Carga masiva (archivo original)',
    read: 'erp:imports.run',
    write: null,
    classification: 'private',
  },
} as const satisfies Record<string, AttachmentOwnerRule>;

export type AttachmentOwnerType = keyof typeof ATTACHMENT_OWNERS;
export const ATTACHMENT_OWNER_TYPES = Object.keys(ATTACHMENT_OWNERS) as AttachmentOwnerType[];

/** Archivos sin dueño o de un tipo que ya no existe: solo los administra quien configura el ERP. */
export const ORPHAN_RULE: AttachmentOwnerRule = {
  label: 'Sin documento',
  read: 'erp:settings.manage',
  write: null,
  classification: 'private',
};

export function isAttachmentOwnerType(value: string): value is AttachmentOwnerType {
  return Object.hasOwn(ATTACHMENT_OWNERS, value);
}

export function ownerRuleOf(ownerType: string | null): AttachmentOwnerRule {
  return ownerType !== null && isAttachmentOwnerType(ownerType) ? ATTACHMENT_OWNERS[ownerType] : ORPHAN_RULE;
}

export function canRead(rule: AttachmentOwnerRule, permissions: readonly string[]): boolean {
  return permissions.includes(rule.read);
}

export function canWrite(rule: AttachmentOwnerRule, permissions: readonly string[]): boolean {
  return rule.write !== null && permissions.includes(rule.write) && permissions.includes(rule.read);
}

/** Retención de lo que se adjunta hoy: los fiscales, `FISCAL_RETENTION_YEARS` desde la subida. */
export function retentionUntil(rule: AttachmentOwnerRule, now: Date): Date | undefined {
  if (rule.classification !== 'fiscal') return undefined;
  const until = new Date(now);
  until.setUTCFullYear(until.getUTCFullYear() + FISCAL_RETENTION_YEARS);
  return until;
}

/** Tipo del vínculo de una factura de proveedor (`supplier_invoice_files.kind`). */
export function supplierInvoiceFileKind(contentType: string, originalName: string): 'pdf' | 'cdr' | 'other' {
  if (contentType === 'application/pdf') return 'pdf';
  // La constancia de recepción de SUNAT llega como R-<RUC>-<tipo>-<serie>-<número>.zip o .xml.
  if (/^R-\d{11}-/i.test(originalName)) return 'cdr';
  return 'other';
}
