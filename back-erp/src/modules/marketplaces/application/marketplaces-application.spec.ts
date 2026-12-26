import { type CommandBus } from '@nestjs/cqrs';
import { ConcurrencyConflictError, DomainError, err, FixedClock, ok } from '@commerce/kernel';

import { SequentialIds } from '../../../../test/support/iam-fakes';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  type AnnulSalesOrderInvoiceCommand,
  IssueSalesOrderInvoiceCommand,
} from '../../billing/application/sales-order-invoices';
import {
  type CreditMarketplaceReceivableCommand,
  type OpenMarketplaceReceivableCommand,
} from '../../receivables/application/marketplace-receivables';
import {
  CancelMarketplaceSalesOrderCommand,
  CreateMarketplaceSalesOrderCommand,
} from '../../sales/application/marketplace-orders';
import { type OfferFacts } from '../domain/listing';
import { MarketplaceAccount } from '../domain/marketplace-account';
import { type LineMatch } from '../domain/marketplace-order';
import {
  CreateListingHandler,
  CreateMarketplaceAccountHandler,
  CreateListingCommand,
  CreateMarketplaceAccountCommand,
  UpdateListingCommand,
  UpdateListingHandler,
  UpdateMarketplaceAccountCommand,
  UpdateMarketplaceAccountHandler,
} from './account-commands';
import {
  type FetchedOrders,
  type GatewayAccount,
  type ListingCreateOutcome,
  type ListingRecord,
  type ListingRepository,
  type ListingWithFacts,
  type MarketplaceAccountRepository,
  type MarketplaceGateway,
  type MarketplaceGateways,
  type MarketplaceOrderRecord,
  type MarketplaceOrderRepository,
  type MarketplaceReferenceData,
  type OfferResult,
  type OfferUpdate,
  type ShipmentNotice,
  type ShipmentToReport,
} from './ports';
import {
  CancelMarketplaceOrderCommand,
  CancelMarketplaceOrderHandler,
  MarketplaceOrderProcessor,
  RegisterMarketplaceOrderCommand,
  RegisterMarketplaceOrderHandler,
  RetryMarketplaceOrderCommand,
  RetryMarketplaceOrderHandler,
  RunMarketplaceSyncHandler,
} from './sync-commands';

const NOW = new Date('2026-12-20T15:00:00.000Z');
const STAFF = { userId: 'u1' } as AuthenticatedStaff;

const order = (overrides: Record<string, unknown> = {}) => ({
  externalOrderId: 'ORD-1',
  placedAt: '2026-12-20T14:00:00.000Z',
  buyer: { documentType: 'dni', documentNumber: '12345678', name: 'Ana Pérez', email: 'ana@example.com' },
  shipTo: {
    recipientName: 'Ana Pérez',
    phone: '987654321',
    ubigeoCode: '150122',
    addressLine1: 'Av. Larco 123',
  },
  shippingCents: 0,
  commissionCents: 500,
  lines: [{ externalSku: 'POLO-M', quantity: 1, unitPriceCents: 5_900, discountCents: 0 }],
  ...overrides,
});

class FakeAccounts implements MarketplaceAccountRepository {
  readonly rows = new Map<string, MarketplaceAccount>();
  usableLists = new Set<string>(['list-ok']);
  orderSyncs: { accountId: string; cursor: string | null }[] = [];
  offerSyncs: string[] = [];

  async findById(id: string) {
    return Promise.resolve(this.rows.get(id) ?? null);
  }
  async listActive() {
    return Promise.resolve([...this.rows.values()].filter((a) => a.snapshot().isActive));
  }
  async create(account: MarketplaceAccount) {
    if ([...this.rows.values()].some((a) => a.code === account.code)) return Promise.resolve(false);
    this.rows.set(account.id, account);
    return Promise.resolve(true);
  }
  async save(account: MarketplaceAccount, expectedVersion: number) {
    if (expectedVersion === 99) throw new ConcurrencyConflictError('MarketplaceAccount', account.id);
    this.rows.set(account.id, account);
    return Promise.resolve();
  }
  async priceListUsable(id: string) {
    return Promise.resolve(this.usableLists.has(id));
  }
  async recordOrderSync(accountId: string, cursor: string | null) {
    this.orderSyncs.push({ accountId, cursor });
    const account = this.rows.get(accountId);
    if (account !== undefined) {
      this.rows.set(accountId, MarketplaceAccount.restore({ ...account.snapshot(), orderCursor: cursor }));
    }
    return Promise.resolve();
  }
  async recordOfferSync(accountId: string) {
    this.offerSyncs.push(accountId);
    return Promise.resolve();
  }
}

class FakeListings implements ListingRepository {
  readonly rows = new Map<string, ListingRecord>();
  facts = new Map<string, OfferFacts>();
  skus = new Map<string, string>([['variant-1', 'POLO-ROJ-M']]);
  matches = new Map<string, LineMatch>([
    ['POLO-M', { variantId: 'variant-1', sku: 'POLO-ROJ-M', name: 'Polo rojo M', taxCategory: 'gravado' }],
  ]);
  pushed: string[] = [];
  failed: { id: string; error: string }[] = [];

  async findById(id: string) {
    return Promise.resolve(this.rows.get(id) ?? null);
  }
  async variantSku(variantId: string) {
    return Promise.resolve(this.skus.get(variantId) ?? null);
  }
  async create(listing: ListingRecord): Promise<ListingCreateOutcome> {
    const rows = [...this.rows.values()].filter((r) => r.accountId === listing.accountId);
    if (rows.some((r) => r.variantId === listing.variantId)) return Promise.resolve('variant_taken');
    if (rows.some((r) => r.externalSku === listing.externalSku)) return Promise.resolve('sku_taken');
    this.rows.set(listing.id, listing);
    return Promise.resolve('created');
  }
  async update(
    id: string,
    expectedVersion: number,
    changes: { status: ListingRecord['status']; externalSku: string; externalListingId: string | null },
  ) {
    const row = this.rows.get(id);
    if (row === undefined || row.version !== expectedVersion)
      return Promise.resolve('version_mismatch' as const);
    if ([...this.rows.values()].some((r) => r.id !== id && r.externalSku === changes.externalSku)) {
      return Promise.resolve('sku_taken' as const);
    }
    this.rows.set(id, { ...row, ...changes, syncStatus: 'pending', version: row.version + 1 });
    return Promise.resolve('updated' as const);
  }
  async withFacts(account: MarketplaceAccount): Promise<ListingWithFacts[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((r) => r.accountId === account.id)
        .map((listing) => ({
          listing,
          facts: this.facts.get(listing.id) ?? { onlineAvailable: 0, sellable: true, priceCents: null },
        })),
    );
  }
  async recordPushed(
    id: string,
    offer: { stock: number; priceCents: number },
    externalListingId: string | null,
  ) {
    const row = this.rows.get(id) as ListingRecord;
    this.rows.set(id, {
      ...row,
      publishedStock: offer.stock,
      publishedPriceCents: offer.priceCents,
      externalListingId,
      syncStatus: 'synced',
    });
    this.pushed.push(id);
    return Promise.resolve();
  }
  async recordFailed(id: string, error: string) {
    const row = this.rows.get(id) as ListingRecord;
    this.rows.set(id, { ...row, syncStatus: 'failed', nextSyncAt: new Date(NOW.getTime() + 60_000) });
    this.failed.push({ id, error });
    return Promise.resolve();
  }
  async matchSkus(_accountId: string, skus: readonly string[]) {
    return Promise.resolve(new Map([...this.matches].filter(([sku]) => skus.includes(sku))));
  }
}

class FakeOrders implements MarketplaceOrderRepository {
  readonly rows = new Map<string, MarketplaceOrderRecord & { createdBy: string | null }>();
  seq = 0;
  reported: string[] = [];
  shipments: ShipmentToReport[] = [];

  private patch(id: string, changes: Partial<MarketplaceOrderRecord>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...changes });
    return Promise.resolve();
  }
  async findById(id: string) {
    return Promise.resolve(this.rows.get(id) ?? null);
  }
  async findByExternal(accountId: string, externalOrderId: string) {
    return Promise.resolve(
      [...this.rows.values()].find(
        (r) => r.accountId === accountId && r.externalOrderId === externalOrderId,
      ) ?? null,
    );
  }
  async insert(order: MarketplaceOrderRecord, createdBy: string | null) {
    if (await this.findByExternal(order.accountId, order.externalOrderId)) return false;
    this.rows.set(order.id, { ...order, createdBy });
    return true;
  }
  async due(now: Date) {
    return Promise.resolve(
      [...this.rows.values()].filter(
        (r) =>
          r.nextAttemptAt <= now &&
          (r.status === 'received' ||
            r.status === 'failed' ||
            (r.status === 'imported' && r.cancelReason !== null)),
      ),
    );
  }
  async nextSalesOrderNumber() {
    return Promise.resolve(++this.seq);
  }
  markImported(id: string, salesOrderId: string) {
    return this.patch(id, { status: 'imported', salesOrderId, lastError: null });
  }
  markFailed(id: string, error: string, nextAttemptAt: Date, keepStatus: boolean) {
    const row = this.rows.get(id) as MarketplaceOrderRecord;
    return this.patch(id, {
      ...(keepStatus ? {} : { status: 'failed' as const }),
      lastError: error,
      nextAttemptAt,
      attempts: row.attempts + 1,
    });
  }
  linkSalesOrder(id: string, salesOrderId: string) {
    return this.patch(id, { salesOrderId });
  }
  requestCancel(id: string, reason: string, now: Date) {
    return this.patch(id, { cancelReason: reason, attempts: 0, nextAttemptAt: now });
  }
  markCancelled(id: string, reason: string, at: Date) {
    return this.patch(id, { status: 'cancelled', cancelReason: reason, cancelledAt: at });
  }
  resetAttempts(id: string, now: Date) {
    return this.patch(id, { attempts: 0, nextAttemptAt: now });
  }
  async shipmentsToReport() {
    return Promise.resolve(this.shipments);
  }
  async markShipmentReported(id: string) {
    this.reported.push(id);
    return Promise.resolve();
  }
}

/** Marketplace en memoria (el de `infrastructure/` no se importa desde `application/`). */
class FakeGateway implements MarketplaceGateway {
  private readonly offers = new Map<string, OfferUpdate & { externalListingId: string }>();
  private readonly queue: unknown[] = [];
  private readonly shipments: ShipmentNotice[] = [];
  private readonly failing = new Set<string>();
  private fetchFailures = 0;

  async pushOffers(
    _account: GatewayAccount,
    offers: readonly OfferUpdate[],
  ): Promise<readonly OfferResult[]> {
    return Promise.resolve(
      offers.map((offer): OfferResult => {
        if (this.failing.has(offer.externalSku))
          return { externalSku: offer.externalSku, ok: false, error: 'Rechazado' };
        const externalListingId = offer.externalListingId ?? `FAKE-${offer.externalSku}`;
        this.offers.set(offer.externalSku, { ...offer, externalListingId });
        return { externalSku: offer.externalSku, ok: true, externalListingId };
      }),
    );
  }
  async fetchOrders(_account: GatewayAccount, cursor: string | null): Promise<FetchedOrders> {
    if (this.fetchFailures > 0) {
      this.fetchFailures -= 1;
      throw new Error('Marketplace no disponible');
    }
    const from = cursor === null ? 0 : Number(cursor);
    return Promise.resolve({ orders: this.queue.slice(from), cursor: String(this.queue.length) });
  }
  async confirmShipment(_account: GatewayAccount, notice: ShipmentNotice): Promise<void> {
    this.shipments.push(notice);
    return Promise.resolve();
  }
  enqueueOrder(_code: string, order: unknown): void {
    this.queue.push(order);
  }
  offerOf(_code: string, sku: string) {
    return this.offers.get(sku);
  }
  shipmentsOf(_code: string): ShipmentNotice[] {
    return this.shipments;
  }
  failSku(sku: string): void {
    this.failing.add(sku);
  }
  failNextFetch(): void {
    this.fetchFailures = 1;
  }
}

const reference: MarketplaceReferenceData = {
  igvRateBasisPoints: () => Promise.resolve(1_800),
  ubigeo: (code) =>
    Promise.resolve(
      code === '150122' ? { department: 'LIMA', province: 'LIMA', district: 'MIRAFLORES' } : null,
    ),
};

function setup() {
  const clock = new FixedClock(NOW);
  const ids = new SequentialIds();
  const accounts = new FakeAccounts();
  const listings = new FakeListings();
  const orders = new FakeOrders();
  const fake = new FakeGateway();
  const gateways: MarketplaceGateways = { for: (provider) => (provider === 'fake' ? fake : null) };
  const executed: object[] = [];
  const failures = new Map<string, DomainError>();
  const commandBus = {
    execute: (command: object) => {
      executed.push(command);
      const failure = failures.get(command.constructor.name);
      if (failure !== undefined) return Promise.resolve(err(failure));
      if (command instanceof CreateMarketplaceSalesOrderCommand) {
        return Promise.resolve(
          ok({
            salesOrderId: 'so-1',
            number: command.order.number,
            status: 'in_fulfillment',
            pendingLines: 0,
            created: true,
          }),
        );
      }
      return Promise.resolve(ok('applied'));
    },
  } as unknown as CommandBus;
  const processor = new MarketplaceOrderProcessor(orders, listings, reference, commandBus, clock);
  const account = MarketplaceAccount.create({
    id: 'acc-1',
    code: 'FAL',
    provider: 'fake',
    name: 'Falabella',
    isActive: true,
    stockBufferUnits: 1,
    priceListId: null,
    settlementDays: 15,
  });
  if (!account.ok) throw new Error('cuenta inválida');
  accounts.rows.set('acc-1', account.value);
  return {
    clock,
    ids,
    accounts,
    listings,
    orders,
    fake,
    gateways,
    executed,
    failures,
    commandBus,
    processor,
    account: account.value,
    register: new RegisterMarketplaceOrderHandler(accounts, orders, processor, ids, clock),
    retry: new RetryMarketplaceOrderHandler(accounts, orders, processor, clock),
    cancel: new CancelMarketplaceOrderHandler(accounts, orders, processor, clock),
    sync: new RunMarketplaceSyncHandler(accounts, listings, orders, gateways, processor, ids, clock),
  };
}

const commandNames = (executed: object[]) => executed.map((c) => c.constructor.name);

describe('cuentas y publicaciones', () => {
  const settings = {
    name: 'Mercado Libre',
    isActive: true,
    stockBufferUnits: 0,
    priceListId: null,
    settlementDays: 10,
  };

  it('crea la cuenta; código repetido → 409; lista inutilizable → 422', async () => {
    const t = setup();
    const handler = new CreateMarketplaceAccountHandler(t.accounts, t.ids);
    const created = await handler.execute(
      new CreateMarketplaceAccountCommand({ ...settings, code: 'MLP', provider: 'mercadolibre' }),
    );
    expect(created.ok).toBe(true);
    const taken = await handler.execute(
      new CreateMarketplaceAccountCommand({ ...settings, code: 'fal', provider: 'fake' }),
    );
    expect(!taken.ok && taken.error.code).toBe('marketplaces.account_code_taken');
    const badList = await handler.execute(
      new CreateMarketplaceAccountCommand({
        ...settings,
        code: 'RIP',
        provider: 'ripley',
        priceListId: 'nope',
      }),
    );
    expect(!badList.ok && badList.error.code).toBe('marketplaces.price_list_not_found');
    const invalid = await handler.execute(
      new CreateMarketplaceAccountCommand({ ...settings, code: 'VD', provider: 'fake' }),
    );
    expect(!invalid.ok && invalid.error.code).toBe('marketplaces.invalid_account');
  });

  it('actualiza con concurrencia optimista', async () => {
    const t = setup();
    const handler = new UpdateMarketplaceAccountHandler(t.accounts);
    const updated = await handler.execute(
      new UpdateMarketplaceAccountCommand('acc-1', 0, { ...settings, priceListId: 'list-ok' }),
    );
    expect(updated).toEqual({ ok: true, value: { id: 'acc-1', version: 1 } });
    const stale = await handler.execute(new UpdateMarketplaceAccountCommand('acc-1', 0, settings));
    expect(!stale.ok && stale.error.code).toBe('marketplaces.version_mismatch');
    const missing = await handler.execute(new UpdateMarketplaceAccountCommand('nope', 0, settings));
    expect(!missing.ok && missing.error.code).toBe('marketplaces.account_not_found');
    const invalid = await handler.execute(
      new UpdateMarketplaceAccountCommand('acc-1', 1, { ...settings, name: 'X' }),
    );
    expect(!invalid.ok && invalid.error.code).toBe('marketplaces.invalid_account');
    const badList = await handler.execute(
      new UpdateMarketplaceAccountCommand('acc-1', 1, { ...settings, priceListId: 'nope' }),
    );
    expect(!badList.ok && badList.error.code).toBe('marketplaces.price_list_not_found');
    t.accounts.rows.get('acc-1')?.update(settings);
    const conflict = await new UpdateMarketplaceAccountHandler({
      ...t.accounts,
      findById: () => Promise.resolve(MarketplaceAccount.restore({ ...t.account.snapshot(), version: 99 })),
      priceListUsable: () => Promise.resolve(true),
      save: (account: MarketplaceAccount, v: number) => t.accounts.save(account, v),
    } as unknown as MarketplaceAccountRepository).execute(
      new UpdateMarketplaceAccountCommand('acc-1', 99, settings),
    );
    expect(!conflict.ok && conflict.error.code).toBe('marketplaces.version_mismatch');
  });

  it('publica una variante con el SKU propio por defecto y mapea los conflictos', async () => {
    const t = setup();
    const handler = new CreateListingHandler(t.accounts, t.listings, t.ids, t.clock);
    const input = {
      variantId: 'variant-1',
      externalSku: null,
      externalListingId: null,
      status: 'active' as const,
    };
    const created = await handler.execute(new CreateListingCommand('acc-1', input));
    if (!created.ok) throw new Error(created.error.message);
    expect(t.listings.rows.get(created.value.id)?.externalSku).toBe('POLO-ROJ-M');
    const again = await handler.execute(new CreateListingCommand('acc-1', input));
    expect(!again.ok && again.error.code).toBe('marketplaces.listing_exists');
    t.listings.skus.set('variant-2', 'POLO-AZU-M');
    const sameSku = await handler.execute(
      new CreateListingCommand('acc-1', { ...input, variantId: 'variant-2', externalSku: 'POLO-ROJ-M' }),
    );
    expect(!sameSku.ok && sameSku.error.code).toBe('marketplaces.external_sku_taken');
    const noVariant = await handler.execute(
      new CreateListingCommand('acc-1', { ...input, variantId: 'nope' }),
    );
    expect(!noVariant.ok && noVariant.error.code).toBe('marketplaces.variant_not_found');
    const noAccount = await handler.execute(new CreateListingCommand('nope', input));
    expect(!noAccount.ok && noAccount.error.code).toBe('marketplaces.account_not_found');
    const badStatus = await handler.execute(
      new CreateListingCommand('acc-1', { ...input, variantId: 'variant-2', status: 'deleted' as never }),
    );
    expect(!badStatus.ok && badStatus.error.code).toBe('marketplaces.invalid_listing_status');

    const update = new UpdateListingHandler(t.listings, t.clock);
    const changes = { status: 'paused' as const, externalSku: 'POLO-M', externalListingId: 'L-1' };
    const updated = await update.execute(new UpdateListingCommand(created.value.id, 0, changes));
    expect(updated.ok && updated.value.version).toBe(1);
    const stale = await update.execute(new UpdateListingCommand(created.value.id, 0, changes));
    expect(!stale.ok && stale.error.code).toBe('marketplaces.version_mismatch');
    const missing = await update.execute(new UpdateListingCommand('nope', 0, changes));
    expect(!missing.ok && missing.error.code).toBe('marketplaces.listing_not_found');
  });
});

describe('pedidos', () => {
  it('registra a mano: pedido de venta MKT, comprobante y cuenta por cobrar', async () => {
    const t = setup();
    const result = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    expect(result.ok && result.value.outcome).toBe('imported');
    expect(commandNames(t.executed)).toEqual([
      'CreateMarketplaceSalesOrderCommand',
      'IssueSalesOrderInvoiceCommand',
      'OpenMarketplaceReceivableCommand',
    ]);
    const create = t.executed[0] as CreateMarketplaceSalesOrderCommand;
    expect(create.order.number).toBe('MKT-000001');
    expect(create.order.payment.provider).toBe('fal');
    const receivable = t.executed[2] as OpenMarketplaceReceivableCommand;
    expect(receivable.input).toEqual(
      expect.objectContaining({
        provider: 'fal',
        externalOrderId: 'ORD-1',
        amountCents: 5_900,
        commissionCents: 500,
      }),
    );
    const [row] = [...t.orders.rows.values()];
    expect(row).toEqual(
      expect.objectContaining({ status: 'imported', salesOrderId: 'so-1', createdBy: 'u1' }),
    );

    const again = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    expect(!again.ok && again.error.code).toBe('marketplaces.order_exists');
  });

  it('rechaza cuentas inexistentes o inactivas, pedidos inválidos o cancelados', async () => {
    const t = setup();
    const missing = await t.register.execute(new RegisterMarketplaceOrderCommand('nope', order(), STAFF));
    expect(!missing.ok && missing.error.code).toBe('marketplaces.account_not_found');
    const invalid = await t.register.execute(
      new RegisterMarketplaceOrderCommand('acc-1', { lines: [] }, STAFF),
    );
    expect(!invalid.ok && invalid.error.code).toBe('marketplaces.invalid_order');
    const cancelled = await t.register.execute(
      new RegisterMarketplaceOrderCommand('acc-1', order({ status: 'cancelled' }), STAFF),
    );
    expect(!cancelled.ok && cancelled.error.code).toBe('marketplaces.invalid_order');
    t.account.update({ ...t.account.snapshot(), isActive: false });
    const inactive = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    expect(!inactive.ok && inactive.error.code).toBe('marketplaces.account_inactive');
  });

  it('un SKU sin publicación deja el pedido fallido sin gastar el correlativo; el reintento lo importa', async () => {
    const t = setup();
    t.listings.matches.clear();
    const result = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    expect(result.ok && result.value.outcome).toBe('failed');
    const [row] = [...t.orders.rows.values()];
    expect(row).toEqual(expect.objectContaining({ status: 'failed', attempts: 1 }));
    expect(row?.lastError).toContain('marketplaces.listing_not_found');
    expect(t.orders.seq).toBe(0);

    t.listings.matches.set('POLO-M', {
      variantId: 'variant-1',
      sku: 'POLO-ROJ-M',
      name: 'Polo rojo M',
      taxCategory: 'gravado',
    });
    const retried = await t.retry.execute(new RetryMarketplaceOrderCommand(row?.id as string));
    expect(retried.ok && retried.value.outcome).toBe('imported');
    const done = await t.retry.execute(new RetryMarketplaceOrderCommand(row?.id as string));
    expect(!done.ok && done.error.code).toBe('marketplaces.order_not_pending');
    const missing = await t.retry.execute(new RetryMarketplaceOrderCommand('nope'));
    expect(!missing.ok && missing.error.code).toBe('marketplaces.order_not_found');
  });

  it('sin tasa de IGV o si falla la factura, queda fallido y retoma desde el pedido de venta enlazado', async () => {
    const t = setup();
    const noRate = new MarketplaceOrderProcessor(
      t.orders,
      t.listings,
      { ...reference, igvRateBasisPoints: () => Promise.resolve(null) },
      t.commandBus,
      t.clock,
    );
    await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    const [row] = [...t.orders.rows.values()];
    const fresh = { ...(row as MarketplaceOrderRecord), status: 'received' as const, salesOrderId: null };
    const failed = await noRate.process(fresh, t.account);
    expect(!failed.ok && failed.error.code).toBe('marketplaces.igv_rate_missing');

    const t2 = setup();
    t2.failures.set(
      'IssueSalesOrderInvoiceCommand',
      DomainError.conflict('billing.igv_rate_missing', 'No hay una tasa de IGV vigente'),
    );
    const result = await t2.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    expect(result.ok && result.value.outcome).toBe('failed');
    const [saved] = [...t2.orders.rows.values()];
    expect(saved).toEqual(expect.objectContaining({ status: 'failed', salesOrderId: 'so-1' }));
    t2.failures.clear();
    t2.executed.length = 0;
    await t2.retry.execute(new RetryMarketplaceOrderCommand(saved?.id as string));
    expect(commandNames(t2.executed)).toEqual([
      'IssueSalesOrderInvoiceCommand',
      'OpenMarketplaceReceivableCommand',
    ]);
  });

  it('cancelar anula el pedido de venta, el comprobante y la cuenta por cobrar', async () => {
    const t = setup();
    const registered = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    if (!registered.ok) throw new Error(registered.error.message);
    t.executed.length = 0;
    const short = await t.cancel.execute(new CancelMarketplaceOrderCommand(registered.value.id, 'x'));
    expect(!short.ok && short.error.code).toBe('marketplaces.invalid_reason');
    const cancelled = await t.cancel.execute(
      new CancelMarketplaceOrderCommand(registered.value.id, 'Cliente desistió'),
    );
    expect(cancelled.ok && cancelled.value.outcome).toBe('cancelled');
    expect(commandNames(t.executed)).toEqual([
      'CancelMarketplaceSalesOrderCommand',
      'AnnulSalesOrderInvoiceCommand',
      'CreditMarketplaceReceivableCommand',
    ]);
    expect((t.executed[1] as AnnulSalesOrderInvoiceCommand).orderLabel).toBe('FAL ORD-1');
    expect((t.executed[2] as CreditMarketplaceReceivableCommand).provider).toBe('fal');
    expect(t.orders.rows.get(registered.value.id)?.status).toBe('cancelled');
    const again = await t.cancel.execute(new CancelMarketplaceOrderCommand(registered.value.id, 'Otra vez'));
    expect(!again.ok && again.error.code).toBe('marketplaces.order_cancelled');
    const missing = await t.cancel.execute(new CancelMarketplaceOrderCommand('nope', 'Cliente desistió'));
    expect(!missing.ok && missing.error.code).toBe('marketplaces.order_not_found');
  });

  it('despachado no se cancela (queda la solicitud); sin cuenta por cobrar se ignora', async () => {
    const t = setup();
    const registered = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    if (!registered.ok) throw new Error(registered.error.message);
    t.failures.set(
      'CancelMarketplaceSalesOrderCommand',
      DomainError.conflict('sales.order_already_shipped', 'El pedido ya salió'),
    );
    const shipped = await t.cancel.execute(
      new CancelMarketplaceOrderCommand(registered.value.id, 'Cliente desistió'),
    );
    expect(!shipped.ok && shipped.error.code).toBe('sales.order_already_shipped');
    expect(t.orders.rows.get(registered.value.id)).toEqual(
      expect.objectContaining({ status: 'imported', cancelReason: 'Cliente desistió', attempts: 1 }),
    );

    t.failures.clear();
    t.failures.set(
      'CreditMarketplaceReceivableCommand',
      DomainError.conflict('receivables.charge_not_found', 'Sin cuenta'),
    );
    const retried = await t.retry.execute(new RetryMarketplaceOrderCommand(registered.value.id));
    expect(retried.ok && retried.value.outcome).toBe('cancelled');
  });
});

describe('sincronización', () => {
  it('importa pedidos desde el cursor, envía ofertas que cambiaron e informa despachos', async () => {
    const t = setup();
    t.listings.rows.set('l1', {
      id: 'l1',
      accountId: 'acc-1',
      variantId: 'variant-1',
      externalSku: 'POLO-M',
      externalListingId: null,
      status: 'active',
      publishedStock: null,
      publishedPriceCents: null,
      publishedAt: null,
      syncStatus: 'pending',
      syncAttempts: 0,
      nextSyncAt: NOW,
      lastError: null,
      version: 0,
    });
    t.listings.rows.set('l2', {
      ...(t.listings.rows.get('l1') as ListingRecord),
      id: 'l2',
      externalSku: 'SIN-PRECIO',
    });
    t.listings.rows.set('l3', {
      ...(t.listings.rows.get('l1') as ListingRecord),
      id: 'l3',
      externalSku: 'RECHAZADO',
    });
    t.listings.facts.set('l1', { onlineAvailable: 6, sellable: true, priceCents: 5_900 });
    t.listings.facts.set('l3', { onlineAvailable: 6, sellable: true, priceCents: 1_000 });
    t.fake.failSku('RECHAZADO');
    t.fake.enqueueOrder('FAL', order());
    t.fake.enqueueOrder(
      'FAL',
      order({ externalOrderId: 'ORD-2', status: 'cancelled', cancelReason: 'Sin pago' }),
    );
    t.fake.enqueueOrder('FAL', { basura: true });
    t.orders.shipments = [
      {
        marketplaceOrderId: 'mo-x',
        account: { code: 'FAL', provider: 'fake' },
        notice: {
          externalOrderId: 'ORD-0',
          carrierName: 'Olva',
          trackingNumber: 'G-1',
          trackingUrl: null,
          dispatchedAt: NOW,
        },
      },
      {
        marketplaceOrderId: 'mo-y',
        account: { code: 'MLP', provider: 'mercadolibre' },
        notice: {
          externalOrderId: 'X',
          carrierName: null,
          trackingNumber: null,
          trackingUrl: null,
          dispatchedAt: NOW,
        },
      },
    ];

    const report = await t.sync.execute();
    expect(report).toEqual({
      accounts: 1,
      withoutAdapter: 0,
      orders: { fetched: 3, invalid: 1, imported: 1, cancelled: 0, failed: 0 },
      offers: { pushed: 1, failed: 2, unchanged: 0 },
      shipments: { reported: 1, failed: 0 },
      errors: 0,
    });
    expect(t.accounts.orderSyncs).toEqual([{ accountId: 'acc-1', cursor: '3' }]);
    expect(t.fake.offerOf('FAL', 'POLO-M')).toEqual(
      expect.objectContaining({ stock: 5, priceCents: 5_900, externalListingId: 'FAKE-POLO-M' }),
    );
    expect(t.listings.failed.map((f) => f.id).sort()).toEqual(['l2', 'l3']);
    expect(t.fake.shipmentsOf('FAL')).toHaveLength(1);
    expect(t.orders.reported).toEqual(['mo-x']);
    const cancelledOnArrival = await t.orders.findByExternal('acc-1', 'ORD-2');
    expect(cancelledOnArrival?.status).toBe('cancelled');

    // Segunda corrida: nada cambió; el pedido importado ahora llega cancelado.
    t.fake.enqueueOrder('FAL', order({ status: 'cancelled', cancelReason: 'Cliente desistió' }));
    t.orders.shipments = [];
    t.executed.length = 0;
    const second = await t.sync.execute();
    expect(second.orders).toEqual({ fetched: 1, invalid: 0, imported: 0, cancelled: 1, failed: 0 });
    // Las dos fallidas esperan su reintento: también cuentan como sin cambios.
    expect(second.offers).toEqual({ pushed: 0, failed: 0, unchanged: 3 });
    expect(commandNames(t.executed)).toContain('CancelMarketplaceSalesOrderCommand');
    expect(t.executed.some((c) => c instanceof IssueSalesOrderInvoiceCommand)).toBe(false);
    expect(t.executed.some((c) => c instanceof CancelMarketplaceSalesOrderCommand)).toBe(true);
  });

  it('una caída del marketplace no detiene la corrida; cuentas sin adaptador se saltan', async () => {
    const t = setup();
    const other = MarketplaceAccount.create({
      id: 'acc-2',
      code: 'MLP',
      provider: 'mercadolibre',
      name: 'Mercado Libre',
      isActive: true,
      stockBufferUnits: 0,
      priceListId: null,
      settlementDays: 10,
    });
    if (other.ok) t.accounts.rows.set('acc-2', other.value);
    t.fake.failNextFetch();
    t.listings.rows.set('l1', {
      id: 'l1',
      accountId: 'acc-1',
      variantId: 'variant-1',
      externalSku: 'POLO-M',
      externalListingId: null,
      status: 'active',
      publishedStock: null,
      publishedPriceCents: null,
      publishedAt: null,
      syncStatus: 'pending',
      syncAttempts: 0,
      nextSyncAt: NOW,
      lastError: null,
      version: 0,
    });
    t.listings.facts.set('l1', { onlineAvailable: 3, sellable: true, priceCents: 5_900 });
    const pushOffers = jest.spyOn(t.fake, 'pushOffers').mockRejectedValueOnce(new Error('timeout'));
    const report = await t.sync.execute();
    expect(report.withoutAdapter).toBe(1);
    expect(report.errors).toBe(1);
    expect(report.offers).toEqual({ pushed: 0, failed: 1, unchanged: 0 });
    expect(t.listings.failed).toEqual([{ id: 'l1', error: 'timeout' }]);
    pushOffers.mockRestore();
  });
});

const listingRow = (overrides: Partial<ListingRecord> = {}): ListingRecord => ({
  id: 'l1',
  accountId: 'acc-1',
  variantId: 'variant-1',
  externalSku: 'POLO-M',
  externalListingId: null,
  status: 'active',
  publishedStock: null,
  publishedPriceCents: null,
  publishedAt: null,
  syncStatus: 'pending',
  syncAttempts: 0,
  nextSyncAt: NOW,
  lastError: null,
  version: 0,
  ...overrides,
});

describe('casos límite', () => {
  it('valida el SKU, el id y el estado de una publicación y mapea lo que responde la BD', async () => {
    const t = setup();
    const create = new CreateListingHandler(t.accounts, t.listings, t.ids, t.clock);
    const input = {
      variantId: 'variant-1',
      externalSku: null,
      externalListingId: null,
      status: 'active' as const,
    };
    const badSku = await create.execute(new CreateListingCommand('acc-1', { ...input, externalSku: ' ' }));
    expect(!badSku.ok && badSku.error.code).toBe('marketplaces.invalid_external_sku');
    const badId = await create.execute(
      new CreateListingCommand('acc-1', { ...input, externalListingId: 'x'.repeat(81) }),
    );
    expect(!badId.ok && badId.error.code).toBe('marketplaces.invalid_listing_id');
    jest.spyOn(t.listings, 'create').mockResolvedValueOnce('variant_not_found');
    const gone = await create.execute(new CreateListingCommand('acc-1', input));
    expect(!gone.ok && gone.error.code).toBe('marketplaces.variant_not_found');

    t.listings.rows.set('l1', listingRow());
    t.listings.rows.set('l2', listingRow({ id: 'l2', variantId: 'variant-2', externalSku: 'POLO-L' }));
    const update = new UpdateListingHandler(t.listings, t.clock);
    const changes = {
      status: 'active' as const,
      externalSku: 'POLO-M',
      externalListingId: null as string | null,
    };
    const cases: [Partial<typeof changes>, string][] = [
      [{ externalSku: '' }, 'marketplaces.invalid_external_sku'],
      [{ externalListingId: 'x'.repeat(81) }, 'marketplaces.invalid_listing_id'],
      [{ status: 'deleted' as never }, 'marketplaces.invalid_listing_status'],
      [{ externalSku: 'POLO-L' }, 'marketplaces.external_sku_taken'],
    ];
    for (const [change, code] of cases) {
      const result = await update.execute(new UpdateListingCommand('l1', 0, { ...changes, ...change }));
      expect(!result.ok && result.error.code).toBe(code);
    }
    jest.spyOn(t.listings, 'update').mockResolvedValueOnce('version_mismatch');
    const raced = await update.execute(new UpdateListingCommand('l1', 0, changes));
    expect(!raced.ok && raced.error.code).toBe('marketplaces.version_mismatch');
  });

  it('un error inesperado al guardar la cuenta se propaga', async () => {
    const t = setup();
    jest.spyOn(t.accounts, 'save').mockRejectedValueOnce(new Error('db caída'));
    await expect(
      new UpdateMarketplaceAccountHandler(t.accounts).execute(
        new UpdateMarketplaceAccountCommand('acc-1', 0, {
          name: 'Falabella',
          isActive: true,
          stockBufferUnits: 0,
          priceListId: null,
          settlementDays: 10,
        }),
      ),
    ).rejects.toThrow('db caída');
  });

  it('el procesador ignora lo ya hecho y deja fallido lo que no puede importar', async () => {
    const t = setup();
    const registered = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    if (!registered.ok) throw new Error(registered.error.message);
    const row = (await t.orders.findById(registered.value.id)) as MarketplaceOrderRecord;
    expect(await t.processor.process(row, t.account)).toEqual({ ok: true, value: 'duplicate' });
    const cancelled = { ...row, status: 'cancelled' as const };
    expect(await t.processor.process(cancelled, t.account)).toEqual({ ok: true, value: 'duplicate' });
    expect(await t.processor.cancel(cancelled, t.account, 'x')).toEqual({ ok: true, value: 'duplicate' });

    // Sin pedido de venta (nunca se importó): se cancela sin pasos.
    t.executed.length = 0;
    const received = { ...row, id: 'mo-x', status: 'received' as const, salesOrderId: null };
    expect(await t.processor.cancel(received, t.account, 'Sin stock')).toEqual({
      ok: true,
      value: 'cancelled',
    });
    expect(t.executed).toHaveLength(0);

    const broken = { ...row, status: 'received' as const, salesOrderId: null, payload: {} };
    const invalid = await t.processor.process(broken, t.account);
    expect(!invalid.ok && invalid.error.code).toBe('marketplaces.invalid_order');

    t.failures.set(
      'OpenMarketplaceReceivableCommand',
      DomainError.validation('receivables.invalid_charge', 'x'),
    );
    const noReceivable = await t.processor.process({ ...row, status: 'failed' as const }, t.account);
    expect(!noReceivable.ok && noReceivable.error.code).toBe('receivables.invalid_charge');
    const retried = await t.retry.execute(new RetryMarketplaceOrderCommand(row.id));
    expect(!retried.ok && retried.error.code).toBe('receivables.invalid_charge');
  });

  it('sincroniza cancelaciones sin motivo, ignora lo repetido y tolera respuestas incompletas', async () => {
    const t = setup();
    t.fake.enqueueOrder('FAL', order());
    t.fake.enqueueOrder('FAL', order({ externalOrderId: 'ORD-2', status: 'cancelled' }));
    t.listings.rows.set('l1', listingRow());
    t.listings.rows.set('l2', listingRow({ id: 'l2', variantId: 'variant-2', externalSku: 'POLO-L' }));
    t.listings.facts.set('l1', { onlineAvailable: 4, sellable: true, priceCents: 5_900 });
    t.listings.facts.set('l2', { onlineAvailable: 4, sellable: true, priceCents: 5_900 });
    jest
      .spyOn(t.fake, 'pushOffers')
      .mockResolvedValueOnce([{ externalSku: 'POLO-M', ok: true, externalListingId: undefined } as never]);
    const first = await t.sync.execute();
    expect(first.orders).toEqual({ fetched: 2, invalid: 0, imported: 1, cancelled: 0, failed: 0 });
    expect(first.offers).toEqual({ pushed: 1, failed: 1, unchanged: 0 });
    expect(t.listings.failed).toEqual([{ id: 'l2', error: 'El marketplace no respondió por este SKU' }]);
    expect((await t.orders.findByExternal('acc-1', 'ORD-2'))?.cancelReason).toBe(
      'Cancelado en el marketplace',
    );

    // El mismo pedido vuelve sin cambios (nada que hacer) y luego cancelado sin motivo.
    t.fake.enqueueOrder('FAL', order());
    t.fake.enqueueOrder('FAL', order({ status: 'cancelled' }));
    jest.spyOn(t.fake, 'pushOffers').mockRejectedValueOnce('sin conexión');
    t.clock.advanceMs(120_000); // la fallida ya puede reintentarse
    const second = await t.sync.execute();
    expect(second.orders.cancelled).toBe(1);
    expect((await t.orders.findByExternal('acc-1', 'ORD-1'))?.cancelReason).toBe(
      'Cancelado en el marketplace',
    );
    expect(t.listings.failed.at(-1)).toEqual({ id: 'l2', error: 'sin conexión' });
  });

  it('en la corrida, un pedido de una cuenta inactiva se salta y un fallo de cancelación cuenta como fallido', async () => {
    const t = setup();
    const registered = await t.register.execute(new RegisterMarketplaceOrderCommand('acc-1', order(), STAFF));
    if (!registered.ok) throw new Error(registered.error.message);
    await t.orders.insert(
      {
        ...((await t.orders.findById(registered.value.id)) as MarketplaceOrderRecord),
        id: 'mo-other',
        accountId: 'acc-gone',
        externalOrderId: 'X-1',
        status: 'received',
      },
      null,
    );
    await t.orders.requestCancel(registered.value.id, 'Cliente desistió', NOW);
    t.failures.set(
      'CancelMarketplaceSalesOrderCommand',
      DomainError.conflict('sales.order_already_shipped', 'El pedido ya salió'),
    );
    const report = await t.sync.execute();
    expect(report.orders).toEqual({ fetched: 0, invalid: 0, imported: 0, cancelled: 0, failed: 1 });
    expect((await t.orders.findById('mo-other'))?.status).toBe('received');

    // Un pedido cancelado a la vez por otra vía: la corrida no lo cuenta.
    t.failures.clear();
    jest.spyOn(t.processor, 'process').mockResolvedValueOnce(ok('duplicate'));
    const third = await t.sync.execute();
    expect(third.orders).toEqual({ fetched: 0, invalid: 0, imported: 0, cancelled: 0, failed: 0 });
  });
});
