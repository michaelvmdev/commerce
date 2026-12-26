import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type ChecklistItem, type ClosingFacts } from '../domain/closing-checklist';
import { type FxBalance, type FxRate, type RevaluationLine } from '../domain/fx-revaluation';
import { type AccountRecord, type PeriodState, type PostedEntry } from '../domain/ledger';
import {
  type ManualEntryCatalog,
  type ManualEntryContent,
  type ManualEntryKind,
  type ManualEntryRecord,
  type ManualEntryStatus,
} from '../domain/manual-entry';
import {
  type AccountDetermination,
  type EntryDraft,
  type LedgerAccount,
  type PostingFacts,
  type PostingRule,
} from '../domain/posting';

export const ACCOUNTING_CONFIG = Symbol('ACCOUNTING_CONFIG');
export const POSTING_SOURCES = Symbol('POSTING_SOURCES');
export const JOURNAL_BOOK = Symbol('JOURNAL_BOOK');
export const POSTING_ISSUES = Symbol('POSTING_ISSUES');
export const ACCOUNTING_PERIODS = Symbol('ACCOUNTING_PERIODS');
export const ACCOUNTING_QUERIES = Symbol('ACCOUNTING_QUERIES');
export const MANUAL_ENTRIES = Symbol('MANUAL_ENTRIES');
export const FX_LEDGER = Symbol('FX_LEDGER');
export const CLOSING_FACTS = Symbol('CLOSING_FACTS');

/** Quién hace un cambio de configuración o de periodo (va a `audit_logs`). */
export interface Actor {
  readonly userId: string;
  readonly at: Date;
}

/** Configuración contable: plan de cuentas, diarios, reglas y determinaciones. */
export interface AccountingConfig {
  rules(): Promise<PostingRule[]>;
  rule(id: string): Promise<PostingRule | null>;
  determinations(): Promise<AccountDetermination[]>;
  determination(id: string): Promise<AccountDetermination | null>;
  ledgerAccounts(): Promise<Map<string, LedgerAccount>>;
  account(code: string): Promise<AccountRecord | null>;
  accountHasEntries(code: string): Promise<boolean>;
  journals(): Promise<Set<string>>;
  /** Crea la subcuenta; el padre deja de ser imputable. */
  createAccount(account: AccountRecord, actor: Actor): Promise<'created' | 'exists'>;
  updateAccount(before: AccountRecord, after: AccountRecord, actor: Actor): Promise<void>;
  createRule(rule: Omit<PostingRule, 'id'>, actor: Actor): Promise<{ id: string } | 'exists'>;
  /** Reemplaza cabecera y líneas (el código y el evento no cambian). */
  updateRule(id: string, rule: Omit<PostingRule, 'id'>, actor: Actor): Promise<void>;
  createDetermination(determination: Omit<AccountDetermination, 'id'>, actor: Actor): Promise<{ id: string }>;
  updateDetermination(
    id: string,
    determination: Omit<AccountDetermination, 'id'>,
    actor: Actor,
  ): Promise<void>;
}

/** Documentos de los demás módulos vistos como hechos contables (consultas SQL de solo lectura). */
export const SOURCE_KINDS = [
  'invoice',
  'inventory_document',
  'supplier_invoice',
  'supplier_payment',
  'detraction',
  'customs_declaration',
  'psp_settlement',
  'bank_statement_line',
  'pos_session',
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface SourceCursor {
  readonly date: IsoDate;
  readonly id: string;
}

export interface ReversalCandidate {
  readonly entryId: string;
  readonly reason: string;
}

export interface WaitingDocuments {
  readonly sourceType: SourceKind;
  /** «Comprobantes sin respuesta de SUNAT», «Liquidaciones depositadas sin conciliar»… */
  readonly label: string;
  readonly count: number;
  readonly oldest: IsoDate | null;
}

export interface PostingSources {
  /** Documentos listos y sin asiento automático vigente, en orden (fecha, id), después del cursor. */
  toPost(kind: SourceKind, after: SourceCursor | null, limit: number): Promise<PostingFacts[]>;
  /** Asientos automáticos vigentes cuyo documento dejó de corresponder (anulado, conciliación deshecha). */
  toReverse(limit: number): Promise<ReversalCandidate[]>;
  /** Documentos del rango que aún esperan un paso previo para contabilizarse. */
  waiting(from: IsoDate, to: IsoDate): Promise<WaitingDocuments[]>;
}

export interface JournalBook {
  /**
   * En una transacción: crea el ejercicio y sus periodos si faltan, bloquea el periodo (abierto; si no,
   * `accounting.period_closed`), numera por periodo y diario sin huecos y contabiliza. Un asiento
   * automático repetido del mismo documento → `duplicate`.
   */
  post(
    draft: EntryDraft,
    by: string | null,
    automatic: boolean,
  ): Promise<Result<{ id: string; cuo: string }, DomainError> | 'duplicate'>;
  entry(id: string): Promise<PostedEntry | null>;
  /** Contabiliza el extorno y marca el original `reversed`, en la misma transacción. */
  reverse(
    originalId: string,
    draft: EntryDraft,
    by: string | null,
  ): Promise<Result<{ id: string; cuo: string }, DomainError>>;
}

export interface PostingIssue {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly sourceDate: IsoDate;
  readonly reference: string;
  readonly code: string;
  readonly message: string;
}

export interface PostingIssues {
  record(issue: PostingIssue, at: Date): Promise<void>;
  clear(sourceType: string, sourceId: string): Promise<void>;
  count(from: IsoDate, to: IsoDate): Promise<number>;
  /** Borra las que no se vieron desde `before` (el documento dejó de corresponder o se corrigió solo). */
  prune(before: Date): Promise<number>;
}

export interface AccountingPeriods {
  period(year: number, month: number): Promise<PeriodState | null>;
  /** Cierra y guarda la lista de verificación con la que se cerró. */
  close(
    period: PeriodState,
    notes: string | null,
    actor: Actor,
    checklist: readonly ChecklistItem[],
  ): Promise<'closed' | 'changed'>;
  reopen(period: PeriodState, reason: string, actor: Actor): Promise<'reopened' | 'changed'>;
}

// ─── Asientos manuales, diferencia de cambio y cierre ─────────────────────

export interface ManualEntryView extends ManualEntryRecord {
  readonly createdByName: string | null;
  readonly createdAt: Date;
  readonly postedAt: Date | null;
  readonly cuo: string | null;
}

export interface ManualEntryFilters {
  readonly status: ManualEntryStatus | null;
  readonly kind: ManualEntryKind | null;
}

export interface ManualEntries {
  /** Cuentas, diarios y centros de costo activos (por id y por código, para la plantilla). */
  catalog(): Promise<ManualEntryCatalog & { readonly costCenterCodes: ReadonlyMap<string, string> }>;
  /** Crea el borrador con el siguiente número `AM-…`. */
  create(id: string, content: ManualEntryContent, createdBy: string): Promise<ManualEntryView>;
  find(id: string): Promise<ManualEntryView | null>;
  /** Guarda si la versión sigue siendo `expectedVersion` (y la sube). */
  save(entry: ManualEntryRecord, expectedVersion: number): Promise<'saved' | 'changed'>;
  /**
   * En una transacción: bloquea el asiento manual (debe seguir aprobado y en su versión), contabiliza
   * el asiento del libro diario y lo enlaza.
   */
  post(
    entry: ManualEntryRecord,
    by: string,
  ): Promise<Result<{ id: string; cuo: string }, DomainError> | 'changed'>;
  list(filters: ManualEntryFilters, page: number, pageSize: number): Promise<Page<ManualEntryView>>;
}

export interface FxLedger {
  /** Saldos en dólares de las cuentas monetarias hasta la fecha, por cuenta y tercero. */
  balances(to: IsoDate): Promise<FxBalance[]>;
  /** Tipo de cambio de cierre: el último SBS hasta la fecha (o SUNAT si falta), hasta 10 días antes. */
  rate(on: IsoDate): Promise<FxRate | null>;
  /** Contabiliza el asiento y guarda el detalle en `fx_revaluations`, en una transacción. */
  record(
    draft: EntryDraft,
    lines: readonly RevaluationLine[],
    by: string,
  ): Promise<Result<{ id: string; cuo: string }, DomainError>>;
}

/** Hechos del cierre que no vienen del generador ni de la diferencia de cambio. */
export type ClosingFactsPart = Omit<ClosingFacts, 'pendingPostings' | 'fx'>;

export interface ClosingFactsSource {
  facts(from: IsoDate, to: IsoDate): Promise<ClosingFactsPart>;
}

// ─── Lecturas ──────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
}

export interface EntryFilters {
  readonly year: number | null;
  readonly month: number | null;
  readonly journalCode: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly accountCode: string | null;
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface EntryRow {
  readonly id: string;
  readonly period: string;
  readonly journalCode: string;
  readonly entryNumber: number;
  readonly cuo: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly status: string;
  readonly isAutomatic: boolean;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly reversalOfId: string | null;
  readonly reversedById: string | null;
  readonly totalCents: number;
}

export interface EntryLineView {
  readonly lineNumber: number;
  readonly accountCode: string;
  readonly accountName: string;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly currency: string;
  readonly foreignAmountCents: number | null;
  readonly exchangeRate: string | null;
  readonly thirdParty: { docType: string; docNumber: string; name: string } | null;
  readonly document: { typeCode: string; series: string; number: string; date: IsoDate | null } | null;
  readonly costCenter: string | null;
}

export interface EntryDetail extends EntryRow {
  readonly rule: { id: string; code: string; name: string } | null;
  readonly postedBy: string | null;
  readonly postedAt: string | null;
  readonly lines: EntryLineView[];
}

export interface IssueRow extends PostingIssue {
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
}

export interface PeriodRow {
  readonly year: number;
  readonly month: number;
  readonly status: string;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly reopenedAt: string | null;
  readonly entries: number;
}

export interface TrialBalanceRow {
  readonly accountCode: string;
  readonly accountName: string;
  readonly nature: string;
  /** Saldo antes del mes en el ejercicio (debe − haber). */
  readonly openingCents: number;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly closingCents: number;
}

export interface JournalExportRow {
  readonly period: string;
  readonly journalCode: string;
  readonly entryNumber: number;
  readonly cuo: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly lineNumber: number;
  readonly accountCode: string;
  readonly accountName: string;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly currency: string;
  readonly foreignAmountCents: number | null;
  readonly exchangeRate: string | null;
  readonly thirdPartyDocType: string | null;
  readonly thirdPartyDocNumber: string | null;
  readonly thirdPartyName: string | null;
  readonly documentTypeCode: string | null;
  readonly documentSeries: string | null;
  readonly documentNumber: string | null;
  readonly documentDate: IsoDate | null;
  readonly costCenter: string | null;
  readonly sourceType: string | null;
  readonly status: string;
}

export interface AccountRow extends AccountRecord {
  readonly hasEntries: boolean;
}

export interface AccountingQueries {
  accounts(
    q: string | null,
    postable: boolean | null,
    page: number,
    pageSize: number,
  ): Promise<Page<AccountRow>>;
  entries(filters: EntryFilters): Promise<Page<EntryRow>>;
  entry(id: string): Promise<EntryDetail | null>;
  issues(from: IsoDate | null, to: IsoDate | null): Promise<IssueRow[]>;
  periods(year: number): Promise<PeriodRow[]>;
  trialBalance(year: number, month: number): Promise<TrialBalanceRow[]>;
  journal(year: number, month: number): Promise<JournalExportRow[]>;
}
