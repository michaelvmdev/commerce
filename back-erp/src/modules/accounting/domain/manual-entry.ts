import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import {
  DESCRIPTION_MAX,
  type EntryDraft,
  type EntryLineDraft,
  type LedgerAccount,
  type Party,
  type SourceDocument,
  toFunctional,
} from './posting';

/**
 * Asientos manuales (doc 16 §4.3 y §12): los registra el contador (ajustes, provisiones, el resumen
 * de planilla importado o los saldos de apertura) y **otra persona** los aprueba antes de
 * contabilizarse. Mientras no se contabiliza es una propuesta (`manual_journal_entries`): el asiento
 * del libro diario nace al aprobarse, con su número correlativo sin huecos.
 */

/** `manual` (ajustes), `opening` (saldos de apertura, diario APE, periodo 0) o `payroll` (planilla). */
export const MANUAL_ENTRY_KINDS = ['manual', 'opening', 'payroll'] as const;
export type ManualEntryKind = (typeof MANUAL_ENTRY_KINDS)[number];

export type ManualEntryStatus = 'draft' | 'pending_approval' | 'approved' | 'posted' | 'cancelled';

export const MANUAL_ENTRY_SOURCE = 'manual_journal_entry';
export const OPENING_JOURNAL = 'APE';
/** Diarios que solo llena el sistema. */
const SYSTEM_JOURNALS = new Set(['CIE']);
export const MANUAL_LINES_MAX = 500;
const AMOUNT_MAX = 1_000_000_000_000;
const PARTY_DOC_TYPES = new Set(['0', '1', '4', '6', '7', 'A']);

export interface ManualLineInput {
  readonly accountCode: string;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly currency: 'PEN' | 'USD';
  readonly foreignAmountCents: number | null;
  readonly exchangeRate: string | null;
  readonly party: Party | null;
  readonly document: SourceDocument | null;
  readonly costCenterId: string | null;
  readonly description: string | null;
}

export interface ManualEntryInput {
  readonly kind: ManualEntryKind;
  readonly journalCode: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly lines: readonly ManualLineInput[];
}

/** Lo validado: fecha normalizada (apertura = 1 de enero), total y líneas limpias. */
export interface ManualEntryContent {
  readonly kind: ManualEntryKind;
  readonly journalCode: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly totalCents: number;
  readonly lines: readonly EntryLineDraft[];
}

export interface ManualEntryCatalog {
  readonly accounts: ReadonlyMap<string, LedgerAccount>;
  readonly journals: ReadonlySet<string>;
  readonly costCenters: ReadonlySet<string>;
}

export interface ManualEntryRecord extends ManualEntryContent {
  readonly id: string;
  readonly number: number;
  readonly status: ManualEntryStatus;
  readonly statusReason: string | null;
  readonly approvalRequestId: string | null;
  readonly journalEntryId: string | null;
  readonly createdByUserId: string;
  readonly version: number;
}

const invalid = (message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation('accounting.invalid_manual_entry', message, details));

const RATE = /^\d{1,6}(\.\d{1,6})?$/;

export function manualNumber(number: number): string {
  return `AM-${String(number).padStart(6, '0')}`;
}

/**
 * Partida doble, cuentas imputables y activas, lo que cada cuenta exige (tercero, comprobante, centro
 * de costo) y montos en dólares coherentes con su tipo de cambio (el soles = dólares × tipo,
 * redondeado al céntimo).
 */
export function validateManualEntry(
  input: ManualEntryInput,
  catalog: ManualEntryCatalog,
): Result<ManualEntryContent, DomainError> {
  if (!MANUAL_ENTRY_KINDS.includes(input.kind)) return invalid('Tipo de asiento desconocido');
  const description = input.description.trim();
  if (description.length < 3 || description.length > DESCRIPTION_MAX) {
    return invalid(`La glosa tiene de 3 a ${DESCRIPTION_MAX} caracteres`);
  }
  const opening = input.kind === 'opening';
  const journalCode = opening ? OPENING_JOURNAL : input.journalCode.trim().toUpperCase();
  if (!catalog.journals.has(journalCode) || SYSTEM_JOURNALS.has(journalCode)) {
    return invalid(`El diario ${journalCode} no existe o no admite asientos manuales`);
  }
  if (!opening && journalCode === OPENING_JOURNAL) {
    return invalid('El diario de apertura es solo para los saldos de apertura');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) {
    return invalid('Fecha inválida');
  }
  const date = opening ? (`${input.date.slice(0, 4)}-01-01` as IsoDate) : input.date;
  if (input.lines.length < 2 || input.lines.length > MANUAL_LINES_MAX) {
    return invalid(`El asiento tiene de 2 a ${MANUAL_LINES_MAX} líneas`);
  }

  const lines: EntryLineDraft[] = [];
  const problems: { line: number; message: string }[] = [];
  input.lines.forEach((line, index) => {
    const problem = lineProblem(line, catalog);
    if (problem !== null) {
      problems.push({ line: index + 1, message: problem });
      return;
    }
    lines.push({
      accountCode: line.accountCode,
      debitCents: line.debitCents,
      creditCents: line.creditCents,
      currency: line.currency,
      foreignAmountCents: line.currency === 'PEN' ? null : line.foreignAmountCents,
      exchangeRate: line.currency === 'PEN' ? null : normalizeRate(line.exchangeRate!),
      party: line.party === null ? null : cleanParty(line.party),
      document: line.document === null ? null : cleanDocument(line.document),
      costCenterId: line.costCenterId,
      description: line.description?.trim().slice(0, DESCRIPTION_MAX) || null,
    });
  });
  if (problems.length > 0) {
    return invalid('Hay líneas con errores', { lines: problems.slice(0, 50) });
  }
  const debit = lines.reduce((sum, line) => sum + line.debitCents, 0);
  const credit = lines.reduce((sum, line) => sum + line.creditCents, 0);
  if (debit !== credit) {
    return invalid('El debe y el haber no cuadran', { debitCents: debit, creditCents: credit });
  }
  return ok({ kind: input.kind, journalCode, date, description, totalCents: debit, lines });
}

function lineProblem(line: ManualLineInput, catalog: ManualEntryCatalog): string | null {
  const account = catalog.accounts.get(line.accountCode);
  if (account === undefined) return `La cuenta ${line.accountCode} no existe`;
  if (!account.isPostable) return `La cuenta ${line.accountCode} es de agrupación: use una subcuenta`;
  if (!account.isActive) return `La cuenta ${line.accountCode} está inactiva`;
  const amounts = [line.debitCents, line.creditCents];
  if (amounts.some((amount) => !Number.isInteger(amount) || amount < 0 || amount > AMOUNT_MAX)) {
    return 'Montos en céntimos, enteros y no negativos';
  }
  if ((line.debitCents === 0) === (line.creditCents === 0)) return 'Cada línea va al debe o al haber';
  if (account.requiresThirdParty && line.party === null) {
    return `La cuenta ${line.accountCode} exige el tercero`;
  }
  if (account.requiresDocument && line.document === null) {
    return `La cuenta ${line.accountCode} exige el comprobante`;
  }
  if (account.requiresCostCenter && line.costCenterId === null) {
    return `La cuenta ${line.accountCode} exige el centro de costo`;
  }
  if (line.costCenterId !== null && !catalog.costCenters.has(line.costCenterId)) {
    return 'El centro de costo no existe o está inactivo';
  }
  if (line.party !== null) {
    const party = cleanParty(line.party);
    if (!PARTY_DOC_TYPES.has(party.docType) || !/^[A-Za-z0-9-]{1,20}$/.test(party.docNumber)) {
      return 'Documento del tercero inválido';
    }
    if (party.name.length === 0 || party.name.length > 200) return 'Nombre del tercero inválido';
  }
  if (line.document !== null) {
    const document = cleanDocument(line.document);
    if (
      !/^\d{2}$/.test(document.typeCode) ||
      document.series.length > 20 ||
      !/^[A-Za-z0-9-]{1,20}$/.test(document.number) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(document.date)
    ) {
      return 'Comprobante inválido';
    }
  }
  if (line.currency === 'PEN') {
    return line.foreignAmountCents === null && line.exchangeRate === null
      ? null
      : 'Una línea en soles no lleva monto en dólares ni tipo de cambio';
  }
  if (line.currency !== 'USD') return 'Moneda PEN o USD';
  const foreign = line.foreignAmountCents;
  if (foreign === null || !Number.isInteger(foreign) || foreign <= 0 || foreign > AMOUNT_MAX) {
    return 'Una línea en dólares lleva su monto en dólares (céntimos, mayor que cero)';
  }
  if (line.exchangeRate === null || !RATE.test(line.exchangeRate) || Number(line.exchangeRate) <= 0) {
    return 'Una línea en dólares lleva su tipo de cambio (hasta 6 decimales)';
  }
  const expected = toFunctional(foreign, line.exchangeRate);
  const pen = line.debitCents + line.creditCents;
  return pen === expected
    ? null
    : `En soles debe ser ${(expected / 100).toFixed(2)} (dólares × tipo de cambio, al céntimo)`;
}

function cleanParty(party: Party): Party {
  return { docType: party.docType.trim(), docNumber: party.docNumber.trim(), name: party.name.trim() };
}

function cleanDocument(document: SourceDocument): SourceDocument {
  return {
    typeCode: document.typeCode.trim(),
    series: document.series.trim().toUpperCase(),
    number: document.number.trim(),
    date: document.date,
  };
}

function normalizeRate(rate: string): string {
  const [whole = '0', decimals = ''] = rate.split('.');
  return `${Number(whole)}.${decimals.padEnd(6, '0')}`;
}

// ─── Ciclo de vida ─────────────────────────────────────────────────────────

const conflict = (code: string, message: string) => err(DomainError.conflict(`accounting.${code}`, message));

/** Solo un borrador se edita. */
export function assertEditable(entry: ManualEntryRecord): Result<void, DomainError> {
  return entry.status === 'draft'
    ? ok(undefined)
    : conflict('manual_entry_not_draft', `El asiento ${manualNumber(entry.number)} ya no es un borrador`);
}

export function submitted(entry: ManualEntryRecord, approvalRequestId: string): ManualEntryRecord {
  return { ...entry, status: 'pending_approval', statusReason: null, approvalRequestId };
}

/**
 * Resultado de la aprobación: aprobado queda listo para contabilizarse; rechazado o retirado vuelve a
 * borrador con el motivo. Ignora una solicitud que no es la vigente del asiento.
 */
export function approvalClosed(
  entry: ManualEntryRecord,
  requestId: string,
  outcome: 'approved' | 'rejected' | 'cancelled',
  comment: string | null,
): ManualEntryRecord | null {
  if (entry.status !== 'pending_approval' || entry.approvalRequestId !== requestId) return null;
  if (outcome === 'approved') return { ...entry, status: 'approved', statusReason: null };
  const reason =
    outcome === 'rejected' ? `Rechazado: ${comment?.trim() || 'sin comentario'}` : 'Solicitud retirada';
  return { ...entry, status: 'draft', statusReason: reason.slice(0, 500) };
}

export function assertPostable(entry: ManualEntryRecord): Result<void, DomainError> {
  if (entry.status === 'posted') {
    return conflict('manual_entry_posted', `El asiento ${manualNumber(entry.number)} ya está contabilizado`);
  }
  return entry.status === 'approved'
    ? ok(undefined)
    : conflict('manual_entry_not_approved', `El asiento ${manualNumber(entry.number)} no está aprobado`);
}

/** Se anula un borrador o uno aprobado que no se pudo contabilizar (periodo cerrado). */
export function cancelled(entry: ManualEntryRecord, reason: string): Result<ManualEntryRecord, DomainError> {
  const clean = reason.trim();
  if (clean.length < 3 || clean.length > 500) {
    return err(DomainError.validation('accounting.reason_required', 'El motivo tiene de 3 a 500 caracteres'));
  }
  if (entry.status !== 'draft' && entry.status !== 'approved') {
    return conflict(
      'manual_entry_not_cancellable',
      entry.status === 'pending_approval'
        ? 'Está pendiente de aprobación: retire la solicitud primero'
        : 'Ya no se puede anular',
    );
  }
  return ok({ ...entry, status: 'cancelled', statusReason: clean });
}

/** El asiento del libro diario: apertura en el periodo 0 del año. */
export function entryDraftOf(entry: ManualEntryRecord): EntryDraft {
  return {
    journalCode: entry.journalCode,
    date: entry.date,
    description: entry.description,
    sourceType: MANUAL_ENTRY_SOURCE,
    sourceId: entry.id,
    postingRuleId: null,
    lines: entry.lines,
    ...(entry.kind === 'opening' ? { periodMonth: 0 } : {}),
  };
}
