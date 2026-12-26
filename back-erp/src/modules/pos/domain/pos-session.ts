import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Turno de caja (doc 19 §2): abre con el fondo contado, registra ingresos y retiros de efectivo y
 * cierra con un **arqueo ciego**: el cajero cuenta sin ver lo esperado y la diferencia queda
 * registrada (con explicación si pasa la tolerancia).
 */
export type SessionStatus = 'open' | 'closed';
export type CashMovementKind = 'pay_in' | 'pay_out';

export const CASH_MOVEMENT_KINDS: readonly CashMovementKind[] = ['pay_in', 'pay_out'];
export const MAX_CASH_CENTS = 100_000_000_000;

export interface Cashier {
  readonly userId: string;
  readonly name: string;
}

/** Lo que movió el efectivo del turno (sin contar el fondo inicial). */
export interface CashFlows {
  /** Cobros en efectivo (lo cobrado, no lo recibido: el vuelto ya salió). */
  readonly cashSalesCents: number;
  /** Devoluciones pagadas en efectivo. */
  readonly cashRefundsCents: number;
  readonly payInCents: number;
  readonly payOutCents: number;
}

export interface SessionClosing {
  readonly closedAt: Date;
  readonly closedBy: Cashier;
  readonly expectedCashCents: number;
  readonly countedCashCents: number;
  /** Contado − esperado: positivo es sobrante, negativo faltante. */
  readonly differenceCents: number;
  readonly depositCents: number;
  readonly notes: string | null;
}

export interface PosSessionProps {
  readonly id: string;
  /** `TUR-000001` */
  readonly number: string;
  readonly registerId: string;
  readonly cashier: Cashier;
  readonly status: SessionStatus;
  /** Efectivo que dejó el turno anterior en la caja. */
  readonly previousCashCents: number;
  /** Fondo inicial contado por el cajero. */
  readonly openingFloatCents: number;
  readonly openedAt: Date;
  readonly closing: SessionClosing | null;
  readonly version: number;
}

const amountOk = (value: number, min: number) =>
  Number.isSafeInteger(value) && value >= min && value <= MAX_CASH_CENTS;

/** Efectivo que debería haber: lo que quedó + cobros − devoluciones + ingresos − retiros. */
export function expectedCash(previousCashCents: number, flows: CashFlows): number {
  return (
    previousCashCents + flows.cashSalesCents - flows.cashRefundsCents + flows.payInCents - flows.payOutCents
  );
}

export function sessionNumber(sequence: number | bigint): string {
  return `TUR-${String(sequence).padStart(6, '0')}`;
}

export class PosSession {
  private constructor(private props: PosSessionProps) {}

  static open(input: {
    id: string;
    number: string;
    registerId: string;
    cashier: Cashier;
    previousCashCents: number;
    openingFloatCents: number;
    now: Date;
  }): Result<PosSession, DomainError> {
    if (!amountOk(input.openingFloatCents, 0)) {
      return err(
        DomainError.validation('pos.invalid_amount', 'El fondo inicial es un monto en céntimos de 0 o más'),
      );
    }
    return ok(
      new PosSession({
        id: input.id,
        number: input.number,
        registerId: input.registerId,
        cashier: input.cashier,
        status: 'open',
        previousCashCents: input.previousCashCents,
        openingFloatCents: input.openingFloatCents,
        openedAt: input.now,
        closing: null,
        version: 0,
      }),
    );
  }

  static restore(props: PosSessionProps): PosSession {
    return new PosSession(props);
  }

  get id(): string {
    return this.props.id;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): PosSessionProps {
    return this.props;
  }

  /** Solo el cajero del turno vende y mueve efectivo en él, y solo mientras está abierto. */
  checkOperable(userId: string): Result<void, DomainError> {
    if (this.props.status !== 'open') {
      return err(DomainError.conflict('pos.session_closed', 'El turno de caja está cerrado'));
    }
    if (this.props.cashier.userId !== userId) {
      return err(DomainError.businessRule('pos.not_session_cashier', 'El turno es de otro cajero'));
    }
    return ok(undefined);
  }

  /**
   * Ingreso o retiro de efectivo con motivo. Un retiro no deja la caja con menos de cero en lo
   * esperado.
   */
  checkCashMovement(
    input: { kind: CashMovementKind; amountCents: number; reason: string },
    flows: CashFlows,
  ): Result<{ kind: CashMovementKind; amountCents: number; reason: string }, DomainError> {
    if (!CASH_MOVEMENT_KINDS.includes(input.kind)) {
      return err(DomainError.validation('pos.invalid_movement', 'El movimiento es pay_in o pay_out'));
    }
    if (!amountOk(input.amountCents, 1)) {
      return err(
        DomainError.validation('pos.invalid_amount', 'El monto es un entero de céntimos mayor que 0'),
      );
    }
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 200) {
      return err(DomainError.validation('pos.reason_required', 'Indica el motivo (3 a 200 caracteres)'));
    }
    if (input.kind === 'pay_out' && input.amountCents > expectedCash(this.props.previousCashCents, flows)) {
      return err(
        DomainError.businessRule('pos.insufficient_cash', 'La caja no tiene ese efectivo', {
          availableCents: expectedCash(this.props.previousCashCents, flows),
        }),
      );
    }
    return ok({ kind: input.kind, amountCents: input.amountCents, reason });
  }

  /**
   * Arqueo ciego: diferencia = contado − esperado (incluye la del fondo inicial con lo que dejó el
   * turno anterior). Pasada la tolerancia exige explicación (≥ 10 caracteres).
   */
  close(input: {
    countedCashCents: number;
    depositCents: number;
    notes: string | null;
    closedBy: Cashier;
    flows: CashFlows;
    toleranceCents: number;
    now: Date;
  }): Result<SessionClosing, DomainError> {
    if (this.props.status !== 'open') {
      return err(DomainError.conflict('pos.session_closed', 'El turno de caja ya está cerrado'));
    }
    if (!amountOk(input.countedCashCents, 0)) {
      return err(
        DomainError.validation('pos.invalid_amount', 'El efectivo contado es un entero de céntimos'),
      );
    }
    if (!amountOk(input.depositCents, 0) || input.depositCents > input.countedCashCents) {
      return err(
        DomainError.validation('pos.invalid_deposit', 'El depósito va de 0 al efectivo contado', {
          countedCashCents: input.countedCashCents,
        }),
      );
    }
    const notes = input.notes?.trim() || null;
    if (notes !== null && notes.length > 500) {
      return err(DomainError.validation('pos.invalid_notes', 'La explicación admite hasta 500 caracteres'));
    }
    const expected = expectedCash(this.props.previousCashCents, input.flows);
    const difference = input.countedCashCents - expected;
    if (Math.abs(difference) > input.toleranceCents && (notes === null || notes.length < 10)) {
      return err(
        DomainError.validation(
          'pos.closing_notes_required',
          'El arqueo no cuadra: explica la diferencia (al menos 10 caracteres)',
          { differenceCents: difference },
        ),
      );
    }
    const closing: SessionClosing = {
      closedAt: input.now,
      closedBy: input.closedBy,
      expectedCashCents: expected,
      countedCashCents: input.countedCashCents,
      differenceCents: difference,
      depositCents: input.depositCents,
      notes,
    };
    this.props = { ...this.props, status: 'closed', closing, version: this.props.version + 1 };
    return ok(closing);
  }
}
