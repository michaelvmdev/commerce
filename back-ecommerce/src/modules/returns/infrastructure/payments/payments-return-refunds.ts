import { Inject, Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { ORDER_REPOSITORY, type OrderRepository } from '../../../orders/application/ports';
import { type OrderPayments, RefundOrderCommand } from '../../../payments/application/payment-commands';
import { PAYMENT_REPOSITORY, type PaymentRepository } from '../../../payments/application/ports';
import { type ReturnRefunds, type ReturnRefundStatus } from '../../application/ports';

/**
 * Reembolsos de devoluciones con `payments`: el mismo comando que usa atención al cliente
 * (`RefundOrderCommand`, Culqi), marcado con la devolución que lo origina.
 */
@Injectable()
export class PaymentsReturnRefunds implements ReturnRefunds {
  constructor(
    @Inject(PAYMENT_REPOSITORY) private readonly payments: PaymentRepository,
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    private readonly commands: CommandBus,
  ) {}

  async latest(
    orderId: string,
    returnId: string,
  ): Promise<{ id: string; status: ReturnRefundStatus } | null> {
    const refunds = (await this.payments.findByOrder(orderId))
      .filter((payment) => !payment.isStray)
      .flatMap((payment) => payment.snapshot().refunds)
      .filter((refund) => refund.returnRequestId === returnId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const last = refunds.at(-1);
    return last === undefined ? null : { id: last.id, status: last.status };
  }

  async refund(input: {
    readonly orderId: string;
    readonly returnId: string;
    readonly amountCents: number;
    readonly reason: string;
    readonly staffId: string;
  }): Promise<Result<void, DomainError>> {
    const order = await this.orders.findById(input.orderId);
    if (order === null) return err(DomainError.notFound('orders.not_found', 'No encontramos ese pedido'));
    const result = await this.commands.execute<RefundOrderCommand, Result<OrderPayments, DomainError>>(
      new RefundOrderCommand(
        input.orderId,
        input.staffId,
        input.amountCents,
        input.reason,
        false,
        order.version,
        input.returnId,
      ),
    );
    return result.ok ? ok(undefined) : result;
  }
}
