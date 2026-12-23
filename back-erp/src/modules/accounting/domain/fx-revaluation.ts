import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import {
  type AccountDetermination,
  type EntryDraft,
  type EntryLineDraft,
  type Party,
  toFunctional,
} from './posting';

/**
 * Diferencia de cambio de cierre (doc 16 §7): cada fin de mes las partidas monetarias en dólares
 * (bancos, cuentas por cobrar y por pagar) se llevan al tipo de cambio de cierre — activos al de
 * **compra** y pasivos al de **venta** — y la diferencia va a 776 (ganancia) o 676 (pérdida).
 * Es incremental: lo ya revaluado está en el mayor, así que correrla dos veces no duplica nada.
 */

export const FX_SOURCE_TYPE = 'fx_revaluation';
export const FX_JOURNAL = 'GEN';
export const FX_GAIN_KEY = 'fx_revaluation_gain';
export const FX_LOSS_KEY = 'fx_revaluation_loss';

/** Saldo en dólares de una cuenta monetaria (y su tercero), con signo debe − haber. */
export interface FxBalance {
  readonly accountCode: string;
  readonly accountType: string;
  readonly party: Party | null;
  readonly foreignCents: number;
  readonly penCents: number;
}

export interface FxRate {
  readonly date: IsoDate;
  readonly source: string;
  readonly buy: string;
  readonly sell: string;
}

export interface RevaluationLine {
  readonly accountCode: string;
  readonly party: Party | null;
  readonly foreignCents: number;
  readonly rate: string;
  readonly previousPenCents: number;
  readonly newPenCents: number;
  readonly differenceCents: number;
}

/** Activos al de compra; pasivos (y lo demás con saldo acreedor por naturaleza) al de venta. */
export function rateFor(accountType: string, rate: FxRate): string {
  return accountType === 'liability' ? rate.sell : rate.buy;
}

/** Las líneas con diferencia (las que ya están al tipo de cierre se omiten). */
export function planRevaluation(balances: readonly FxBalance[], rate: FxRate): RevaluationLine[] {
  return balances
    .map((balance) => {
      const applied = rateFor(balance.accountType, rate);
      const target = toFunctional(balance.foreignCents, applied);
      return {
        accountCode: balance.accountCode,
        party: balance.party,
        foreignCents: balance.foreignCents,
        rate: applied,
        previousPenCents: balance.penCents,
        newPenCents: target,
        differenceCents: target - balance.penCents,
      };
    })
    .filter((line) => line.differenceCents !== 0);
}

/** Cuenta por clave sin dimensiones: la activa en la fecha de mayor prioridad. */
export function fixedDetermination(
  key: string,
  date: IsoDate,
  determinations: readonly AccountDetermination[],
): Result<string, DomainError> {
  const [best] = determinations
    .filter(
      (d) =>
        d.key === key &&
        Object.keys(d.dimensions).length === 0 &&
        d.validFrom <= date &&
        (d.validTo === null || date <= d.validTo),
    )
    .sort((a, b) => b.priority - a.priority);
  return best === undefined
    ? err(
        DomainError.businessRule(
          'accounting.determination_missing',
          `Falta la determinación de cuenta «${key}»`,
          { key },
        ),
      )
    : ok(best.accountCode);
}

/**
 * Un asiento con una línea por cuenta y tercero (ajuste en dólares con monto 0, para que el saldo en
 * soles de la moneda extranjera quede al tipo de cierre) y la ganancia y la pérdida brutas.
 */
export function revaluationEntry(
  lines: readonly RevaluationLine[],
  accounts: { readonly gain: string; readonly loss: string },
  date: IsoDate,
  rate: FxRate,
  runId: string,
): EntryDraft | null {
  if (lines.length === 0) return null;
  const draftLines: EntryLineDraft[] = lines.map((line) => ({
    accountCode: line.accountCode,
    debitCents: Math.max(line.differenceCents, 0),
    creditCents: Math.max(-line.differenceCents, 0),
    currency: 'USD',
    foreignAmountCents: 0,
    exchangeRate: line.rate,
    party: line.party,
    document: null,
    costCenterId: null,
    description: `Saldo US$ ${(line.foreignCents / 100).toFixed(2)} al ${line.rate}`,
  }));
  const gain = lines.reduce((sum, line) => sum + Math.max(line.differenceCents, 0), 0);
  const loss = lines.reduce((sum, line) => sum + Math.max(-line.differenceCents, 0), 0);
  const result = (accountCode: string, debitCents: number, creditCents: number): EntryLineDraft => ({
    accountCode,
    debitCents,
    creditCents,
    currency: 'PEN',
    foreignAmountCents: null,
    exchangeRate: null,
    party: null,
    document: null,
    costCenterId: null,
    description: null,
  });
  if (gain > 0) draftLines.push(result(accounts.gain, 0, gain));
  if (loss > 0) draftLines.push(result(accounts.loss, loss, 0));
  return {
    journalCode: FX_JOURNAL,
    date,
    description: `Diferencia de cambio al ${date} (compra ${rate.buy}, venta ${rate.sell}; ${rate.source.toUpperCase()} del ${rate.date})`,
    sourceType: FX_SOURCE_TYPE,
    sourceId: runId,
    postingRuleId: null,
    lines: draftLines,
  };
}
