import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type StaffRef } from '../../inventory/domain/inventory-document';
import { type CreditInput, type PspProvider, PspReceivable } from './psp-receivable';

/** Qué trae cada fila del reporte de liquidación. */
export const SETTLEMENT_ITEM_KINDS = ['charge', 'refund', 'chargeback'] as const;
export type SettlementItemKind = (typeof SETTLEMENT_ITEM_KINDS)[number];

export type SettlementStatus = 'matched' | 'exception' | 'deposited';

export const SETTLEMENT_LIMITS = { items: 2000, externalId: 80, reference: 80 } as const;

export interface SettlementItem {
  readonly id: string;
  readonly kind: SettlementItemKind;
  readonly chargeId: string;
  /** Monto bruto del cargo, del reembolso o del contracargo (siempre positivo). */
  readonly amountCents: number;
  /** Comisión de la pasarela (sin IGV) y su IGV: solo en cargos. */
  readonly feeCents: number;
  readonly feeTaxCents: number;
  readonly receivableId: string | null;
  readonly matched: boolean;
  /** Por qué no se pudo cruzar con la cuenta por cobrar (null si cruzó). */
  readonly exception: string | null;
}

export interface SettlementTotals {
  readonly grossCents: number;
  readonly feesCents: number;
  readonly feesTaxCents: number;
  readonly refundsCents: number;
  readonly chargebacksCents: number;
  /** Bruto − comisiones − IGV de comisiones − reembolsos − contracargos: lo que se deposita. */
  readonly netCents: number;
}

export interface PspSettlementProps extends SettlementTotals {
  readonly id: string;
  readonly provider: PspProvider;
  /** Id de la liquidación en el reporte de la pasarela. */
  readonly externalId: string;
  readonly settlementDate: IsoDate;
  readonly currency: string;
  readonly status: SettlementStatus;
  readonly depositedAt: Date | null;
  readonly depositReference: string | null;
  readonly createdBy: StaffRef | null;
  readonly items: readonly SettlementItem[];
  readonly createdAt: Date;
  readonly version: number;
}

export interface SettlementInput {
  readonly provider: PspProvider;
  readonly externalId: string;
  readonly settlementDate: IsoDate;
  readonly currency: string;
  /** Neto que declara el reporte: debe cuadrar con las filas. */
  readonly declaredNetCents: number;
  readonly items: readonly {
    readonly kind: SettlementItemKind;
    readonly chargeId: string;
    readonly amountCents: number;
    readonly feeCents: number;
    readonly feeTaxCents: number;
  }[];
}

/** Cuentas por cobrar que tocó un cruce (para guardarlas en la misma transacción). */
export interface MatchOutcome {
  readonly touched: readonly PspReceivable[];
  readonly credits: readonly { readonly receivableId: string; readonly credit: CreditInput }[];
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const isCents = (value: number) => Number.isInteger(value) && value >= 0;

/** Primero los cargos y luego lo que se descuenta de ellos (pueden venir en la misma liquidación). */
const KIND_ORDER: Record<SettlementItemKind, number> = { charge: 0, refund: 1, chargeback: 2 };

/**
 * Liquidación de Culqi (doc 15 §8.3): el reporte que dice qué cargos paga, qué comisiones cobra y
 * qué reembolsos y contracargos descuenta, y el neto que deposita. Se cruza fila por fila con las
 * cuentas por cobrar; una fila que no cruza queda como excepción (alerta del cierre diario) y se
 * puede volver a cruzar cuando llegue lo que faltaba. Sin excepciones, el depósito la cierra.
 */
export class PspSettlement {
  private constructor(private props: PspSettlementProps) {}

  static rehydrate(props: PspSettlementProps): PspSettlement {
    return new PspSettlement(props);
  }

  static register(input: {
    readonly id: string;
    readonly itemIds: readonly string[];
    readonly settlement: SettlementInput;
    readonly by: StaffRef | null;
    readonly now: Date;
  }): Result<PspSettlement, DomainError> {
    const s = input.settlement;
    const externalId = s.externalId.trim();
    if (externalId === '' || externalId.length > SETTLEMENT_LIMITS.externalId) {
      return invalid('receivables.invalid_settlement', 'La liquidación necesita su id del reporte');
    }
    if (s.settlementDate > limaDate(input.now)) {
      return invalid('receivables.invalid_settlement', 'La fecha de la liquidación no puede ser futura');
    }
    if (s.items.length === 0 || s.items.length > SETTLEMENT_LIMITS.items) {
      return invalid(
        'receivables.invalid_settlement',
        `La liquidación debe traer entre 1 y ${SETTLEMENT_LIMITS.items} filas`,
      );
    }
    const seen = new Set<string>();
    const items: SettlementItem[] = [];
    for (const [index, item] of s.items.entries()) {
      const id = input.itemIds[index];
      if (id === undefined) throw new Error('Falta el id de una fila');
      const chargeId = item.chargeId.trim();
      if (chargeId === '') {
        return invalid('receivables.invalid_settlement_item', `La fila ${index + 1} no tiene cargo`);
      }
      if (!isCents(item.amountCents) || item.amountCents === 0) {
        return invalid('receivables.invalid_settlement_item', `La fila ${index + 1} no tiene monto`);
      }
      if (!isCents(item.feeCents) || !isCents(item.feeTaxCents)) {
        return invalid(
          'receivables.invalid_settlement_item',
          `La comisión de la fila ${index + 1} no es válida`,
        );
      }
      if (item.kind !== 'charge' && (item.feeCents > 0 || item.feeTaxCents > 0)) {
        return invalid('receivables.invalid_settlement_item', 'Solo los cargos llevan comisión');
      }
      const key = `${item.kind}:${chargeId}`;
      if (seen.has(key)) {
        return invalid(
          'receivables.duplicate_settlement_item',
          `El cargo ${chargeId} se repite en la liquidación`,
        );
      }
      seen.add(key);
      items.push({
        id,
        kind: item.kind,
        chargeId,
        amountCents: item.amountCents,
        feeCents: item.feeCents,
        feeTaxCents: item.feeTaxCents,
        receivableId: null,
        matched: false,
        exception: 'Sin cruzar',
      });
    }
    const totals = settlementTotals(items);
    if (totals.netCents !== s.declaredNetCents) {
      return invalid('receivables.settlement_net_mismatch', 'El neto declarado no cuadra con las filas', {
        declaredNetCents: s.declaredNetCents,
        computedNetCents: totals.netCents,
      });
    }
    if (totals.netCents < 0) {
      return invalid('receivables.invalid_settlement', 'El neto de la liquidación no puede ser negativo');
    }
    return ok(
      new PspSettlement({
        id: input.id,
        provider: s.provider,
        externalId,
        settlementDate: s.settlementDate,
        currency: s.currency,
        ...totals,
        status: 'exception',
        depositedAt: null,
        depositReference: null,
        createdBy: input.by,
        items,
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }

  get version(): number {
    return this.props.version;
  }

  /** Cargos de las filas que aún no cruzan (para cargar sus cuentas por cobrar). */
  pendingChargeIds(): string[] {
    return [...new Set(this.props.items.filter((item) => !item.matched).map((item) => item.chargeId))];
  }

  /**
   * Cruza las filas pendientes con sus cuentas por cobrar (`byChargeId`). Cada fila se aplica sobre
   * una copia: si falla, la cuenta queda como estaba y la fila guarda el motivo. Un contracargo que
   * la tienda ya informó (`ChargeDisputed`) solo se descuenta; si no, se acredita y descuenta en el
   * mismo paso.
   */
  match(
    byChargeId: ReadonlyMap<string, PspReceivable>,
    nextId: () => string,
  ): Result<MatchOutcome, DomainError> {
    if (this.props.status === 'deposited') {
      return err(DomainError.conflict('receivables.already_deposited', 'La liquidación ya se depositó'));
    }
    const current = new Map(byChargeId);
    const touched = new Map<string, PspReceivable>();
    const credits: { receivableId: string; credit: CreditInput }[] = [];
    const results = new Map<string, Pick<SettlementItem, 'receivableId' | 'matched' | 'exception'>>();
    const pending = this.props.items
      .filter((item) => !item.matched)
      .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
    for (const item of pending) {
      const receivable = current.get(item.chargeId);
      if (receivable === undefined) {
        results.set(item.id, {
          receivableId: null,
          matched: false,
          exception: 'No hay un cobro registrado con ese cargo',
        });
        continue;
      }
      if (receivable.snapshot().currency !== this.props.currency) {
        results.set(item.id, {
          receivableId: null,
          matched: false,
          exception: 'El cargo está en otra moneda',
        });
        continue;
      }
      const copy = PspReceivable.rehydrate(receivable.snapshot());
      let credit: CreditInput | null = null;
      let applied: Result<unknown, DomainError>;
      if (item.kind === 'charge') {
        applied = copy.settleCharge(item.amountCents);
      } else if (item.kind === 'refund') {
        applied = copy.settleDeduction(item.amountCents);
      } else if (copy.informedChargebackCents() >= item.amountCents) {
        // La tienda ya lo informó (`ChargeDisputed`): solo se descuenta.
        applied = copy.settleDeduction(item.amountCents);
      } else {
        credit = {
          id: nextId(),
          kind: 'chargeback',
          externalId: `${this.props.provider}:${this.props.externalId}:${item.chargeId}`,
          returnExternalId: null,
          amountCents: item.amountCents,
          occurredAt: new Date(`${this.props.settlementDate}T12:00:00-05:00`),
        };
        applied = copy.credit(credit);
        if (applied.ok) applied = copy.settleDeduction(item.amountCents);
      }
      if (!applied.ok) {
        results.set(item.id, {
          receivableId: null,
          matched: false,
          exception: applied.error.message.slice(0, 160),
        });
        continue;
      }
      current.set(item.chargeId, copy);
      touched.set(copy.id, copy);
      if (credit !== null) credits.push({ receivableId: copy.id, credit });
      results.set(item.id, { receivableId: copy.id, matched: true, exception: null });
    }
    const items = this.props.items.map((item) => {
      const result = results.get(item.id);
      return result === undefined ? item : { ...item, ...result };
    });
    this.props = {
      ...this.props,
      items,
      status: items.every((item) => item.matched) ? 'matched' : 'exception',
    };
    return ok({ touched: [...touched.values()], credits });
  }

  /** El depósito llegó al banco: cierra la liquidación (doc 15 §8.3). */
  deposit(input: {
    readonly depositedAt: Date;
    readonly reference: string | null;
    readonly now: Date;
  }): Result<void, DomainError> {
    if (this.props.status === 'deposited') {
      return err(DomainError.conflict('receivables.already_deposited', 'La liquidación ya se depositó'));
    }
    if (this.props.status === 'exception') {
      return err(
        DomainError.businessRule(
          'receivables.settlement_has_exceptions',
          'Primero hay que resolver las filas que no cruzan',
        ),
      );
    }
    if (input.depositedAt > input.now || limaDate(input.depositedAt) < this.props.settlementDate) {
      return invalid(
        'receivables.invalid_deposit_date',
        'El depósito no puede ser futuro ni anterior a la liquidación',
      );
    }
    const reference = input.reference?.trim() || null;
    if (reference !== null && reference.length > SETTLEMENT_LIMITS.reference) {
      return invalid('receivables.invalid_deposit_reference', 'La referencia del depósito es muy larga');
    }
    this.props = {
      ...this.props,
      status: 'deposited',
      depositedAt: input.depositedAt,
      depositReference: reference,
    };
    return ok(undefined);
  }

  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  snapshot(): PspSettlementProps {
    return this.props;
  }
}

export function settlementTotals(
  items: readonly Pick<SettlementItem, 'kind' | 'amountCents' | 'feeCents' | 'feeTaxCents'>[],
): SettlementTotals {
  const sum = (kind: SettlementItemKind) =>
    items.filter((item) => item.kind === kind).reduce((total, item) => total + item.amountCents, 0);
  const grossCents = sum('charge');
  const feesCents = items.reduce((total, item) => total + item.feeCents, 0);
  const feesTaxCents = items.reduce((total, item) => total + item.feeTaxCents, 0);
  const refundsCents = sum('refund');
  const chargebacksCents = sum('chargeback');
  return {
    grossCents,
    feesCents,
    feesTaxCents,
    refundsCents,
    chargebacksCents,
    netCents: grossCents - feesCents - feesTaxCents - refundsCents - chargebacksCents,
  };
}
