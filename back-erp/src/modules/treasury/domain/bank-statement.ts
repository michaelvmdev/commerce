import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

/**
 * Extracto bancario y conciliación (doc 14 §8.3 y §8.5, doc 15 §8.3, doc 16 §9.1 paso 3).
 *
 * El extracto se importa por cuenta y en orden: su periodo empieza después del último importado y su
 * saldo inicial es el saldo final de ese. Cuadra (inicial + movimientos = final) y no cambia después.
 * Cada línea se concilia una vez, con una o varias partidas que suman exactamente su monto: pagos a
 * proveedores, liquidaciones de Culqi, depósitos de detracciones, o conceptos sin documento
 * (comisión, ITF, intereses, transferencia entre cuentas propias, otro).
 */

export const STATEMENT_LIMITS = {
  lines: 2000,
  description: 250,
  reference: 80,
  externalId: 80,
  note: 250,
  matchesPerLine: 20,
  /** Un monto de línea no pasa de S/ 10 000 millones. */
  amountCents: 1_000_000_000_000,
} as const;

export const MATCH_TYPES = [
  'supplier_payment',
  'psp_settlement',
  'detraction',
  'customs_declaration',
  'bank_fee',
  'itf',
  'interest',
  'internal_transfer',
  'other',
] as const;
export type MatchType = (typeof MATCH_TYPES)[number];

export type EntityMatchType = Extract<
  MatchType,
  'supplier_payment' | 'psp_settlement' | 'detraction' | 'customs_declaration'
>;

export const ENTITY_MATCH_TYPES: readonly EntityMatchType[] = [
  'supplier_payment',
  'psp_settlement',
  'detraction',
  'customs_declaration',
];

const ENTITY_TYPES: ReadonlySet<MatchType> = new Set(ENTITY_MATCH_TYPES);

/** Signo que debe tener la partida: −1 egreso, +1 ingreso, 0 cualquiera. */
const SIGN: Record<MatchType, -1 | 0 | 1> = {
  supplier_payment: -1,
  detraction: -1,
  customs_declaration: -1,
  bank_fee: -1,
  itf: -1,
  psp_settlement: 1,
  interest: 1,
  internal_transfer: 0,
  other: 0,
};

const NOTE_REQUIRED: ReadonlySet<MatchType> = new Set(['internal_transfer', 'other']);

/** Días después de la fecha del documento en que se espera ver el movimiento en el banco. */
export const AUTO_MATCH_WINDOW_DAYS: Record<EntityMatchType, number> = {
  supplier_payment: 5,
  detraction: 5,
  customs_declaration: 5,
  psp_settlement: 10,
};

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isRealDate = (value: string): boolean =>
  ISO_DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export const daysBetween = (from: IsoDate, to: IsoDate): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const isAmount = (value: number, allowZero: boolean) =>
  Number.isSafeInteger(value) &&
  Math.abs(value) <= STATEMENT_LIMITS.amountCents &&
  (allowZero || value !== 0);

// ─── Extracto ───────────────────────────────────────────────────────────────

export interface StatementAccount {
  readonly id: string;
  readonly currency: string;
  readonly isActive: boolean;
}

export interface StatementLineInput {
  readonly date: string;
  readonly description: string;
  readonly reference: string | null;
  /** Con signo: + abono (ingreso), − cargo (egreso). */
  readonly amountCents: number;
  /** Saldo después de la línea, si el banco lo informa. */
  readonly balanceCents: number | null;
  readonly externalId: string | null;
}

export interface StatementInput {
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly openingBalanceCents: number;
  readonly closingBalanceCents: number;
  readonly lines: readonly StatementLineInput[];
}

export interface PreviousStatement {
  readonly periodTo: IsoDate;
  readonly closingBalanceCents: number;
}

export interface StatementLine {
  readonly id: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly reference: string | null;
  readonly amountCents: number;
  readonly balanceCents: number | null;
  readonly externalId: string | null;
}

export interface NewStatement {
  readonly id: string;
  readonly accountId: string;
  readonly periodFrom: IsoDate;
  readonly periodTo: IsoDate;
  readonly openingBalanceCents: number;
  readonly closingBalanceCents: number;
  readonly importedBy: string;
  readonly importedAt: Date;
  readonly lines: readonly StatementLine[];
}

export interface StatementContext {
  readonly id: string;
  readonly account: StatementAccount;
  /** El último extracto importado de la cuenta (el de periodo más reciente). */
  readonly previous: PreviousStatement | null;
  readonly today: IsoDate;
  readonly importedBy: string;
  readonly now: Date;
  readonly nextId: () => string;
}

const clean = (text: string | null, max: number): string | null => {
  const value = text?.trim().replace(/\s+/g, ' ') ?? '';
  return value === '' ? null : value.slice(0, max);
};

export function buildStatement(
  input: StatementInput,
  context: StatementContext,
): Result<NewStatement, DomainError> {
  if (!context.account.isActive) {
    return invalid('treasury.bank_account_inactive', 'La cuenta bancaria está desactivada');
  }
  const { periodFrom, periodTo } = input;
  if (!isRealDate(periodFrom) || !isRealDate(periodTo) || periodFrom > periodTo) {
    return invalid('treasury.invalid_statement_period', 'El periodo del extracto no es válido');
  }
  if (periodTo > context.today) {
    return invalid('treasury.invalid_statement_period', 'El extracto no puede terminar en el futuro');
  }
  if (!isAmount(input.openingBalanceCents, true) || !isAmount(input.closingBalanceCents, true)) {
    return invalid('treasury.invalid_statement_balance', 'Los saldos del extracto no son válidos');
  }
  if (input.lines.length > STATEMENT_LIMITS.lines) {
    return invalid(
      'treasury.too_many_lines',
      `Un extracto tiene como máximo ${STATEMENT_LIMITS.lines} líneas`,
    );
  }
  if (context.previous !== null) {
    if (periodFrom <= context.previous.periodTo) {
      return err(
        DomainError.conflict(
          'treasury.statement_overlap',
          `Ya hay un extracto de la cuenta hasta el ${context.previous.periodTo}: el nuevo debe empezar después`,
        ),
      );
    }
    if (input.openingBalanceCents !== context.previous.closingBalanceCents) {
      return invalid(
        'treasury.statement_opening_mismatch',
        'El saldo inicial no es el saldo final del extracto anterior',
        {
          expectedCents: context.previous.closingBalanceCents,
          openingBalanceCents: input.openingBalanceCents,
        },
      );
    }
  }

  const lines: StatementLine[] = [];
  const externalIds = new Set<string>();
  let balance = input.openingBalanceCents;
  for (const [index, line] of input.lines.entries()) {
    const number = index + 1;
    const lineError = (code: string, message: string) =>
      invalid(code, `Línea ${number}: ${message}`, { line: number });
    if (!isRealDate(line.date) || line.date < periodFrom || line.date > periodTo) {
      return lineError('treasury.invalid_statement_line', 'la fecha debe estar dentro del periodo');
    }
    const description = clean(line.description, STATEMENT_LIMITS.description);
    if (description === null) return lineError('treasury.invalid_statement_line', 'falta la descripción');
    if (!isAmount(line.amountCents, false)) {
      return lineError('treasury.invalid_statement_line', 'el monto debe ser un entero distinto de cero');
    }
    const externalId = clean(line.externalId, STATEMENT_LIMITS.externalId);
    if (externalId !== null) {
      if (externalIds.has(externalId)) {
        return lineError('treasury.invalid_statement_line', `el identificador ${externalId} está repetido`);
      }
      externalIds.add(externalId);
    }
    balance += line.amountCents;
    if (line.balanceCents !== null && line.balanceCents !== balance) {
      return invalid(
        'treasury.statement_balance_mismatch',
        `Línea ${number}: el saldo informado no cuadra con los movimientos`,
        { line: number, expectedCents: balance, balanceCents: line.balanceCents },
      );
    }
    lines.push({
      id: context.nextId(),
      date: line.date,
      description,
      reference: clean(line.reference, STATEMENT_LIMITS.reference),
      amountCents: line.amountCents,
      balanceCents: line.balanceCents,
      externalId,
    });
  }
  if (balance !== input.closingBalanceCents) {
    return invalid('treasury.statement_unbalanced', 'Saldo inicial + movimientos no da el saldo final', {
      expectedCents: balance,
      closingBalanceCents: input.closingBalanceCents,
    });
  }

  return ok({
    id: context.id,
    accountId: context.account.id,
    periodFrom,
    periodTo,
    openingBalanceCents: input.openingBalanceCents,
    closingBalanceCents: input.closingBalanceCents,
    importedBy: context.importedBy,
    importedAt: context.now,
    lines,
  });
}

// ─── Conciliación ───────────────────────────────────────────────────────────

/** Una línea del extracto con su cuenta, tal como está guardada. */
export interface LineState {
  readonly id: string;
  readonly statementId: string;
  readonly accountId: string;
  readonly currency: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly reference: string | null;
  readonly amountCents: number;
  readonly status: 'unreconciled' | 'reconciled' | 'ignored';
}

/** Un documento que puede aparecer en el banco, leído de su módulo. */
export interface ReconcilableEntity {
  readonly type: EntityMatchType;
  readonly id: string;
  /** `PG-000001`, id de la liquidación de Culqi o factura de la detracción. */
  readonly label: string;
  readonly status: string;
  /** Solo los pagos salen de una cuenta concreta; liquidaciones y detracciones, de la moneda. */
  readonly accountId: string | null;
  readonly currency: string;
  /** Sin signo: el signo lo da el tipo. */
  readonly amountCents: number;
  /** Comisión del banco registrada con el pago (puede venir en la misma línea). */
  readonly feeCents: number;
  /** Fecha del pago, del depósito (o de la liquidación si aún no se depositó) o del depósito de la detracción. */
  readonly date: IsoDate | null;
  /** Número de operación, referencia del depósito o constancia: se buscan en el texto de la línea. */
  readonly keys: readonly string[];
  readonly reconciled: boolean;
}

export interface MatchInput {
  readonly type: string;
  readonly entityId: string | null;
  readonly amountCents: number;
  readonly note: string | null;
}

export interface ReconciliationMatch {
  readonly type: MatchType;
  readonly entityId: string | null;
  readonly amountCents: number;
  readonly note: string | null;
}

export const entityKey = (type: string, id: string) => `${type}:${id}`;

const signedAmount = (entity: ReconcilableEntity) => SIGN[entity.type] * entity.amountCents;

/** El documento ya está hecho (pagado, liquidado sin excepciones, depositado) y puede verse en el banco. */
export function isReady(entity: ReconcilableEntity): boolean {
  switch (entity.type) {
    case 'supplier_payment':
      return entity.status === 'sent';
    case 'psp_settlement':
      return entity.status === 'matched' || entity.status === 'deposited';
    case 'detraction':
      return entity.status === 'deposited';
    case 'customs_declaration':
      return entity.status === 'paid';
  }
}

/**
 * Puede estar en una línea de esta cuenta: misma cuenta (pagos y DAM) o misma moneda; detracciones,
 * en soles.
 */
export function fitsAccount(
  entity: ReconcilableEntity,
  line: Pick<LineState, 'accountId' | 'currency'>,
): boolean {
  if (entity.currency !== line.currency) return false;
  const ownAccount = entity.type === 'supplier_payment' || entity.type === 'customs_declaration';
  return !ownAccount || entity.accountId === line.accountId;
}

export function planReconciliation(
  line: LineState,
  inputs: readonly MatchInput[],
  entities: ReadonlyMap<string, ReconcilableEntity>,
): Result<ReconciliationMatch[], DomainError> {
  if (line.status !== 'unreconciled') {
    return err(DomainError.conflict('treasury.line_already_reconciled', 'La línea ya está conciliada'));
  }
  if (inputs.length === 0 || inputs.length > STATEMENT_LIMITS.matchesPerLine) {
    return invalid(
      'treasury.invalid_reconciliation',
      `Indica de 1 a ${STATEMENT_LIMITS.matchesPerLine} partidas para la línea`,
    );
  }
  const matches: ReconciliationMatch[] = [];
  const used = new Set<string>();
  for (const input of inputs) {
    if (!(MATCH_TYPES as readonly string[]).includes(input.type)) {
      return invalid('treasury.invalid_reconciliation', `Tipo de partida desconocido: ${input.type}`);
    }
    const type = input.type as MatchType;
    const note = clean(input.note, STATEMENT_LIMITS.note);
    if (!isAmount(input.amountCents, false)) {
      return invalid(
        'treasury.invalid_reconciliation',
        'Cada partida tiene un monto entero distinto de cero',
      );
    }
    if (Math.sign(input.amountCents) !== Math.sign(line.amountCents)) {
      return invalid('treasury.invalid_reconciliation', 'Cada partida tiene el signo de la línea');
    }
    const sign = SIGN[type];
    if (sign !== 0 && Math.sign(input.amountCents) !== sign) {
      return invalid(
        'treasury.invalid_reconciliation',
        `Una partida ${type} es ${sign < 0 ? 'un cargo' : 'un abono'}`,
      );
    }
    if (NOTE_REQUIRED.has(type) && (note === null || note.length < 3)) {
      return invalid('treasury.reconciliation_note_required', `Una partida ${type} necesita una nota`);
    }
    if (!ENTITY_TYPES.has(type)) {
      if (input.entityId !== null) {
        return invalid('treasury.invalid_reconciliation', `Una partida ${type} no lleva documento`);
      }
      matches.push({ type, entityId: null, amountCents: input.amountCents, note });
      continue;
    }
    if (input.entityId === null) {
      return invalid('treasury.invalid_reconciliation', `Una partida ${type} necesita el documento`);
    }
    const key = entityKey(type, input.entityId);
    const entity = entities.get(key);
    if (entity === undefined) {
      return err(
        DomainError.notFound('treasury.reconciliation_entity_not_found', `No existe el documento ${key}`),
      );
    }
    if (used.has(key)) {
      return invalid('treasury.invalid_reconciliation', `${entity.label} está dos veces en la línea`);
    }
    used.add(key);
    if (entity.reconciled) {
      return err(
        DomainError.conflict(
          'treasury.entity_already_reconciled',
          `${entity.label} ya está conciliado con otra línea`,
        ),
      );
    }
    if (!isReady(entity)) {
      return invalid(
        'treasury.entity_not_ready',
        `${entity.label} todavía no puede verse en el banco (${entity.status})`,
      );
    }
    if (!fitsAccount(entity, line)) {
      return invalid('treasury.entity_account_mismatch', `${entity.label} no es de esta cuenta o moneda`);
    }
    if (input.amountCents !== signedAmount(entity)) {
      return invalid('treasury.entity_amount_mismatch', `El monto de ${entity.label} no coincide`, {
        expectedCents: signedAmount(entity),
        amountCents: input.amountCents,
      });
    }
    matches.push({ type, entityId: entity.id, amountCents: input.amountCents, note });
  }
  const total = matches.reduce((sum, match) => sum + match.amountCents, 0);
  if (total !== line.amountCents) {
    return invalid('treasury.reconciliation_amount_mismatch', 'Las partidas no suman el monto de la línea', {
      lineAmountCents: line.amountCents,
      matchedCents: total,
    });
  }
  return ok(matches);
}

// ─── Cruce automático y sugerencias ─────────────────────────────────────────

const normalize = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Alguna clave del documento (de 4 caracteres o más) aparece en la referencia o la descripción. */
export function mentions(
  line: Pick<LineState, 'description' | 'reference'>,
  entity: ReconcilableEntity,
): boolean {
  const text = normalize(`${line.reference ?? ''} ${line.description}`);
  return entity.keys.some((key) => {
    const value = normalize(key);
    return value.length >= 4 && text.includes(value);
  });
}

const inWindow = (line: LineState, entity: ReconcilableEntity) => {
  if (entity.date === null) return false;
  const days = daysBetween(entity.date, line.date);
  return days >= 0 && days <= AUTO_MATCH_WINDOW_DAYS[entity.type];
};

const eligible = (line: LineState, entity: ReconcilableEntity) =>
  !entity.reconciled &&
  isReady(entity) &&
  fitsAccount(entity, line) &&
  Math.sign(line.amountCents) === SIGN[entity.type];

/** Partidas de una línea con su documento (y la comisión del pago, si el banco la cobró en la misma línea). */
function matchesFor(line: LineState, entity: ReconcilableEntity): ReconciliationMatch[] | null {
  const amount = signedAmount(entity);
  if (amount === line.amountCents)
    return [{ type: entity.type, entityId: entity.id, amountCents: amount, note: null }];
  if (
    entity.type === 'supplier_payment' &&
    entity.feeCents > 0 &&
    amount - entity.feeCents === line.amountCents
  ) {
    return [
      { type: entity.type, entityId: entity.id, amountCents: amount, note: null },
      {
        type: 'bank_fee',
        entityId: null,
        amountCents: -entity.feeCents,
        note: `Comisión de ${entity.label}`,
      },
    ];
  }
  return null;
}

export interface AutoMatch {
  readonly lineId: string;
  readonly matches: ReconciliationMatch[];
}

/**
 * Cruce automático, solo cuando no hay dudas:
 * 1. la línea menciona el número de operación, la referencia o la constancia del documento y el
 *    monto coincide (o coincide con la comisión del pago incluida);
 * 2. si no, monto exacto dentro de la ventana de días del tipo, cuando hay un solo documento posible
 *    para la línea y una sola línea posible para el documento.
 * Lo demás queda para conciliar a mano con las sugerencias.
 */
export function autoMatch(lines: readonly LineState[], entities: readonly ReconcilableEntity[]): AutoMatch[] {
  const pending = [...lines]
    .filter((line) => line.status === 'unreconciled')
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const used = new Set<string>();
  const done = new Set<string>();
  const result: AutoMatch[] = [];
  const take = (line: LineState, entity: ReconcilableEntity, matches: ReconciliationMatch[]) => {
    used.add(entityKey(entity.type, entity.id));
    done.add(line.id);
    result.push({ lineId: line.id, matches });
  };
  const free = (line: LineState) =>
    entities.filter((entity) => !used.has(entityKey(entity.type, entity.id)) && eligible(line, entity));

  for (const line of pending) {
    const keyed = free(line)
      .filter((entity) => mentions(line, entity))
      .map((entity) => ({ entity, matches: matchesFor(line, entity) }))
      .filter((option) => option.matches !== null);
    if (keyed.length === 1) take(line, keyed[0]!.entity, keyed[0]!.matches!);
  }

  const exact = (line: LineState, entity: ReconcilableEntity) =>
    signedAmount(entity) === line.amountCents && inWindow(line, entity);
  for (const line of pending) {
    if (done.has(line.id)) continue;
    const options = free(line).filter((entity) => exact(line, entity));
    if (options.length !== 1) continue;
    const entity = options[0]!;
    const rivals = pending.filter(
      (other) => !done.has(other.id) && other.id !== line.id && exact(other, entity),
    );
    if (rivals.length === 0) take(line, entity, matchesFor(line, entity)!);
  }
  return result;
}

export interface Candidate {
  readonly entity: ReconcilableEntity;
  readonly exactAmount: boolean;
  readonly mentioned: boolean;
  /** Días entre el documento y la línea (negativo si la línea es anterior). */
  readonly daysApart: number | null;
}

/** Documentos posibles para conciliar una línea a mano: primero el monto exacto y los mencionados, luego los más cercanos. */
export function rankCandidates(
  line: LineState,
  entities: readonly ReconcilableEntity[],
  limit = 20,
): Candidate[] {
  return entities
    .filter((entity) => eligible(line, entity))
    .map((entity) => ({
      entity,
      exactAmount: matchesFor(line, entity) !== null,
      mentioned: mentions(line, entity),
      daysApart: entity.date === null ? null : daysBetween(entity.date, line.date),
    }))
    .sort(
      (a, b) =>
        Number(b.exactAmount) - Number(a.exactAmount) ||
        Number(b.mentioned) - Number(a.mentioned) ||
        Math.abs(a.daysApart ?? 999) - Math.abs(b.daysApart ?? 999) ||
        a.entity.label.localeCompare(b.entity.label),
    )
    .slice(0, limit);
}
