import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { PspReceivable } from '../domain/psp-receivable';
import { PSP_RECEIVABLE_REPOSITORY, type PspReceivableRepository } from './ports';

export type ReceivableOutcome = 'applied' | 'duplicate';

/**
 * Cuenta por cobrar a quien liquida un cobro hecho fuera de la tienda: el marketplace por un pedido
 * (doc 18 §6: el código de la cuenta en minúsculas como proveedor y el id del pedido como cargo) o
 * el adquirente de un pago en caja (doc 19: `niubiz`, `yape`… y el número de operación). El deudor
 * sale del proveedor (`debtorKindOf`). Idempotente por proveedor y cargo.
 */
export class OpenMarketplaceReceivableCommand {
  constructor(
    readonly input: {
      readonly provider: string;
      readonly externalOrderId: string;
      readonly salesOrderId: string;
      readonly currency: string;
      readonly amountCents: number;
      readonly commissionCents: number | null;
      readonly chargedAt: Date;
    },
  ) {}
}

@CommandHandler(OpenMarketplaceReceivableCommand)
export class OpenMarketplaceReceivableHandler implements ICommandHandler<
  OpenMarketplaceReceivableCommand,
  Result<ReceivableOutcome, DomainError>
> {
  constructor(
    @Inject(PSP_RECEIVABLE_REPOSITORY) private readonly receivables: PspReceivableRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    input,
  }: OpenMarketplaceReceivableCommand): Promise<Result<ReceivableOutcome, DomainError>> {
    if ((await this.receivables.findByCharge(input.provider, input.externalOrderId)) !== null) {
      return ok('duplicate');
    }
    const built = PspReceivable.fromCharge(
      this.ids.next(),
      {
        provider: input.provider,
        chargeId: input.externalOrderId,
        salesOrderId: input.salesOrderId,
        currency: input.currency,
        amountCents: input.amountCents,
        feeCents: input.commissionCents,
        chargedAt: input.chargedAt,
      },
      this.clock.now(),
    );
    if (!built.ok) return built;
    return ok((await this.receivables.create(built.value)) ? 'applied' : 'duplicate');
  }
}

/**
 * El marketplace canceló el pedido antes de liquidarlo: se acredita lo que queda de la cuenta
 * (crédito `refund` con id `cancel:<pedido>`). Idempotente; sin la cuenta → 409.
 */
export class CreditMarketplaceReceivableCommand {
  constructor(
    readonly provider: string,
    readonly externalOrderId: string,
    readonly occurredAt: Date,
  ) {}
}

@CommandHandler(CreditMarketplaceReceivableCommand)
export class CreditMarketplaceReceivableHandler implements ICommandHandler<
  CreditMarketplaceReceivableCommand,
  Result<ReceivableOutcome, DomainError>
> {
  constructor(
    @Inject(PSP_RECEIVABLE_REPOSITORY) private readonly receivables: PspReceivableRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(
    command: CreditMarketplaceReceivableCommand,
  ): Promise<Result<ReceivableOutcome, DomainError>> {
    const receivable = await this.receivables.findByCharge(command.provider, command.externalOrderId);
    if (receivable === null) {
      return err(
        DomainError.conflict('receivables.charge_not_found', 'El pedido no tiene cuenta por cobrar', {
          externalOrderId: command.externalOrderId,
        }),
      );
    }
    const externalId = `cancel:${command.externalOrderId}`;
    if (receivable.hasCredit('refund', externalId)) return ok('duplicate');
    const remaining = receivable.balanceCents;
    if (remaining <= 0) return ok('duplicate');
    const expectedVersion = receivable.version;
    const credited = receivable.credit({
      id: this.ids.next(),
      kind: 'refund',
      externalId,
      returnExternalId: null,
      amountCents: remaining,
      occurredAt: command.occurredAt,
    });
    if (!credited.ok) return credited;
    const saved = await this.receivables.addCredit(receivable, credited.value, expectedVersion);
    if (!saved.ok) return saved;
    return ok(saved.value ? 'applied' : 'duplicate');
  }
}

/**
 * Devolución en caja de un pago con tarjeta o billetera (doc 19 §4): acredita el monto devuelto a
 * la cuenta por cobrar del adquirente. Idempotente por `externalId`; sin la cuenta → 409.
 */
export class CreditPspChargeCommand {
  constructor(
    readonly input: {
      readonly provider: string;
      readonly chargeId: string;
      readonly externalId: string;
      readonly returnExternalId: string | null;
      readonly amountCents: number;
      readonly occurredAt: Date;
    },
  ) {}
}

@CommandHandler(CreditPspChargeCommand)
export class CreditPspChargeHandler implements ICommandHandler<
  CreditPspChargeCommand,
  Result<ReceivableOutcome, DomainError>
> {
  constructor(
    @Inject(PSP_RECEIVABLE_REPOSITORY) private readonly receivables: PspReceivableRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input }: CreditPspChargeCommand): Promise<Result<ReceivableOutcome, DomainError>> {
    const receivable = await this.receivables.findByCharge(input.provider, input.chargeId);
    if (receivable === null) {
      return err(
        DomainError.conflict('receivables.charge_not_found', 'El cobro no tiene cuenta por cobrar', {
          chargeId: input.chargeId,
        }),
      );
    }
    if (receivable.hasCredit('refund', input.externalId)) return ok('duplicate');
    const expectedVersion = receivable.version;
    const credited = receivable.credit({
      id: this.ids.next(),
      kind: 'refund',
      externalId: input.externalId,
      returnExternalId: input.returnExternalId,
      amountCents: input.amountCents,
      occurredAt: input.occurredAt,
    });
    if (!credited.ok) return credited;
    const saved = await this.receivables.addCredit(receivable, credited.value, expectedVersion);
    if (!saved.ok) return saved;
    return ok(saved.value ? 'applied' : 'duplicate');
  }
}
