import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { CLOCK } from '../../../shared/application/tokens';
import { type B2bCustomerProps } from '../domain/b2b-customer';
import { type QuoteProps, type QuoteStatus } from '../domain/quote';
import {
  B2B_CUSTOMER_REPOSITORY,
  B2B_READ_MODEL,
  type B2bCustomerRepository,
  type B2bReadModel,
  CREDIT_LEDGER,
  type CreditFacts,
  type CreditLedger,
  QUOTE_REPOSITORY,
  type QuoteRepository,
} from './b2b-ports';

export interface B2bCustomerView extends B2bCustomerProps {
  /** Por cobrar y pedidos sin facturar, vencido y disponible (0 si compra al contado). */
  readonly creditUse: CreditFacts & { readonly availableCents: number };
  readonly openQuotes: number;
  readonly openOrders: number;
}

export class GetB2bCustomerQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(GetB2bCustomerQuery)
export class GetB2bCustomerHandler implements IQueryHandler<GetB2bCustomerQuery, B2bCustomerView | null> {
  constructor(
    @Inject(B2B_CUSTOMER_REPOSITORY) private readonly customers: B2bCustomerRepository,
    @Inject(CREDIT_LEDGER) private readonly credit: CreditLedger,
    @Inject(B2B_READ_MODEL) private readonly reads: B2bReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetB2bCustomerQuery): Promise<B2bCustomerView | null> {
    const customer = await this.customers.findById(query.customerId);
    if (customer === null) return null;
    const [facts, counts] = await Promise.all([
      this.credit.facts(customer.id, limaDate(this.clock.now())),
      this.reads.openCounts(customer.id),
    ]);
    const limit = customer.paymentTermsDays === 0 ? 0 : customer.creditLimitCents;
    return {
      ...customer.snapshot(),
      creditUse: { ...facts, availableCents: Math.max(0, limit - facts.exposureCents) },
      openQuotes: counts.quotes,
      openOrders: counts.orders,
    };
  }
}

export interface QuoteView extends Omit<QuoteProps, 'status'> {
  /** Estado efectivo: una enviada con la validez pasada se ve vencida. */
  readonly status: QuoteStatus;
  readonly customerName: string;
  readonly customerDocument: string;
}

export class GetQuoteQuery {
  constructor(readonly quoteId: string) {}
}

@QueryHandler(GetQuoteQuery)
export class GetQuoteHandler implements IQueryHandler<GetQuoteQuery, QuoteView | null> {
  constructor(
    @Inject(QUOTE_REPOSITORY) private readonly quotes: QuoteRepository,
    @Inject(B2B_READ_MODEL) private readonly reads: B2bReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetQuoteQuery): Promise<QuoteView | null> {
    const quote = await this.quotes.findById(query.quoteId);
    if (quote === null) return null;
    const props = quote.snapshot();
    const names = await this.reads.customerNames([props.customerId]);
    const customer = names.get(props.customerId);
    return {
      ...props,
      status: quote.effectiveStatus(limaDate(this.clock.now())),
      customerName: customer?.name ?? '',
      customerDocument: customer?.document ?? '',
    };
  }
}
