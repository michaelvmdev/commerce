import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import {
  type AccountDetermination,
  type Conditions,
  DESCRIPTION_MAX,
  type EntryDraft,
  isPostingEventType,
  POSTING_EVENTS,
  type PostingEventType,
  type PostingRule,
  type PostingRuleLine,
  type Side,
} from './posting';

/**
 * Plan de cuentas, reglas, periodos y extornos (doc 16 §3.3, §4, §5, §9 y §12).
 */

export const ACCOUNT_NATURES = ['debit', 'credit'] as const;
export type AccountNature = (typeof ACCOUNT_NATURES)[number];

export interface AccountRecord {
  readonly code: string;
  readonly name: string;
  readonly parentCode: string | null;
  readonly level: number;
  readonly element: number;
  readonly nature: AccountNature;
  readonly type: string;
  readonly isPostable: boolean;
  readonly requiresThirdParty: boolean;
  readonly requiresDocument: boolean;
  readonly requiresCostCenter: boolean;
  readonly isMonetary: boolean;
  readonly currency: string | null;
  readonly isActive: boolean;
}

export interface NewAccountInput {
  readonly code: string;
  readonly name: string;
  readonly parentCode: string;
  readonly nature: AccountNature | null;
  readonly requiresThirdParty: boolean;
  readonly requiresDocument: boolean;
  readonly requiresCostCenter: boolean;
  readonly isMonetary: boolean;
  readonly currency: string | null;
}

export interface AccountChanges {
  readonly name: string;
  readonly requiresThirdParty: boolean;
  readonly requiresDocument: boolean;
  readonly requiresCostCenter: boolean;
  readonly isMonetary: boolean;
  readonly currency: string | null;
  readonly isActive: boolean;
}

const ACCOUNT_CODE = /^\d{2,12}$/;
const invalidAccount = (message: string): DomainError =>
  DomainError.validation('accounting.invalid_account', message);

function checkName(name: string): Result<string, DomainError> {
  const clean = name.trim().replace(/\s+/g, ' ');
  return clean.length < 3 || clean.length > 200
    ? err(invalidAccount('El nombre de la cuenta debe tener de 3 a 200 caracteres'))
    : ok(clean);
}

function checkCurrency(currency: string | null): Result<string | null, DomainError> {
  return currency === null || currency === 'PEN' || currency === 'USD'
    ? ok(currency)
    : err(invalidAccount('La moneda de la cuenta debe ser PEN o USD'));
}

/**
 * Subcuenta de la empresa bajo una cuenta del PCGE: su código empieza con el del padre y es más largo;
 * hereda elemento, tipo y (si no se indica) naturaleza. Al tener una hija, el padre deja de ser
 * imputable, lo que solo se permite si aún no tiene asientos.
 */
export function planAccount(
  input: NewAccountInput,
  parent: AccountRecord | null,
  parentHasEntries: boolean,
): Result<AccountRecord, DomainError> {
  if (!ACCOUNT_CODE.test(input.code)) {
    return err(invalidAccount('El código de la cuenta tiene de 2 a 12 dígitos'));
  }
  if (parent === null) {
    return err(
      DomainError.notFound('accounting.account_not_found', `La cuenta ${input.parentCode} no existe`),
    );
  }
  if (!input.code.startsWith(parent.code) || input.code.length <= parent.code.length) {
    return err(invalidAccount(`El código debe empezar con ${parent.code} y ser más largo`));
  }
  if (!parent.isActive) {
    return err(
      DomainError.businessRule('accounting.account_inactive', `La cuenta ${parent.code} está inactiva`),
    );
  }
  if (parent.isPostable && parentHasEntries) {
    return err(
      DomainError.businessRule(
        'accounting.parent_has_entries',
        `La cuenta ${parent.code} ya tiene asientos: no puede tener subcuentas`,
      ),
    );
  }
  const name = checkName(input.name);
  if (!name.ok) return name;
  const currency = checkCurrency(input.currency);
  if (!currency.ok) return currency;
  return ok({
    code: input.code,
    name: name.value,
    parentCode: parent.code,
    level: parent.level + 1,
    element: parent.element,
    nature: input.nature ?? parent.nature,
    type: parent.type,
    isPostable: true,
    requiresThirdParty: input.requiresThirdParty,
    requiresDocument: input.requiresDocument,
    requiresCostCenter: input.requiresCostCenter,
    isMonetary: input.isMonetary,
    currency: currency.value,
    isActive: true,
  });
}

export function changeAccount(
  account: AccountRecord,
  changes: AccountChanges,
): Result<AccountRecord, DomainError> {
  const name = checkName(changes.name);
  if (!name.ok) return name;
  const currency = checkCurrency(changes.currency);
  if (!currency.ok) return currency;
  return ok({ ...account, ...changes, name: name.value, currency: currency.value });
}

// ─── Reglas de contabilización ─────────────────────────────────────────────

export interface RuleLineInput {
  readonly side: Side;
  readonly accountCode: string | null;
  readonly determinationKey: string | null;
  readonly amountSource: string;
  readonly conditions: Conditions | null;
  readonly withCostCenter: boolean;
  readonly withParty: boolean;
}

export interface RuleInput {
  readonly code: string;
  readonly name: string;
  readonly eventType: string;
  readonly conditions: Conditions;
  readonly journalCode: string;
  readonly descriptionTemplate: string | null;
  readonly priority: number;
  readonly isActive: boolean;
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate | null;
  readonly lines: readonly RuleLineInput[];
}

export const RULE_LIMITS = { lines: 30, conditions: 10, priority: 1000 } as const;
const RULE_CODE = /^[a-z0-9][a-z0-9_.-]{2,59}$/;
export const DETERMINATION_KEY = /^[a-z][a-z0-9_]{1,59}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const invalidRule = (message: string): DomainError =>
  DomainError.validation('accounting.invalid_rule', message);

function checkConditions(
  conditions: Conditions,
  allowed: readonly string[],
  what: string,
): DomainError | null {
  const entries = Object.entries(conditions);
  if (entries.length > RULE_LIMITS.conditions)
    return invalidRule(`${what}: hasta ${RULE_LIMITS.conditions} condiciones`);
  for (const [key, value] of entries) {
    if (!allowed.includes(key)) {
      return invalidRule(
        `${what}: «${key}» no es una dimensión del evento (${allowed.join(', ') || 'ninguna'})`,
      );
    }
    const values = typeof value === 'string' ? [value] : value;
    if (values.length === 0 || values.some((v) => typeof v !== 'string' || v.length > 60)) {
      return invalidRule(`${what}: «${key}» necesita un valor o una lista de valores de hasta 60 caracteres`);
    }
  }
  return null;
}

/**
 * Valida una regla contra el catálogo del evento: dimensiones de las condiciones, fuentes de monto,
 * cuentas imputables o claves de determinación, al menos una línea al debe y una al haber.
 */
export function validateRule(
  input: RuleInput,
  postableAccounts: ReadonlySet<string>,
  journals: ReadonlySet<string>,
): Result<Omit<PostingRule, 'id'>, DomainError> {
  if (!RULE_CODE.test(input.code)) {
    return err(invalidRule('El código de la regla: de 3 a 60 minúsculas, dígitos, «_», «.» o «-»'));
  }
  const name = input.name.trim();
  if (name.length < 3 || name.length > 160)
    return err(invalidRule('El nombre de la regla: de 3 a 160 caracteres'));
  if (!isPostingEventType(input.eventType)) {
    return err(invalidRule(`El evento debe ser uno de: ${Object.keys(POSTING_EVENTS).join(', ')}`));
  }
  const event = POSTING_EVENTS[input.eventType];
  if (!journals.has(input.journalCode)) return err(invalidRule(`El diario ${input.journalCode} no existe`));
  if (!Number.isInteger(input.priority) || Math.abs(input.priority) > RULE_LIMITS.priority) {
    return err(
      invalidRule(`La prioridad es un entero entre −${RULE_LIMITS.priority} y ${RULE_LIMITS.priority}`),
    );
  }
  if (
    !ISO.test(input.validFrom) ||
    (input.validTo !== null && (!ISO.test(input.validTo) || input.validTo < input.validFrom))
  ) {
    return err(invalidRule('La vigencia es «desde» y, opcional, «hasta» no anterior (YYYY-MM-DD)'));
  }
  const template = input.descriptionTemplate?.trim() || null;
  if (template !== null && template.length > DESCRIPTION_MAX) {
    return err(invalidRule(`La glosa tiene hasta ${DESCRIPTION_MAX} caracteres`));
  }
  const conditionError = checkConditions(input.conditions, event.dimensions, 'Condiciones');
  if (conditionError !== null) return err(conditionError);
  if (input.lines.length < 2 || input.lines.length > RULE_LIMITS.lines) {
    return err(invalidRule(`La regla tiene de 2 a ${RULE_LIMITS.lines} líneas`));
  }
  const lines: PostingRuleLine[] = [];
  for (const [index, line] of input.lines.entries()) {
    const label = `Línea ${index + 1}`;
    if ((line.accountCode === null) === (line.determinationKey === null)) {
      return err(invalidRule(`${label}: indique una cuenta o una clave de determinación (solo una)`));
    }
    if (line.accountCode !== null && !postableAccounts.has(line.accountCode)) {
      return err(invalidRule(`${label}: la cuenta ${line.accountCode} no existe o no es imputable`));
    }
    if (line.determinationKey !== null && !DETERMINATION_KEY.test(line.determinationKey)) {
      return err(invalidRule(`${label}: la clave de determinación es de 2 a 60 minúsculas, dígitos o «_»`));
    }
    const isItem = line.amountSource.startsWith('items.');
    const field = isItem ? line.amountSource.slice('items.'.length) : line.amountSource;
    const known: readonly string[] = isItem ? event.itemAmounts : event.amounts;
    if (!known.includes(field)) {
      const options = [...event.amounts, ...event.itemAmounts.map((a) => `items.${a}`)];
      return err(invalidRule(`${label}: el monto debe ser uno de ${options.join(', ')}`));
    }
    if (line.conditions !== null) {
      const lineError = checkConditions(line.conditions, event.dimensions, label);
      if (lineError !== null) return err(lineError);
    }
    lines.push({ lineNumber: index + 1, ...line });
  }
  if (!lines.some((l) => l.side === 'debit') || !lines.some((l) => l.side === 'credit')) {
    return err(invalidRule('La regla necesita al menos una línea al debe y una al haber'));
  }
  return ok({
    code: input.code,
    name,
    eventType: input.eventType as PostingEventType,
    conditions: input.conditions,
    journalCode: input.journalCode,
    descriptionTemplate: template,
    priority: input.priority,
    isActive: input.isActive,
    validFrom: input.validFrom,
    validTo: input.validTo,
    lines,
  });
}

export interface DeterminationInput {
  readonly key: string;
  readonly dimensions: Readonly<Record<string, string>>;
  readonly accountCode: string;
  readonly priority: number;
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate | null;
}

export function validateDetermination(
  input: DeterminationInput,
  postableAccounts: ReadonlySet<string>,
): Result<Omit<AccountDetermination, 'id'>, DomainError> {
  const invalid = (message: string) =>
    err(DomainError.validation('accounting.invalid_determination', message));
  if (!DETERMINATION_KEY.test(input.key)) return invalid('La clave es de 2 a 60 minúsculas, dígitos o «_»');
  const entries = Object.entries(input.dimensions);
  if (
    entries.length > RULE_LIMITS.conditions ||
    entries.some(
      ([name, value]) => !/^[a-zA-Z]{2,40}$/.test(name) || typeof value !== 'string' || value.length > 60,
    )
  ) {
    return invalid(`Hasta ${RULE_LIMITS.conditions} dimensiones con nombre y valor de texto`);
  }
  if (!postableAccounts.has(input.accountCode))
    return invalid(`La cuenta ${input.accountCode} no existe o no es imputable`);
  if (!Number.isInteger(input.priority) || Math.abs(input.priority) > RULE_LIMITS.priority) {
    return invalid(`La prioridad es un entero entre −${RULE_LIMITS.priority} y ${RULE_LIMITS.priority}`);
  }
  if (
    !ISO.test(input.validFrom) ||
    (input.validTo !== null && (!ISO.test(input.validTo) || input.validTo < input.validFrom))
  ) {
    return invalid('La vigencia es «desde» y, opcional, «hasta» no anterior (YYYY-MM-DD)');
  }
  return ok({ ...input });
}

// ─── Periodos ──────────────────────────────────────────────────────────────

export interface PeriodState {
  readonly id: string;
  readonly year: number;
  readonly month: number;
  readonly status: 'open' | 'closed';
}

/** Periodo contable de una fecha (meses 1–12; el 0 es apertura y el 13 cierre del ejercicio). */
export function periodOf(date: IsoDate): { year: number; month: number } {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
}

export function periodLabel(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Primer y último día del mes (fechas de Lima). */
export function periodRange(year: number, month: number): { from: IsoDate; to: IsoDate } {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const label = periodLabel(year, month);
  return { from: `${label}-01`, to: `${label}-${String(last).padStart(2, '0')}` };
}

export function parsePeriod(text: string): Result<{ year: number; month: number }, DomainError> {
  const match = /^(\d{4})-(\d{2})$/.exec(text);
  const month = match === null ? 0 : Number(match[2]);
  if (match === null || month < 1 || month > 12) {
    return err(DomainError.validation('accounting.invalid_period', 'El periodo es YYYY-MM (mes de 1 a 12)'));
  }
  return ok({ year: Number(match[1]), month });
}

/**
 * Cerrar un mes (doc 16 §9.1 y §12): abierto, ya terminado y sin documentos pendientes de contabilizar
 * (con error o esperando un paso previo: aceptación de SUNAT, aprobación, conciliación bancaria).
 */
export function checkClose(
  period: PeriodState | null,
  today: IsoDate,
  pending: number,
): Result<void, DomainError> {
  if (period === null || period.month < 1 || period.month > 12) {
    return err(DomainError.notFound('accounting.period_not_found', 'El periodo no existe'));
  }
  if (period.status === 'closed') {
    return err(
      DomainError.conflict(
        'accounting.period_closed',
        `El periodo ${periodLabel(period.year, period.month)} ya está cerrado`,
      ),
    );
  }
  if (periodRange(period.year, period.month).to >= today) {
    return err(DomainError.businessRule('accounting.period_not_over', 'El mes aún no termina'));
  }
  if (pending > 0) {
    return err(
      DomainError.businessRule(
        'accounting.period_has_pending',
        `Hay ${pending} documento(s) del periodo sin contabilizar; revise /accounting/pending`,
        { pending },
      ),
    );
  }
  return ok(undefined);
}

export function checkReopen(period: PeriodState | null, reason: string): Result<string, DomainError> {
  if (period === null || period.month < 1 || period.month > 12) {
    return err(DomainError.notFound('accounting.period_not_found', 'El periodo no existe'));
  }
  if (period.status === 'open') {
    return err(
      DomainError.conflict(
        'accounting.period_open',
        `El periodo ${periodLabel(period.year, period.month)} está abierto`,
      ),
    );
  }
  const clean = reason.trim();
  if (clean.length < 3 || clean.length > 500) {
    return err(DomainError.validation('accounting.reason_required', 'El motivo tiene de 3 a 500 caracteres'));
  }
  return ok(clean);
}

// ─── Asientos y extornos ───────────────────────────────────────────────────

/** Código Único de Operación para los libros electrónicos: diario + correlativo del periodo. */
export function cuoOf(journalCode: string, entryNumber: number): string {
  return `${journalCode}${String(entryNumber).padStart(6, '0')}`;
}

export interface PostedEntry {
  readonly id: string;
  readonly cuo: string;
  readonly status: 'draft' | 'pending_approval' | 'posted' | 'reversed';
  readonly journalCode: string;
  readonly reversalOfId: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly lines: EntryDraft['lines'];
}

/**
 * Extorno (doc 16 §4.2): el asiento inverso, con debe y haber cambiados, en el diario del original y
 * con la misma fuente. Solo de un asiento contabilizado que no sea a su vez un extorno.
 */
export function reversalOf(
  entry: PostedEntry | null,
  date: IsoDate,
  reason: string,
): Result<EntryDraft, DomainError> {
  if (entry === null) return err(DomainError.notFound('accounting.entry_not_found', 'El asiento no existe'));
  if (entry.status === 'reversed') {
    return err(
      DomainError.conflict('accounting.entry_already_reversed', `El asiento ${entry.cuo} ya fue extornado`),
    );
  }
  if (entry.status !== 'posted') {
    return err(
      DomainError.conflict('accounting.entry_not_posted', `El asiento ${entry.cuo} no está contabilizado`),
    );
  }
  if (entry.reversalOfId !== null) {
    return err(
      DomainError.businessRule('accounting.entry_is_reversal', `El asiento ${entry.cuo} es un extorno`),
    );
  }
  const clean = reason.trim();
  if (clean.length < 3 || clean.length > 200) {
    return err(DomainError.validation('accounting.reason_required', 'El motivo tiene de 3 a 200 caracteres'));
  }
  return ok({
    journalCode: entry.journalCode,
    date,
    description: `Extorno de ${entry.cuo}: ${clean}`.slice(0, DESCRIPTION_MAX),
    sourceType: entry.sourceType ?? 'journal_entry',
    sourceId: entry.sourceId ?? entry.id,
    postingRuleId: null,
    lines: entry.lines.map((line) => ({
      ...line,
      debitCents: line.creditCents,
      creditCents: line.debitCents,
    })),
  });
}
