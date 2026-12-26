import { Inject, Injectable } from '@nestjs/common';
import { CommandBus, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  AnnulSalesOrderInvoiceCommand,
  CreditSalesOrderLinesCommand,
  IssueSalesOrderInvoiceCommand,
} from '../../billing/application/sales-order-invoices';
import {
  CreditPspChargeCommand,
  OpenMarketplaceReceivableCommand,
} from '../../receivables/application/marketplace-receivables';
import {
  planRefunds,
  planReturn,
  type RefundInput,
  type ReturnKind,
  type ReturnLineInput,
} from '../domain/pos-return';
import {
  type BuyerInput,
  checkBuyer,
  checkPayments,
  type InvoiceKind,
  type PaymentInput,
  priceSale,
  type SaleLineInput,
} from '../domain/pos-sale';
import { expectedCash } from '../domain/pos-session';
import {
  POS_POLICY,
  POS_REFERENCE_DATA,
  POS_REGISTER_REPOSITORY,
  POS_RETURNS,
  POS_SALES,
  POS_SESSION_REPOSITORY,
  type PosPolicy,
  type PosReferenceData,
  type PosRegisterRepository,
  type PosReturns,
  type PosSales,
  type PosSessionRepository,
  type StaffRef,
} from './ports';

/** Intentos de los pasos pendientes antes de dejarlos para revisión manual. */
export const POS_MAX_ATTEMPTS = 10;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 3_600_000;

const plusDays = (date: IsoDate, days: number): IsoDate =>
  new Date(new Date(`${date}T00:00:00.000Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

export const retryDelayMs = (attempts: number) =>
  Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(Math.max(0, attempts - 1), 20));

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : typeof error === 'string' ? error : 'Error desconocido').slice(
    0,
    300,
  );

export type StepStatus = 'pending' | 'completed';

export interface SaleRef {
  readonly id: string;
  readonly number: string;
  readonly status: StepStatus;
  readonly totalCents: number;
  readonly changeCents: number;
  /** Por qué quedó pendiente (se reintenta solo). */
  readonly pendingReason: string | null;
}

export interface ReturnRef {
  readonly id: string;
  readonly number: string;
  readonly status: StepStatus;
  readonly amountCents: number;
  readonly pendingReason: string | null;
}

// ─── Pasos después de la venta ──────────────────────────────────────────────

/**
 * Lo que sigue a la venta, cada paso idempotente: boleta o factura de la serie del canal `pos`
 * (`billing`) y la cuenta por cobrar al adquirente de cada pago con tarjeta o billetera
 * (`receivables`). Un fallo deja la venta pendiente con el motivo y el próximo intento.
 */
@Injectable()
export class PosSaleCompleter {
  constructor(
    @Inject(POS_SALES) private readonly sales: PosSales,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async complete(saleId: string): Promise<{ status: StepStatus; error: string | null } | null> {
    const sale = await this.sales.findPending(saleId);
    if (sale === null) return null;
    if (sale.status === 'completed') return { status: 'completed', error: null };
    const error = await this.run(sale.salesOrderId, sale);
    const now = this.clock.now();
    if (error === null) {
      await this.sales.markCompleted(sale.id, now);
      return { status: 'completed', error: null };
    }
    await this.sales.markFailed(sale.id, error, new Date(now.getTime() + retryDelayMs(sale.attempts + 1)));
    return { status: 'pending', error };
  }

  private async run(
    salesOrderId: string,
    sale: NonNullable<Awaited<ReturnType<PosSales['findPending']>>>,
  ): Promise<string | null> {
    try {
      const invoice: Result<unknown, DomainError> = await this.commandBus.execute(
        new IssueSalesOrderInvoiceCommand(salesOrderId),
      );
      if (!invoice.ok) return `Comprobante: ${invoice.error.message}`;
      for (const payment of sale.payments) {
        const opened: Result<unknown, DomainError> = await this.commandBus.execute(
          new OpenMarketplaceReceivableCommand({
            provider: payment.provider,
            externalOrderId: payment.operationNumber,
            salesOrderId,
            currency: 'PEN',
            amountCents: payment.amountCents,
            commissionCents: null,
            chargedAt: sale.createdAt,
          }),
        );
        if (!opened.ok) return `Cuenta por cobrar ${payment.provider}: ${opened.error.message}`;
      }
      return null;
    } catch (error) {
      return messageOf(error);
    }
  }
}

/**
 * Lo que sigue a la devolución: nota de crédito total (anulación, motivo 01) o por las líneas
 * devueltas (motivo 07), y el abono a la cuenta por cobrar del adquirente de cada reembolso con
 * tarjeta o billetera.
 */
@Injectable()
export class PosReturnCompleter {
  constructor(
    @Inject(POS_RETURNS) private readonly returns: PosReturns,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async complete(returnId: string): Promise<{ status: StepStatus; error: string | null } | null> {
    const item = await this.returns.findPending(returnId);
    if (item === null) return null;
    if (item.status === 'completed') return { status: 'completed', error: null };
    const error = await this.run(item);
    const now = this.clock.now();
    if (error === null) {
      await this.returns.markCompleted(item.id, now);
      return { status: 'completed', error: null };
    }
    await this.returns.markFailed(item.id, error, new Date(now.getTime() + retryDelayMs(item.attempts + 1)));
    return { status: 'pending', error };
  }

  private async run(
    item: NonNullable<Awaited<ReturnType<PosReturns['findPending']>>>,
  ): Promise<string | null> {
    try {
      const note: Result<string, DomainError> = await this.commandBus.execute(
        item.kind === 'void'
          ? new AnnulSalesOrderInvoiceCommand(item.salesOrderId, item.saleNumber, item.reason)
          : new CreditSalesOrderLinesCommand(
              item.salesOrderId,
              `pos-return:${item.id}`,
              `Devolución ${item.number} de la venta ${item.saleNumber}: ${item.reason}`.slice(0, 250),
              item.lines.map((line) => ({
                salesOrderLineId: line.salesOrderLineId,
                quantity: line.quantity,
                totalCents: line.amountCents,
                taxCents: line.taxCents,
              })),
            ),
      );
      if (!note.ok) return `Nota de crédito: ${note.error.message}`;
      if (note.value === 'stale') return 'Nota de crédito: la venta no tiene un comprobante vigente';
      for (const refund of item.refunds) {
        const credited: Result<unknown, DomainError> = await this.commandBus.execute(
          new CreditPspChargeCommand({
            provider: refund.provider,
            chargeId: refund.operationNumber,
            externalId: `${item.number}:${refund.lineNumber}`,
            returnExternalId: item.id,
            amountCents: refund.amountCents,
            occurredAt: item.createdAt,
          }),
        );
        if (!credited.ok) return `Cuenta por cobrar ${refund.provider}: ${credited.error.message}`;
      }
      return null;
    } catch (error) {
      return messageOf(error);
    }
  }
}

// ─── Venta ──────────────────────────────────────────────────────────────────

export class CreatePosSaleCommand {
  constructor(
    readonly sessionId: string,
    readonly input: {
      /** Lo genera la caja: repetir la venta devuelve la misma. */
      readonly saleId: string;
      readonly invoiceKind: InvoiceKind;
      readonly buyer: BuyerInput | null;
      readonly lines: readonly SaleLineInput[];
      readonly payments: readonly PaymentInput[];
    },
    readonly staff: StaffRef,
  ) {}
}

@CommandHandler(CreatePosSaleCommand)
export class CreatePosSaleHandler implements ICommandHandler<
  CreatePosSaleCommand,
  Result<SaleRef, DomainError>
> {
  constructor(
    @Inject(POS_SESSION_REPOSITORY) private readonly sessions: PosSessionRepository,
    @Inject(POS_REGISTER_REPOSITORY) private readonly registers: PosRegisterRepository,
    @Inject(POS_REFERENCE_DATA) private readonly reference: PosReferenceData,
    @Inject(POS_POLICY) private readonly policy: PosPolicy,
    @Inject(POS_SALES) private readonly sales: PosSales,
    private readonly completer: PosSaleCompleter,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ sessionId, input, staff }: CreatePosSaleCommand): Promise<Result<SaleRef, DomainError>> {
    const existing = await this.sales.findPending(input.saleId);
    if (existing !== null) {
      if (existing.sessionId !== sessionId) {
        return err(DomainError.conflict('pos.sale_id_taken', 'Ese id de venta ya se usó en otro turno'));
      }
      return ok(await this.refOf(input.saleId));
    }
    const session = await this.sessions.findById(sessionId);
    if (session === null) {
      return err(DomainError.notFound('pos.session_not_found', 'El turno de caja no existe'));
    }
    const operable = session.checkOperable(staff.userId);
    if (!operable.ok) return operable;
    const register = await this.registers.findById(session.snapshot().registerId);
    if (register === null || !register.snapshot().isActive) {
      return err(DomainError.businessRule('pos.register_inactive', 'La caja está desactivada'));
    }
    const now = this.clock.now();
    const today = limaDate(now);
    const [igv, maxDiscount, threshold] = await Promise.all([
      this.policy.igvRateBasisPoints(today),
      this.policy.maxDiscountBasisPoints(today),
      this.policy.identificationThresholdCents(today),
    ]);
    if (igv === null) {
      return err(DomainError.conflict('pos.igv_rate_missing', `No hay una tasa de IGV vigente el ${today}`));
    }
    const r = register.snapshot();
    const catalog = await this.reference.catalog(
      r.priceListId,
      input.lines.map((line) => line.variantId),
      now,
    );
    const priced = priceSale({
      lines: input.lines,
      catalog,
      maxDiscountBasisPoints: maxDiscount,
      igvBasisPoints: igv,
    });
    if (!priced.ok) return priced;
    const buyer = checkBuyer({
      invoiceKind: input.invoiceKind,
      buyer: input.buyer,
      totalCents: priced.value.totals.totalCents,
      identificationThresholdCents: threshold,
    });
    if (!buyer.ok) return buyer;
    const payments = checkPayments(input.payments, priced.value.totals.totalCents);
    if (!payments.ok) return payments;
    const recorded = await this.sales.record({
      saleId: input.saleId,
      sessionId,
      warehouseId: r.warehouseId,
      staff,
      invoiceKind: input.invoiceKind,
      buyer: buyer.value,
      lines: priced.value.lines,
      totals: priced.value.totals,
      payments: payments.value.payments,
      changeCents: payments.value.changeCents,
      now,
    });
    if (!recorded.ok) return recorded;
    const completed = await this.completer.complete(input.saleId);
    return ok({
      id: input.saleId,
      number: recorded.value.number,
      status: completed?.status ?? 'pending',
      totalCents: priced.value.totals.totalCents,
      changeCents: payments.value.changeCents,
      pendingReason: completed?.error ?? null,
    });
  }

  private async refOf(saleId: string): Promise<SaleRef> {
    const sale = (await this.sales.findPending(saleId))!;
    return {
      id: sale.id,
      number: sale.number,
      status: sale.status,
      totalCents: sale.totalCents,
      changeCents: sale.changeCents,
      pendingReason: sale.lastError,
    };
  }
}

export class RetryPosSaleCommand {
  constructor(readonly saleId: string) {}
}

@CommandHandler(RetryPosSaleCommand)
export class RetryPosSaleHandler implements ICommandHandler<
  RetryPosSaleCommand,
  Result<{ id: string; status: StepStatus; pendingReason: string | null }, DomainError>
> {
  constructor(private readonly completer: PosSaleCompleter) {}

  async execute({
    saleId,
  }: RetryPosSaleCommand): Promise<
    Result<{ id: string; status: StepStatus; pendingReason: string | null }, DomainError>
  > {
    const result = await this.completer.complete(saleId);
    if (result === null) return err(DomainError.notFound('pos.sale_not_found', 'La venta no existe'));
    return ok({ id: saleId, status: result.status, pendingReason: result.error });
  }
}

// ─── Anulación y devolución ─────────────────────────────────────────────────

export class CreatePosReturnCommand {
  constructor(
    readonly saleId: string,
    readonly input: {
      readonly kind: ReturnKind;
      /** Turno abierto de quien devuelve (de él sale el efectivo). */
      readonly sessionId: string;
      readonly reason: string;
      readonly lines: readonly ReturnLineInput[];
      /** null: cada pago, en orden, hasta cubrir el monto. */
      readonly refunds: readonly RefundInput[] | null;
    },
    readonly staff: StaffRef,
  ) {}
}

@CommandHandler(CreatePosReturnCommand)
export class CreatePosReturnHandler implements ICommandHandler<
  CreatePosReturnCommand,
  Result<ReturnRef, DomainError>
> {
  constructor(
    @Inject(POS_SESSION_REPOSITORY) private readonly sessions: PosSessionRepository,
    @Inject(POS_POLICY) private readonly policy: PosPolicy,
    @Inject(POS_SALES) private readonly sales: PosSales,
    @Inject(POS_RETURNS) private readonly returns: PosReturns,
    private readonly completer: PosReturnCompleter,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ saleId, input, staff }: CreatePosReturnCommand): Promise<Result<ReturnRef, DomainError>> {
    const sale = await this.sales.findReturnable(saleId);
    if (sale === null) return err(DomainError.notFound('pos.sale_not_found', 'La venta no existe'));
    if (sale.status !== 'completed') {
      return err(
        DomainError.conflict(
          'pos.sale_pending',
          'La venta tiene pasos pendientes: reintenta antes de devolver',
        ),
      );
    }
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 250) {
      return err(DomainError.validation('pos.reason_required', 'Indica el motivo (3 a 250 caracteres)'));
    }
    const session = await this.sessions.findById(input.sessionId);
    if (session === null) {
      return err(DomainError.notFound('pos.session_not_found', 'El turno de caja no existe'));
    }
    const operable = session.checkOperable(staff.userId);
    if (!operable.ok) return operable;
    if (session.snapshot().registerId !== sale.registerId) {
      return err(
        DomainError.businessRule(
          'pos.other_register',
          'La venta es de otra tienda: devuélvela en una de sus cajas',
        ),
      );
    }
    const now = this.clock.now();
    if (input.kind === 'void') {
      if (sale.sessionId !== session.id) {
        return err(
          DomainError.businessRule(
            'pos.void_other_session',
            'Solo se anula en el turno de la venta: haz una devolución',
          ),
        );
      }
    } else {
      const windowDays = await this.policy.returnWindowDays(limaDate(now));
      if (limaDate(now) > plusDays(limaDate(sale.createdAt), windowDays)) {
        return err(
          DomainError.businessRule(
            'pos.return_window_passed',
            `El plazo de devolución es de ${windowDays} días`,
            {
              windowDays,
            },
          ),
        );
      }
    }
    const plan = planReturn({ kind: input.kind, lines: sale.lines, requested: input.lines });
    if (!plan.ok) return plan;
    const flows = await this.sessions.flows(session.id);
    const refunds = planRefunds({
      amountCents: plan.value.amountCents,
      refunds: input.kind === 'void' ? null : input.refunds,
      payments: sale.payments,
      cashAvailableCents: expectedCash(session.snapshot().previousCashCents, flows),
    });
    if (!refunds.ok) return refunds;
    const returnId = this.ids.next();
    const recorded = await this.returns.record({
      returnId,
      kind: input.kind,
      sale,
      sessionId: session.id,
      reason,
      lines: plan.value.lines,
      amountCents: plan.value.amountCents,
      refunds: refunds.value,
      staff,
      now,
    });
    if (!recorded.ok) return recorded;
    const completed = await this.completer.complete(returnId);
    return ok({
      id: returnId,
      number: recorded.value.number,
      status: completed?.status ?? 'pending',
      amountCents: plan.value.amountCents,
      pendingReason: completed?.error ?? null,
    });
  }
}

export class RetryPosReturnCommand {
  constructor(readonly returnId: string) {}
}

@CommandHandler(RetryPosReturnCommand)
export class RetryPosReturnHandler implements ICommandHandler<
  RetryPosReturnCommand,
  Result<{ id: string; status: StepStatus; pendingReason: string | null }, DomainError>
> {
  constructor(private readonly completer: PosReturnCompleter) {}

  async execute({
    returnId,
  }: RetryPosReturnCommand): Promise<
    Result<{ id: string; status: StepStatus; pendingReason: string | null }, DomainError>
  > {
    const result = await this.completer.complete(returnId);
    if (result === null) return err(DomainError.notFound('pos.return_not_found', 'La devolución no existe'));
    return ok({ id: returnId, status: result.status, pendingReason: result.error });
  }
}

// ─── Reintentos (Vercel Cron) ──────────────────────────────────────────────

export interface PendingStepsReport {
  readonly sales: { readonly completed: number; readonly pending: number };
  readonly returns: { readonly completed: number; readonly pending: number };
}

export class RunPosPendingStepsCommand {}

@CommandHandler(RunPosPendingStepsCommand)
export class RunPosPendingStepsHandler implements ICommandHandler<
  RunPosPendingStepsCommand,
  PendingStepsReport
> {
  constructor(
    @Inject(POS_SALES) private readonly sales: PosSales,
    @Inject(POS_RETURNS) private readonly returns: PosReturns,
    private readonly saleCompleter: PosSaleCompleter,
    private readonly returnCompleter: PosReturnCompleter,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<PendingStepsReport> {
    const now = this.clock.now();
    const tally = async (
      ids: readonly string[],
      complete: (id: string) => Promise<{ status: StepStatus } | null>,
    ): Promise<{ completed: number; pending: number }> => {
      let completed = 0;
      for (const id of ids) if ((await complete(id))?.status === 'completed') completed += 1;
      return { completed, pending: ids.length - completed };
    };
    const sales = await tally(await this.sales.due(now, 50), (id) => this.saleCompleter.complete(id));
    const returns = await tally(await this.returns.due(now, 50), (id) => this.returnCompleter.complete(id));
    return { sales, returns };
  }
}
