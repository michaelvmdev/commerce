import { Inject, Injectable, Logger } from '@nestjs/common';
import { CommandBus, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  AnnulSalesOrderInvoiceCommand,
  IssueSalesOrderInvoiceCommand,
} from '../../billing/application/sales-order-invoices';
import {
  CreditMarketplaceReceivableCommand,
  OpenMarketplaceReceivableCommand,
} from '../../receivables/application/marketplace-receivables';
import {
  CancelMarketplaceSalesOrderCommand,
  CreateMarketplaceSalesOrderCommand,
  type MarketplaceSalesOrderRef,
} from '../../sales/application/marketplace-orders';
import { desiredOffer, needsPush, retryDelayMs } from '../domain/listing';
import { type MarketplaceAccount } from '../domain/marketplace-account';
import { buildSale, type MarketplaceOrderData, orderTotal, readOrderData } from '../domain/marketplace-order';
import {
  LISTING_REPOSITORY,
  type ListingRepository,
  MARKETPLACE_ACCOUNT_REPOSITORY,
  MARKETPLACE_GATEWAYS,
  MARKETPLACE_ORDER_REPOSITORY,
  MARKETPLACE_REFERENCE_DATA,
  type MarketplaceAccountRepository,
  type MarketplaceGateway,
  type MarketplaceGateways,
  type MarketplaceOrderRecord,
  type MarketplaceOrderRepository,
  type MarketplaceReferenceData,
  type OfferResult,
  type OfferUpdate,
} from './ports';

const OFFER_BATCH = 100;
const LISTINGS_PER_RUN = 2_000;
const ORDERS_PER_RUN = 50;
const SHIPMENTS_PER_RUN = 50;

const errorText = (error: DomainError) => `${error.code}: ${error.message}`.slice(0, 300);
const thrownText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

export type ProcessOutcome = 'imported' | 'cancelled' | 'failed' | 'duplicate';

/**
 * Pasa un pedido del marketplace a pedido de venta, comprobante y cuenta por cobrar (doc 18 §5.2),
 * o lo anula si se pidió su cancelación (§5.3). Cada paso es idempotente, así que un reintento
 * retoma donde quedó. Un fallo deja el motivo y la próxima hora de reintento.
 */
@Injectable()
export class MarketplaceOrderProcessor {
  constructor(
    @Inject(MARKETPLACE_ORDER_REPOSITORY) private readonly orders: MarketplaceOrderRepository,
    @Inject(LISTING_REPOSITORY) private readonly listings: ListingRepository,
    @Inject(MARKETPLACE_REFERENCE_DATA) private readonly reference: MarketplaceReferenceData,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async process(
    record: MarketplaceOrderRecord,
    account: MarketplaceAccount,
  ): Promise<Result<ProcessOutcome, DomainError>> {
    if (record.status === 'cancelled') return ok('duplicate');
    if (record.cancelReason !== null) return this.cancel(record, account, record.cancelReason);
    if (record.status === 'imported') return ok('duplicate');
    const result = await this.import(record, account);
    if (!result.ok) await this.fail(record, result.error, false);
    return result;
  }

  private async import(
    record: MarketplaceOrderRecord,
    account: MarketplaceAccount,
  ): Promise<Result<ProcessOutcome, DomainError>> {
    const data = readOrderData(record.payload);
    if (!data.ok) return data;
    let salesOrderId = record.salesOrderId;
    if (salesOrderId === null) {
      const created = await this.createSalesOrder(record, account, data.value);
      if (!created.ok) return created;
      salesOrderId = created.value.salesOrderId;
      await this.orders.linkSalesOrder(record.id, salesOrderId);
    }
    const invoice: Result<unknown, DomainError> = await this.commandBus.execute(
      new IssueSalesOrderInvoiceCommand(salesOrderId),
    );
    if (!invoice.ok) return invoice;
    const receivable: Result<unknown, DomainError> = await this.commandBus.execute(
      new OpenMarketplaceReceivableCommand({
        provider: account.receivableProvider,
        externalOrderId: record.externalOrderId,
        salesOrderId,
        currency: 'PEN',
        amountCents: orderTotal(data.value),
        commissionCents: data.value.commissionCents,
        chargedAt: record.placedAt,
      }),
    );
    if (!receivable.ok) return receivable;
    await this.orders.markImported(record.id, salesOrderId);
    return ok('imported');
  }

  private async createSalesOrder(
    record: MarketplaceOrderRecord,
    account: MarketplaceAccount,
    data: MarketplaceOrderData,
  ): Promise<Result<MarketplaceSalesOrderRef, DomainError>> {
    const now = this.clock.now();
    const rate = await this.reference.igvRateBasisPoints(limaDate(now));
    if (rate === null) {
      return err(DomainError.conflict('marketplaces.igv_rate_missing', 'No hay una tasa de IGV vigente'));
    }
    const input = {
      accountCode: account.code,
      marketplaceOrderId: record.id,
      data,
      matches: await this.listings.matchSkus(
        account.id,
        data.lines.map((line) => line.externalSku),
      ),
      ubigeo: await this.reference.ubigeo(data.shipTo.ubigeoCode),
      igvBasisPoints: rate,
      receivedAt: now,
    };
    // Primero se valida (sin gastar un número del correlativo); luego se numera.
    const checked = buildSale({ ...input, number: '' });
    if (!checked.ok) return checked;
    const sequence = await this.orders.nextSalesOrderNumber();
    const sale = { ...checked.value, number: `MKT-${String(sequence).padStart(6, '0')}` };
    return this.commandBus.execute(new CreateMarketplaceSalesOrderCommand(sale));
  }

  /** Anula el pedido de venta, su comprobante y la cuenta por cobrar; ya despachado → 409. */
  async cancel(
    record: MarketplaceOrderRecord,
    account: MarketplaceAccount,
    reason: string,
  ): Promise<Result<ProcessOutcome, DomainError>> {
    if (record.status === 'cancelled') return ok('duplicate');
    const now = this.clock.now();
    if (record.salesOrderId !== null) {
      const steps: (() => Promise<Result<unknown, DomainError>>)[] = [
        () =>
          this.commandBus.execute(
            new CancelMarketplaceSalesOrderCommand(record.salesOrderId as string, reason),
          ),
        () =>
          this.commandBus.execute(
            new AnnulSalesOrderInvoiceCommand(
              record.salesOrderId as string,
              `${account.code} ${record.externalOrderId}`,
              reason,
            ),
          ),
        async () => {
          const credited: Result<unknown, DomainError> = await this.commandBus.execute(
            new CreditMarketplaceReceivableCommand(account.receivableProvider, record.externalOrderId, now),
          );
          // Sin cuenta por cobrar: el pedido no llegó a importarse del todo.
          return !credited.ok && credited.error.code === 'receivables.charge_not_found' ? ok(null) : credited;
        },
      ];
      for (const step of steps) {
        const done = await step();
        if (!done.ok) {
          await this.fail(record, done.error, true);
          return done;
        }
      }
    }
    await this.orders.markCancelled(record.id, reason, now);
    return ok('cancelled');
  }

  private async fail(record: MarketplaceOrderRecord, error: DomainError, keepStatus: boolean): Promise<void> {
    const now = this.clock.now();
    await this.orders.markFailed(
      record.id,
      errorText(error),
      new Date(now.getTime() + retryDelayMs(record.attempts + 1)),
      keepStatus,
    );
  }
}

// ─── Comandos ───────────────────────────────────────────────────────────────

const orderNotFound = () =>
  err(DomainError.notFound('marketplaces.order_not_found', 'El pedido de marketplace no existe'));

export interface OrderOutcomeRef {
  readonly id: string;
  readonly outcome: ProcessOutcome;
}

/** Registro a mano de un pedido pagado en un marketplace sin API (doc 18 §5.1). */
export class RegisterMarketplaceOrderCommand {
  constructor(
    readonly accountId: string,
    readonly data: unknown,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(RegisterMarketplaceOrderCommand)
export class RegisterMarketplaceOrderHandler implements ICommandHandler<
  RegisterMarketplaceOrderCommand,
  Result<OrderOutcomeRef, DomainError>
> {
  constructor(
    @Inject(MARKETPLACE_ACCOUNT_REPOSITORY) private readonly accounts: MarketplaceAccountRepository,
    @Inject(MARKETPLACE_ORDER_REPOSITORY) private readonly orders: MarketplaceOrderRepository,
    private readonly processor: MarketplaceOrderProcessor,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: RegisterMarketplaceOrderCommand): Promise<Result<OrderOutcomeRef, DomainError>> {
    const account = await this.accounts.findById(command.accountId);
    if (account === null) {
      return err(
        DomainError.notFound('marketplaces.account_not_found', 'La cuenta de marketplace no existe'),
      );
    }
    if (!account.snapshot().isActive) {
      return err(DomainError.businessRule('marketplaces.account_inactive', 'La cuenta está inactiva'));
    }
    const data = readOrderData(command.data);
    if (!data.ok) return data;
    if (data.value.status !== 'paid') {
      return err(
        DomainError.validation('marketplaces.invalid_order', 'Solo se registran pedidos pagados', {
          issues: [{ field: 'status', message: 'Debe ser paid' }],
        }),
      );
    }
    const record = newRecord(this.ids.next(), account.id, data.value, 'manual', this.clock.now());
    if (!(await this.orders.insert(record, command.staff.userId))) {
      return err(
        DomainError.conflict('marketplaces.order_exists', 'Ese pedido ya está registrado en la cuenta', {
          externalOrderId: data.value.externalOrderId,
        }),
      );
    }
    const processed = await this.processor.process(record, account);
    return ok({ id: record.id, outcome: processed.ok ? processed.value : 'failed' });
  }
}

/** Reintento manual de un pedido fallido (o de su anulación pendiente). */
export class RetryMarketplaceOrderCommand {
  constructor(readonly id: string) {}
}

@CommandHandler(RetryMarketplaceOrderCommand)
export class RetryMarketplaceOrderHandler implements ICommandHandler<
  RetryMarketplaceOrderCommand,
  Result<OrderOutcomeRef, DomainError>
> {
  constructor(
    @Inject(MARKETPLACE_ACCOUNT_REPOSITORY) private readonly accounts: MarketplaceAccountRepository,
    @Inject(MARKETPLACE_ORDER_REPOSITORY) private readonly orders: MarketplaceOrderRepository,
    private readonly processor: MarketplaceOrderProcessor,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ id }: RetryMarketplaceOrderCommand): Promise<Result<OrderOutcomeRef, DomainError>> {
    const record = await this.orders.findById(id);
    if (record === null) return orderNotFound();
    const pending =
      record.status === 'received' || record.status === 'failed' || record.cancelReason !== null;
    if (record.status === 'cancelled' || !pending) {
      return err(DomainError.conflict('marketplaces.order_not_pending', 'El pedido no tiene nada pendiente'));
    }
    const account = (await this.accounts.findById(record.accountId)) as MarketplaceAccount;
    await this.orders.resetAttempts(id, this.clock.now());
    const processed = await this.processor.process({ ...record, attempts: 0 }, account);
    if (!processed.ok) return processed;
    return ok({ id, outcome: processed.value });
  }
}

/** Cancelación registrada a mano (marketplaces sin API); ya despachado → 409. */
export class CancelMarketplaceOrderCommand {
  constructor(
    readonly id: string,
    readonly reason: string,
  ) {}
}

@CommandHandler(CancelMarketplaceOrderCommand)
export class CancelMarketplaceOrderHandler implements ICommandHandler<
  CancelMarketplaceOrderCommand,
  Result<OrderOutcomeRef, DomainError>
> {
  constructor(
    @Inject(MARKETPLACE_ACCOUNT_REPOSITORY) private readonly accounts: MarketplaceAccountRepository,
    @Inject(MARKETPLACE_ORDER_REPOSITORY) private readonly orders: MarketplaceOrderRepository,
    private readonly processor: MarketplaceOrderProcessor,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CancelMarketplaceOrderCommand): Promise<Result<OrderOutcomeRef, DomainError>> {
    const reason = command.reason.trim();
    if (reason.length < 3 || reason.length > 250) {
      return err(
        DomainError.validation('marketplaces.invalid_reason', 'Indica el motivo (de 3 a 250 caracteres)'),
      );
    }
    const record = await this.orders.findById(command.id);
    if (record === null) return orderNotFound();
    if (record.status === 'cancelled') {
      return err(DomainError.conflict('marketplaces.order_cancelled', 'El pedido ya está cancelado'));
    }
    const account = (await this.accounts.findById(record.accountId)) as MarketplaceAccount;
    await this.orders.requestCancel(record.id, reason, this.clock.now());
    const cancelled = await this.processor.cancel(
      { ...record, cancelReason: reason, attempts: 0 },
      account,
      reason,
    );
    if (!cancelled.ok) return cancelled;
    return ok({ id: record.id, outcome: cancelled.value });
  }
}

export interface SyncReport {
  readonly accounts: number;
  /** Cuentas activas sin adaptador (pedidos y stock a mano). */
  readonly withoutAdapter: number;
  readonly orders: { fetched: number; invalid: number; imported: number; cancelled: number; failed: number };
  readonly offers: { pushed: number; failed: number; unchanged: number };
  readonly shipments: { reported: number; failed: number };
  readonly errors: number;
}

/**
 * Sincronización de los marketplaces (**Vercel Cron** cada 5 min, doc 18 §4 y §5): importa los
 * pedidos nuevos desde el cursor de cada cuenta, pasa a pedido de venta lo pendiente (también los
 * registrados a mano y los reintentos), envía las ofertas que cambiaron e informa los despachos.
 */
export class RunMarketplaceSyncCommand {}

@CommandHandler(RunMarketplaceSyncCommand)
export class RunMarketplaceSyncHandler implements ICommandHandler<RunMarketplaceSyncCommand, SyncReport> {
  private readonly logger = new Logger(RunMarketplaceSyncHandler.name);

  constructor(
    @Inject(MARKETPLACE_ACCOUNT_REPOSITORY) private readonly accounts: MarketplaceAccountRepository,
    @Inject(LISTING_REPOSITORY) private readonly listings: ListingRepository,
    @Inject(MARKETPLACE_ORDER_REPOSITORY) private readonly orders: MarketplaceOrderRepository,
    @Inject(MARKETPLACE_GATEWAYS) private readonly gateways: MarketplaceGateways,
    private readonly processor: MarketplaceOrderProcessor,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<SyncReport> {
    const accounts = await this.accounts.listActive();
    const byId = new Map(accounts.map((account) => [account.id, account]));
    const orders = { fetched: 0, invalid: 0, imported: 0, cancelled: 0, failed: 0 };
    const offers = { pushed: 0, failed: 0, unchanged: 0 };
    const shipments = { reported: 0, failed: 0 };
    let errors = 0;
    let withoutAdapter = 0;

    for (const account of accounts) {
      const gateway = this.gateways.for(account.snapshot().provider);
      if (gateway === null) {
        withoutAdapter += 1;
        continue;
      }
      try {
        const fetched = await this.fetch(account, gateway);
        orders.fetched += fetched.fetched;
        orders.invalid += fetched.invalid;
      } catch (error) {
        errors += 1;
        this.logger.warn(`Marketplace ${account.code}: no se pudieron traer pedidos (${thrownText(error)})`);
      }
    }

    for (const record of await this.orders.due(this.clock.now(), ORDERS_PER_RUN)) {
      const account = byId.get(record.accountId);
      if (account === undefined) continue;
      const result = await this.processor.process(record, account);
      if (!result.ok || result.value === 'failed') orders.failed += 1;
      else if (result.value === 'imported') orders.imported += 1;
      else if (result.value === 'cancelled') orders.cancelled += 1;
    }

    for (const account of accounts) {
      const gateway = this.gateways.for(account.snapshot().provider);
      if (gateway === null) continue;
      try {
        const pushed = await this.pushOffers(account, gateway);
        offers.pushed += pushed.pushed;
        offers.failed += pushed.failed;
        offers.unchanged += pushed.unchanged;
      } catch (error) {
        errors += 1;
        this.logger.warn(`Marketplace ${account.code}: no se pudo enviar la oferta (${thrownText(error)})`);
      }
    }

    for (const shipment of await this.orders.shipmentsToReport(SHIPMENTS_PER_RUN)) {
      const gateway = this.gateways.for(shipment.account.provider);
      if (gateway === null) continue;
      try {
        await gateway.confirmShipment(shipment.account, shipment.notice);
        await this.orders.markShipmentReported(shipment.marketplaceOrderId, this.clock.now());
        shipments.reported += 1;
      } catch (error) {
        shipments.failed += 1;
        this.logger.warn(
          `Marketplace ${shipment.account.code}: no se pudo informar el despacho de ${shipment.notice.externalOrderId} (${thrownText(error)})`,
        );
      }
    }

    return { accounts: accounts.length, withoutAdapter, orders, offers, shipments, errors };
  }

  /** Trae los pedidos desde el cursor: nuevos se guardan; los cancelados piden su anulación. */
  private async fetch(
    account: MarketplaceAccount,
    gateway: MarketplaceGateway,
  ): Promise<{ fetched: number; invalid: number }> {
    const s = account.snapshot();
    const page = await gateway.fetchOrders({ code: s.code, provider: s.provider }, s.orderCursor);
    let invalid = 0;
    for (const raw of page.orders) {
      const data = readOrderData(raw);
      if (!data.ok) {
        invalid += 1;
        this.logger.warn(`Marketplace ${s.code}: pedido inválido (${errorText(data.error)})`);
        continue;
      }
      const existing = await this.orders.findByExternal(account.id, data.value.externalOrderId);
      if (existing === null) {
        const now = this.clock.now();
        const record = newRecord(this.ids.next(), account.id, data.value, 'api', now);
        await this.orders.insert(record, null);
        if (data.value.status === 'cancelled') {
          await this.orders.markCancelled(
            record.id,
            data.value.cancelReason ?? 'Cancelado en el marketplace',
            now,
          );
        }
      } else if (
        data.value.status === 'cancelled' &&
        existing.status !== 'cancelled' &&
        existing.cancelReason === null
      ) {
        await this.orders.requestCancel(
          existing.id,
          data.value.cancelReason ?? 'Cancelado en el marketplace',
          this.clock.now(),
        );
      }
    }
    await this.accounts.recordOrderSync(account.id, page.cursor, this.clock.now());
    return { fetched: page.orders.length, invalid };
  }

  /** Envía en lotes solo las ofertas que cambiaron (o que toca reintentar). */
  private async pushOffers(
    account: MarketplaceAccount,
    gateway: MarketplaceGateway,
  ): Promise<{ pushed: number; failed: number; unchanged: number }> {
    const s = account.snapshot();
    const now = this.clock.now();
    const candidates = await this.listings.withFacts(account, now, LISTINGS_PER_RUN);
    let failed = 0;
    let unchanged = 0;
    const toPush: { id: string; offer: OfferUpdate }[] = [];
    for (const { listing, facts } of candidates) {
      const desired = desiredOffer(facts, s.stockBufferUnits, listing.status);
      if (
        !needsPush({
          published: { stock: listing.publishedStock, priceCents: listing.publishedPriceCents },
          desired,
          syncStatus: listing.syncStatus,
          nextSyncAt: listing.nextSyncAt,
          now,
        })
      ) {
        unchanged += 1;
        continue;
      }
      if (desired.priceCents === null) {
        failed += 1;
        await this.listings.recordFailed(
          listing.id,
          'La variante no tiene precio vigente en la lista de la cuenta',
          now,
        );
        continue;
      }
      toPush.push({
        id: listing.id,
        offer: {
          externalSku: listing.externalSku,
          externalListingId: listing.externalListingId,
          stock: desired.stock,
          priceCents: desired.priceCents,
        },
      });
    }
    let pushed = 0;
    for (let start = 0; start < toPush.length; start += OFFER_BATCH) {
      const batch = toPush.slice(start, start + OFFER_BATCH);
      let results: Map<string, OfferResult>;
      try {
        const answer = await gateway.pushOffers(
          { code: s.code, provider: s.provider },
          batch.map((item) => item.offer),
        );
        results = new Map(answer.map((result) => [result.externalSku, result]));
      } catch (error) {
        for (const item of batch) await this.listings.recordFailed(item.id, thrownText(error), now);
        failed += batch.length;
        continue;
      }
      for (const item of batch) {
        const result = results.get(item.offer.externalSku);
        if (result === undefined || !result.ok) {
          failed += 1;
          await this.listings.recordFailed(
            item.id,
            result === undefined ? 'El marketplace no respondió por este SKU' : result.error.slice(0, 300),
            now,
          );
        } else {
          pushed += 1;
          await this.listings.recordPushed(
            item.id,
            { stock: item.offer.stock, priceCents: item.offer.priceCents },
            result.externalListingId ?? item.offer.externalListingId,
            now,
          );
        }
      }
    }
    await this.accounts.recordOfferSync(account.id, now);
    return { pushed, failed, unchanged };
  }
}

function newRecord(
  id: string,
  accountId: string,
  data: MarketplaceOrderData,
  source: 'api' | 'manual',
  now: Date,
): MarketplaceOrderRecord {
  return {
    id,
    accountId,
    externalOrderId: data.externalOrderId,
    source,
    status: 'received',
    payload: data,
    placedAt: new Date(data.placedAt),
    totalCents: orderTotal(data),
    salesOrderId: null,
    attempts: 0,
    nextAttemptAt: now,
    lastError: null,
    cancelledAt: null,
    cancelReason: null,
    shipmentReportedAt: null,
  };
}
