import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

/**
 * Contabilización automática (doc 16 §5, decisión 3: las reglas son configuración del contador).
 *
 * Cada documento de negocio llega como **hechos** (`PostingFacts`): tipo de evento, fecha, dimensiones
 * (tipo de comprobante, canal, categoría…), montos en soles y, si aplica, ítems con sus propias
 * dimensiones y montos. Una **regla** vigente del evento (la de mayor prioridad cuyas condiciones
 * cumple) dice qué cuentas se cargan y abonan y de qué monto sale cada línea. La cuenta es fija o se
 * **determina** por dimensiones (`AccountDetermination`) o la aporta el documento (la cuenta contable
 * de la cuenta bancaria, la de la categoría de gasto, la de destino del centro de costo).
 */

/** Eventos que se contabilizan, con sus dimensiones y montos (para validar reglas y mostrarlos). */
export const POSTING_EVENTS = {
  'sales_invoice.issued': {
    description: 'Boleta o factura de venta aceptada por SUNAT (ingreso al emitir, doc 16 §6 opción A)',
    dimensions: ['docType', 'channel', 'currency'],
    amounts: ['totalCents', 'igvCents', 'baseCents'],
    itemDimensions: ['productCategory', 'itemKind', 'igvAffectation'],
    itemAmounts: ['baseCents', 'igvCents', 'totalCents'],
  },
  'sales_credit_note.issued': {
    description: 'Nota de crédito de venta aceptada por SUNAT',
    dimensions: ['docType', 'channel', 'currency', 'reasonCode'],
    amounts: ['totalCents', 'igvCents', 'baseCents'],
    itemDimensions: ['productCategory', 'itemKind', 'igvAffectation'],
    itemAmounts: ['baseCents', 'igvCents', 'totalCents'],
  },
  'inventory.document': {
    description:
      'Documento de inventario contabilizado (salida por venta, recepción, devolución, saldo inicial, ajustes, revaloración)',
    dimensions: ['documentType', 'warehouse'],
    // Revaloración de costo: lo que subió el inventario, lo que va al costo de ventas y su total.
    amounts: ['inCostCents', 'outCostCents', 'revaluedCents', 'costOfSalesCents', 'revaluationCents'],
    itemDimensions: [],
    itemAmounts: [],
  },
  'supplier_invoice.registered': {
    description: 'Factura de proveedor registrada (y aprobada si era gasto o excepción)',
    dimensions: ['hasPurchaseOrder', 'expenseCategory', 'currency'],
    amounts: ['totalCents', 'igvCents', 'costCents'],
    itemDimensions: [],
    itemAmounts: [],
  },
  'supplier_payment.sent': {
    description: 'Pago a proveedor hecho (con la diferencia de cambio realizada si es en dólares)',
    dimensions: ['currency', 'medium'],
    amounts: ['bankCents', 'payableCents', 'fxGainCents', 'fxLossCents'],
    itemDimensions: [],
    itemAmounts: [],
  },
  'detraction.deposited': {
    description: 'Depósito de detracción conciliado con el banco',
    dimensions: ['detractionCode'],
    amounts: ['amountCents'],
    itemDimensions: [],
    itemAmounts: [],
  },
  'customs_declaration.paid': {
    description:
      'Pago de la DAM conciliado con el banco: derechos al costo, IGV e IPM y percepción como crédito',
    dimensions: ['customsOffice'],
    amounts: ['dutiesCents', 'igvCents', 'perceptionCents', 'totalCents'],
    itemDimensions: [],
    itemAmounts: [],
  },
  'psp_settlement.deposited': {
    description: 'Liquidación de Culqi depositada y conciliada con el banco',
    dimensions: ['provider', 'currency'],
    amounts: ['netCents', 'feesCents', 'feesTaxCents', 'chargebacksCents', 'receivableCents'],
    itemDimensions: [],
    itemAmounts: [],
  },
  'bank.concepts': {
    description: 'Línea del extracto conciliada con conceptos sin documento (comisión, ITF, intereses…)',
    dimensions: ['currency'],
    amounts: [],
    itemDimensions: ['matchType'],
    itemAmounts: ['amountCents'],
  },
  'pos_session.closed': {
    description: 'Turno de caja cerrado: efectivo, cobros con tarjeta o billetera, depósito y diferencia',
    dimensions: ['register', 'warehouse'],
    amounts: [
      'cashCents',
      'salesCents',
      'depositCents',
      'payInCents',
      'payOutCents',
      'overageCents',
      'shortageCents',
    ],
    itemDimensions: ['provider'],
    itemAmounts: ['amountCents'],
  },
} as const satisfies Record<
  string,
  {
    description: string;
    dimensions: readonly string[];
    amounts: readonly string[];
    itemDimensions: readonly string[];
    itemAmounts: readonly string[];
  }
>;

export type PostingEventType = keyof typeof POSTING_EVENTS;
export const POSTING_EVENT_TYPES = Object.keys(POSTING_EVENTS) as PostingEventType[];

export function isPostingEventType(value: string): value is PostingEventType {
  return Object.hasOwn(POSTING_EVENTS, value);
}

export type Dimensions = Readonly<Record<string, string | null>>;
export type Amounts = Readonly<Record<string, number>>;
export type Conditions = Readonly<Record<string, string | readonly string[]>>;

export interface Party {
  /** Tipo de documento SUNAT (1 DNI, 4 CE, 6 RUC, 7 pasaporte, 0 otros). */
  readonly docType: string;
  readonly docNumber: string;
  readonly name: string;
}

export interface SourceDocument {
  /** Tipo de comprobante SUNAT (01 factura, 03 boleta, 07 nota de crédito…). */
  readonly typeCode: string;
  readonly series: string;
  readonly number: string;
  readonly date: IsoDate;
}

export interface PostingFacts {
  readonly eventType: PostingEventType;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly date: IsoDate;
  /** Glosa base: «Boleta B001-123 · Ana Pérez». */
  readonly description: string;
  readonly dimensions: Dimensions;
  /** En soles (moneda funcional), céntimos. */
  readonly amounts: Amounts;
  readonly items: readonly { readonly dimensions: Dimensions; readonly amounts: Amounts }[];
  /** Cuentas que aporta el documento por clave de determinación (`bank`, `expense`, `destination`). */
  readonly accounts: Readonly<Record<string, string>>;
  readonly party: Party | null;
  readonly document: SourceDocument | null;
  readonly costCenterId: string | null;
  /** Documento en otra moneda: sus montos originales por fuente y el tipo de cambio usado. */
  readonly original: {
    readonly currency: string;
    readonly exchangeRate: string;
    readonly amounts: Amounts;
  } | null;
}

export type Side = 'debit' | 'credit';

export interface PostingRuleLine {
  readonly lineNumber: number;
  readonly side: Side;
  readonly accountCode: string | null;
  readonly determinationKey: string | null;
  /** `totalCents` (monto del documento) o `items.baseCents` (una línea por ítem). */
  readonly amountSource: string;
  /** Condiciones sobre las dimensiones del documento para incluir la línea. */
  readonly conditions: Conditions | null;
  readonly withCostCenter: boolean;
  readonly withParty: boolean;
}

export interface PostingRule {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly eventType: PostingEventType;
  readonly conditions: Conditions;
  readonly journalCode: string;
  /** Glosa con `{document}` para la glosa base del documento. */
  readonly descriptionTemplate: string | null;
  readonly priority: number;
  readonly isActive: boolean;
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate | null;
  readonly lines: readonly PostingRuleLine[];
}

export interface AccountDetermination {
  readonly id: string;
  readonly key: string;
  readonly dimensions: Readonly<Record<string, string>>;
  readonly accountCode: string;
  readonly priority: number;
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate | null;
}

export interface LedgerAccount {
  readonly code: string;
  readonly name: string;
  readonly isPostable: boolean;
  readonly isActive: boolean;
  readonly requiresThirdParty: boolean;
  readonly requiresCostCenter: boolean;
  /** Exige el comprobante (asientos manuales; las reglas lo traen del documento). */
  readonly requiresDocument?: boolean;
}

export interface EntryLineDraft {
  readonly accountCode: string;
  readonly debitCents: number;
  readonly creditCents: number;
  readonly currency: string;
  readonly foreignAmountCents: number | null;
  readonly exchangeRate: string | null;
  readonly party: Party | null;
  readonly document: SourceDocument | null;
  readonly costCenterId: string | null;
  readonly description: string | null;
}

export interface EntryDraft {
  readonly journalCode: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly postingRuleId: string | null;
  readonly lines: readonly EntryLineDraft[];
  /** Periodo del ejercicio de `date` si no es el de su mes (0 = apertura). */
  readonly periodMonth?: number;
}

export const DESCRIPTION_MAX = 250;

const isActiveOn = (item: { validFrom: IsoDate; validTo: IsoDate | null }, date: IsoDate): boolean =>
  item.validFrom <= date && (item.validTo === null || date <= item.validTo);

/** Toda condición se cumple: valor igual, o uno de la lista. Una dimensión nula vale `''`. */
export function conditionsMatch(conditions: Conditions | null, dimensions: Dimensions): boolean {
  if (conditions === null) return true;
  return Object.entries(conditions).every(([key, expected]) => {
    const actual = dimensions[key] ?? '';
    return typeof expected === 'string' ? actual === expected : expected.includes(actual);
  });
}

/** La regla activa y vigente del evento, de mayor prioridad, cuyas condiciones cumple el documento. */
export function selectRule(
  rules: readonly PostingRule[],
  facts: PostingFacts,
): Result<PostingRule, DomainError> {
  const candidates = rules
    .filter(
      (rule) =>
        rule.eventType === facts.eventType &&
        rule.isActive &&
        isActiveOn(rule, facts.date) &&
        conditionsMatch(rule.conditions, facts.dimensions),
    )
    .sort((a, b) => b.priority - a.priority || a.code.localeCompare(b.code));
  const [rule] = candidates;
  if (rule === undefined) {
    return err(
      DomainError.businessRule(
        'accounting.rule_missing',
        `No hay una regla de contabilización vigente para ${facts.eventType} con ${describe(facts.dimensions)}`,
        { eventType: facts.eventType, dimensions: facts.dimensions },
      ),
    );
  }
  return ok(rule);
}

/**
 * Cuenta de una clave: primero la que aporta el documento; si no, la determinación vigente cuyas
 * dimensiones coinciden todas, de mayor prioridad y, a igual prioridad, la más específica.
 */
export function determineAccount(
  key: string,
  dimensions: Dimensions,
  facts: PostingFacts,
  determinations: readonly AccountDetermination[],
): Result<string, DomainError> {
  const provided = facts.accounts[key];
  if (provided !== undefined) return ok(provided);
  const [best] = determinations
    .filter(
      (d) =>
        d.key === key &&
        isActiveOn(d, facts.date) &&
        Object.entries(d.dimensions).every(([name, value]) => (dimensions[name] ?? '') === value),
    )
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        Object.keys(b.dimensions).length - Object.keys(a.dimensions).length ||
        a.id.localeCompare(b.id),
    );
  if (best === undefined) {
    return err(
      DomainError.businessRule(
        'accounting.account_not_determined',
        `No hay una cuenta para «${key}» con ${describe(dimensions)}`,
        { key, dimensions },
      ),
    );
  }
  return ok(best.accountCode);
}

function describe(dimensions: Dimensions): string {
  const pairs = Object.entries(dimensions).filter(([, value]) => value !== null);
  return pairs.length === 0 ? 'sin dimensiones' : pairs.map(([key, value]) => `${key}=${value}`).join(', ');
}

interface Accumulated {
  accountCode: string;
  side: Side;
  cents: number;
  foreignCents: number | null;
  costCenterId: string | null;
  withParty: boolean;
}

/**
 * Arma el asiento con la regla: una línea por línea de la regla (o por ítem si el monto sale de los
 * ítems), sin montos en cero, con el lado invertido si el monto es negativo, agrupando las que van a
 * la misma cuenta, lado, centro de costo y tercero. Valida cuentas imputables y activas, tercero y
 * centro de costo cuando la cuenta los exige, y partida doble.
 */
export function applyRule(
  rule: PostingRule,
  facts: PostingFacts,
  determinations: readonly AccountDetermination[],
  accounts: ReadonlyMap<string, LedgerAccount>,
): Result<EntryDraft, DomainError> {
  const accumulated = new Map<string, Accumulated>();
  const add = (line: PostingRuleLine, accountCode: string, amount: number, foreign: number | null): void => {
    if (amount === 0) return;
    const side: Side = amount > 0 ? line.side : line.side === 'debit' ? 'credit' : 'debit';
    const costCenterId = line.withCostCenter ? facts.costCenterId : null;
    const key = [accountCode, side, costCenterId ?? '', line.withParty ? 'p' : ''].join('|');
    const current = accumulated.get(key);
    const foreignCents = foreign === null ? null : Math.abs(foreign);
    if (current === undefined) {
      accumulated.set(key, {
        accountCode,
        side,
        cents: Math.abs(amount),
        foreignCents,
        costCenterId,
        withParty: line.withParty,
      });
    } else {
      current.cents += Math.abs(amount);
      current.foreignCents =
        current.foreignCents === null || foreignCents === null ? null : current.foreignCents + foreignCents;
    }
  };

  for (const line of [...rule.lines].sort((a, b) => a.lineNumber - b.lineNumber)) {
    if (!conditionsMatch(line.conditions, facts.dimensions)) continue;
    if (line.amountSource.startsWith('items.')) {
      const field = line.amountSource.slice('items.'.length);
      for (const item of facts.items) {
        const amount = item.amounts[field] ?? 0;
        if (amount === 0) continue;
        const account = accountOf(line, { ...facts.dimensions, ...item.dimensions }, facts, determinations);
        if (!account.ok) return account;
        add(line, account.value, amount, null);
      }
      continue;
    }
    const amount = facts.amounts[line.amountSource] ?? 0;
    if (amount === 0) continue;
    const account = accountOf(line, facts.dimensions, facts, determinations);
    if (!account.ok) return account;
    add(line, account.value, amount, facts.original?.amounts[line.amountSource] ?? null);
  }

  const lines: EntryLineDraft[] = [];
  let debit = 0;
  let credit = 0;
  for (const entry of accumulated.values()) {
    const account = accounts.get(entry.accountCode);
    if (account === undefined) {
      return err(
        DomainError.businessRule('accounting.account_not_found', `La cuenta ${entry.accountCode} no existe`, {
          accountCode: entry.accountCode,
        }),
      );
    }
    if (!account.isPostable || !account.isActive) {
      return err(
        DomainError.businessRule(
          'accounting.account_not_postable',
          `La cuenta ${entry.accountCode} no recibe asientos (no es imputable o está inactiva)`,
          { accountCode: entry.accountCode },
        ),
      );
    }
    if (account.requiresCostCenter && entry.costCenterId === null) {
      return err(
        DomainError.businessRule(
          'accounting.cost_center_required',
          `La cuenta ${entry.accountCode} exige centro de costo y el documento no lo tiene`,
          { accountCode: entry.accountCode },
        ),
      );
    }
    const withParty = entry.withParty || account.requiresThirdParty;
    if (account.requiresThirdParty && facts.party === null) {
      return err(
        DomainError.businessRule(
          'accounting.third_party_required',
          `La cuenta ${entry.accountCode} exige tercero y el documento no lo tiene`,
          { accountCode: entry.accountCode },
        ),
      );
    }
    const isForeign = entry.foreignCents !== null && facts.original !== null;
    lines.push({
      accountCode: entry.accountCode,
      debitCents: entry.side === 'debit' ? entry.cents : 0,
      creditCents: entry.side === 'credit' ? entry.cents : 0,
      currency: isForeign ? facts.original!.currency : 'PEN',
      foreignAmountCents: isForeign ? entry.foreignCents : null,
      exchangeRate: isForeign ? facts.original!.exchangeRate : null,
      party: withParty ? facts.party : null,
      document: withParty ? facts.document : null,
      costCenterId: entry.costCenterId,
      description: null,
    });
    if (entry.side === 'debit') debit += entry.cents;
    else credit += entry.cents;
  }

  if (debit === 0) {
    return err(
      DomainError.businessRule(
        'accounting.nothing_to_post',
        'La regla no produce montos para este documento',
        {
          rule: rule.code,
        },
      ),
    );
  }
  if (debit !== credit) {
    return err(
      DomainError.businessRule(
        'accounting.unbalanced',
        `La regla ${rule.code} no cuadra: debe ${debit}, haber ${credit} (céntimos)`,
        { rule: rule.code, debitCents: debit, creditCents: credit },
      ),
    );
  }
  const description = (rule.descriptionTemplate ?? '{document}').replaceAll('{document}', facts.description);
  return ok({
    journalCode: rule.journalCode,
    date: facts.date,
    description: description.slice(0, DESCRIPTION_MAX),
    sourceType: facts.sourceType,
    sourceId: facts.sourceId,
    postingRuleId: rule.id,
    lines: [...lines.filter((l) => l.debitCents > 0), ...lines.filter((l) => l.creditCents > 0)],
  });
}

function accountOf(
  line: PostingRuleLine,
  dimensions: Dimensions,
  facts: PostingFacts,
  determinations: readonly AccountDetermination[],
): Result<string, DomainError> {
  if (line.accountCode !== null) return ok(line.accountCode);
  return determineAccount(line.determinationKey!, dimensions, facts, determinations);
}

/** Regla + determinaciones + cuentas → asiento listo para numerar. */
export function postingFor(
  facts: PostingFacts,
  rules: readonly PostingRule[],
  determinations: readonly AccountDetermination[],
  accounts: ReadonlyMap<string, LedgerAccount>,
): Result<EntryDraft, DomainError> {
  const rule = selectRule(rules, facts);
  if (!rule.ok) return rule;
  return applyRule(rule.value, facts, determinations, accounts);
}

/**
 * Reparte `total` según los pesos por resto mayor (la suma da exactamente `total`). Sirve para pasar
 * a soles las líneas de un documento en otra moneda sin que el asiento deje de cuadrar.
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((acc, w) => acc + w, 0);
  if (sum === 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const floors = raw.map((value) => Math.floor(value));
  let rest = total - floors.reduce((acc, value) => acc + value, 0);
  const order = raw.map((value, index) => ({ index, fraction: value - Math.floor(value) }));
  order.sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of order) {
    if (rest <= 0) break;
    floors[index]! += 1;
    rest -= 1;
  }
  return floors;
}

/** Céntimos en moneda extranjera × tipo de cambio, redondeado al céntimo (mitad hacia arriba). */
export function toFunctional(cents: number, exchangeRate: string): number {
  const [whole = '0', decimals = ''] = exchangeRate.split('.');
  const scale = 10 ** 6;
  const rate = BigInt(whole) * BigInt(scale) + BigInt((decimals + '000000').slice(0, 6));
  const product = BigInt(Math.abs(cents)) * rate;
  const rounded = (product + BigInt(scale / 2)) / BigInt(scale);
  return Number(rounded) * Math.sign(cents);
}
