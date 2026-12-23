import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

/**
 * Lista de verificación del cierre mensual (doc 16 §9.1 y §12), calculada con el estado actual. Lo
 * **bloqueante** impide cerrar; las **advertencias** se pueden aceptar con una explicación, que queda
 * con el cierre en `closing_checklist_items`.
 */

export type ChecklistCode =
  | 'pending_postings'
  | 'manual_entries'
  | 'fx_revaluation'
  | 'daily_sales_closings'
  | 'bank_reconciliation'
  | 'inventory_ledger'
  | 'bridge_accounts';

export type ChecklistStatus = 'ok' | 'failed' | 'not_applicable';

export interface ChecklistItem {
  readonly code: ChecklistCode;
  readonly title: string;
  readonly blocking: boolean;
  readonly status: ChecklistStatus;
  readonly detail: string;
}

export interface BankCoverage {
  readonly label: string;
  readonly coveredTo: IsoDate | null;
  readonly unreconciledLines: number;
}

export interface ClosingFacts {
  readonly periodEnd: IsoDate;
  /** Documentos con error y en espera (comprobantes sin respuesta de SUNAT, conciliaciones…). */
  readonly pendingPostings: number;
  readonly manualEntries: number;
  /** Líneas por revaluar al tipo de cierre; `rateMissing` si hay saldos en dólares y no hay tipo. */
  readonly fx: { readonly usdBalances: number; readonly pendingLines: number; readonly rateMissing: boolean };
  /** Días del mes con ventas o cierre diario que no están cerrados. */
  readonly openSalesDays: readonly IsoDate[];
  readonly salesDays: number;
  readonly bankAccounts: readonly BankCoverage[];
  /** Saldo de la cuenta 20 y valorización del inventario al fin del mes. */
  readonly inventory: { readonly ledgerCents: number; readonly valuationCents: number };
  readonly bridgeAccounts: readonly { readonly code: string; readonly balanceCents: number }[];
}

/** Diferencia aceptable entre la cuenta 20 y la valorización (redondeos por movimiento). */
export const INVENTORY_TOLERANCE_CENTS = 100;
export const CLOSING_NOTES_MIN = 10;

const soles = (cents: number) => `S/ ${(cents / 100).toFixed(2)}`;

export function evaluateChecklist(facts: ClosingFacts): ChecklistItem[] {
  const item = (
    code: ChecklistCode,
    title: string,
    blocking: boolean,
    status: ChecklistStatus,
    detail: string,
  ): ChecklistItem => ({ code, title, blocking, status, detail });

  const fx = facts.fx;
  const banksBehind = facts.bankAccounts.filter(
    (bank) => bank.coveredTo === null || bank.coveredTo < facts.periodEnd || bank.unreconciledLines > 0,
  );
  const inventoryDiff = facts.inventory.ledgerCents - facts.inventory.valuationCents;
  const bridges = facts.bridgeAccounts.filter((bridge) => bridge.balanceCents !== 0);

  return [
    item(
      'pending_postings',
      'Documentos contabilizados (sin errores ni en espera)',
      true,
      facts.pendingPostings === 0 ? 'ok' : 'failed',
      facts.pendingPostings === 0
        ? 'Todo contabilizado'
        : `${facts.pendingPostings} documento(s) con error o en espera`,
    ),
    item(
      'manual_entries',
      'Asientos manuales del mes contabilizados o anulados',
      true,
      facts.manualEntries === 0 ? 'ok' : 'failed',
      facts.manualEntries === 0
        ? 'Ninguno pendiente'
        : `${facts.manualEntries} asiento(s) manual(es) en borrador, por aprobar o sin contabilizar`,
    ),
    item(
      'fx_revaluation',
      'Diferencia de cambio de cierre',
      true,
      fx.usdBalances === 0 ? 'not_applicable' : fx.rateMissing || fx.pendingLines > 0 ? 'failed' : 'ok',
      fx.usdBalances === 0
        ? 'Sin saldos en dólares'
        : fx.rateMissing
          ? 'Falta el tipo de cambio de cierre'
          : fx.pendingLines > 0
            ? `${fx.pendingLines} saldo(s) por revaluar: corra la revaluación del mes`
            : 'Saldos en dólares al tipo de cierre',
    ),
    item(
      'daily_sales_closings',
      'Cierres diarios de ventas cerrados',
      false,
      facts.salesDays === 0 && facts.openSalesDays.length === 0
        ? 'not_applicable'
        : facts.openSalesDays.length === 0
          ? 'ok'
          : 'failed',
      facts.openSalesDays.length === 0
        ? facts.salesDays === 0
          ? 'Sin ventas en el mes'
          : 'Todos los días cerrados'
        : `${facts.openSalesDays.length} día(s) sin cerrar: ${facts.openSalesDays.slice(0, 5).join(', ')}${facts.openSalesDays.length > 5 ? '…' : ''}`,
    ),
    item(
      'bank_reconciliation',
      'Conciliaciones bancarias al día',
      false,
      facts.bankAccounts.length === 0 ? 'not_applicable' : banksBehind.length === 0 ? 'ok' : 'failed',
      facts.bankAccounts.length === 0
        ? 'Sin cuentas bancarias activas'
        : banksBehind.length === 0
          ? 'Extractos hasta fin de mes y todo conciliado'
          : banksBehind
              .slice(0, 5)
              .map((bank) =>
                bank.coveredTo === null || bank.coveredTo < facts.periodEnd
                  ? `${bank.label}: extracto hasta ${bank.coveredTo ?? '—'}`
                  : `${bank.label}: ${bank.unreconciledLines} línea(s) sin conciliar`,
              )
              .join('; '),
    ),
    item(
      'inventory_ledger',
      'Cuenta 20 = valorización del inventario',
      false,
      facts.inventory.ledgerCents === 0 && facts.inventory.valuationCents === 0
        ? 'not_applicable'
        : Math.abs(inventoryDiff) <= INVENTORY_TOLERANCE_CENTS
          ? 'ok'
          : 'failed',
      `Mayor ${soles(facts.inventory.ledgerCents)}, valorización ${soles(facts.inventory.valuationCents)}` +
        (inventoryDiff === 0 ? '' : ` (diferencia ${soles(inventoryDiff)})`),
    ),
    item(
      'bridge_accounts',
      'Cuentas puente en cero',
      false,
      facts.bridgeAccounts.length === 0 ? 'not_applicable' : bridges.length === 0 ? 'ok' : 'failed',
      bridges.length === 0
        ? 'Sin saldo'
        : bridges.map((bridge) => `${bridge.code}: ${soles(bridge.balanceCents)}`).join('; '),
    ),
  ];
}

/**
 * Se cierra sin bloqueantes pendientes; las advertencias se aceptan con una explicación de al menos
 * 10 caracteres.
 */
export function checkChecklist(
  items: readonly ChecklistItem[],
  notes: string | null,
): Result<void, DomainError> {
  const failed = items.filter((item) => item.status === 'failed');
  const blocking = failed.filter((item) => item.blocking);
  if (blocking.length > 0) {
    return err(
      DomainError.businessRule(
        'accounting.period_has_pending',
        'Hay pendientes que impiden cerrar el periodo',
        {
          pending: blocking.length,
          items: blocking.map(({ code, detail }) => ({ code, detail })),
        },
      ),
    );
  }
  const warnings = failed.filter((item) => !item.blocking);
  if (warnings.length > 0 && (notes?.trim().length ?? 0) < CLOSING_NOTES_MIN) {
    return err(
      DomainError.validation(
        'accounting.closing_notes_required',
        `Hay advertencias: explique por qué se cierra igual (al menos ${CLOSING_NOTES_MIN} caracteres)`,
        { items: warnings.map(({ code, detail }) => ({ code, detail })) },
      ),
    );
  }
  return ok(undefined);
}
