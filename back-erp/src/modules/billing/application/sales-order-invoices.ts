import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { DomainError, err, type Result } from '@commerce/kernel';

import { type EcommerceEventOutcome } from '../../../shared/application/ecommerce-events';
import { BillingOrderEvents, type CreditedLine } from './billing-commands';
import { BILLABLE_ORDERS, type BillableOrders } from './ports';

const orderNotFound = (salesOrderId: string) =>
  err(
    DomainError.notFound('billing.order_not_found', 'El pedido de venta no existe o no se factura así', {
      salesOrderId,
    }),
  );

/**
 * Boleta o factura de un pedido de venta ya cobrado fuera de la tienda (marketplace, doc 18 §5.2),
 * con las series de su canal. `duplicate` si ya tiene comprobante.
 */
export class IssueSalesOrderInvoiceCommand {
  constructor(readonly salesOrderId: string) {}
}

@CommandHandler(IssueSalesOrderInvoiceCommand)
export class IssueSalesOrderInvoiceHandler implements ICommandHandler<
  IssueSalesOrderInvoiceCommand,
  Result<EcommerceEventOutcome, DomainError>
> {
  constructor(
    @Inject(BILLABLE_ORDERS) private readonly orders: BillableOrders,
    private readonly billing: BillingOrderEvents,
  ) {}

  async execute({
    salesOrderId,
  }: IssueSalesOrderInvoiceCommand): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const order = await this.orders.forSalesOrder(salesOrderId);
    return order === null ? orderNotFound(salesOrderId) : this.billing.issueFor(order);
  }
}

/**
 * Anula el comprobante de un pedido de venta cancelado fuera de la tienda: nota de crédito total
 * (o por el saldo si ya tenía notas). `stale` si no tenía comprobante, `duplicate` si ya se anuló.
 */
export class AnnulSalesOrderInvoiceCommand {
  constructor(
    readonly salesOrderId: string,
    readonly orderLabel: string,
    readonly reason: string,
  ) {}
}

@CommandHandler(AnnulSalesOrderInvoiceCommand)
export class AnnulSalesOrderInvoiceHandler implements ICommandHandler<
  AnnulSalesOrderInvoiceCommand,
  Result<EcommerceEventOutcome, DomainError>
> {
  constructor(
    @Inject(BILLABLE_ORDERS) private readonly orders: BillableOrders,
    private readonly billing: BillingOrderEvents,
  ) {}

  async execute(command: AnnulSalesOrderInvoiceCommand): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const order = await this.orders.forSalesOrder(command.salesOrderId);
    if (order === null) return orderNotFound(command.salesOrderId);
    return this.billing.annulFor(order, command.orderLabel, command.reason, `cancel:${order.salesOrderId}`);
  }
}

/**
 * Nota de crédito parcial (motivo 07) por las líneas devueltas de un pedido de venta cobrado fuera
 * de la tienda (devolución en caja, doc 19 §4). Idempotente por `externalReference`; `stale` si
 * el comprobante ya se anuló.
 */
export class CreditSalesOrderLinesCommand {
  constructor(
    readonly salesOrderId: string,
    readonly externalReference: string,
    readonly reason: string,
    readonly items: readonly CreditedLine[],
  ) {}
}

@CommandHandler(CreditSalesOrderLinesCommand)
export class CreditSalesOrderLinesHandler implements ICommandHandler<
  CreditSalesOrderLinesCommand,
  Result<EcommerceEventOutcome, DomainError>
> {
  constructor(
    @Inject(BILLABLE_ORDERS) private readonly orders: BillableOrders,
    private readonly billing: BillingOrderEvents,
  ) {}

  async execute(command: CreditSalesOrderLinesCommand): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const order = await this.orders.forSalesOrder(command.salesOrderId);
    if (order === null) return orderNotFound(command.salesOrderId);
    return this.billing.creditLinesFor(order, {
      reason: command.reason,
      externalReference: command.externalReference,
      items: command.items,
    });
  }
}
