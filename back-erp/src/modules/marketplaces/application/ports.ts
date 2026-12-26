import { type IsoDate } from '@commerce/peru';

import { type ListingStatus, type OfferFacts, type SyncStatus } from '../domain/listing';
import { type MarketplaceAccount, type MarketplaceProvider } from '../domain/marketplace-account';
import {
  type LineMatch,
  type MarketplaceOrderSource,
  type MarketplaceOrderStatus,
  type UbigeoNames,
} from '../domain/marketplace-order';

// ─── Adaptador del marketplace ──────────────────────────────────────────────

export interface GatewayAccount {
  readonly code: string;
  readonly provider: MarketplaceProvider;
}

export interface OfferUpdate {
  readonly externalSku: string;
  readonly externalListingId: string | null;
  readonly stock: number;
  readonly priceCents: number;
}

export type OfferResult =
  | { readonly externalSku: string; readonly ok: true; readonly externalListingId: string | null }
  | { readonly externalSku: string; readonly ok: false; readonly error: string };

export interface FetchedOrders {
  /** Pedidos en la forma de `MarketplaceOrderData` (se validan antes de usarlos). */
  readonly orders: readonly unknown[];
  readonly cursor: string | null;
}

export interface ShipmentNotice {
  readonly externalOrderId: string;
  readonly carrierName: string | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
  readonly dispatchedAt: Date;
}

/**
 * Un marketplace detrás de su API (doc 18 §1, decisión 1). Cada adaptador lee sus credenciales de
 * variables de entorno; los errores de red o del marketplace se lanzan (se reintenta) y los de
 * una oferta se devuelven por SKU.
 */
export interface MarketplaceGateway {
  /** Stock y precio por SKU, en lotes (el adaptador agrupa según los límites del marketplace). */
  pushOffers(account: GatewayAccount, offers: readonly OfferUpdate[]): Promise<readonly OfferResult[]>;
  /** Pedidos pagados o cancelados desde el cursor (null: desde el inicio). */
  fetchOrders(account: GatewayAccount, cursor: string | null): Promise<FetchedOrders>;
  /** Informa el despacho (courier y guía). */
  confirmShipment(account: GatewayAccount, notice: ShipmentNotice): Promise<void>;
}

/** Adaptador por proveedor; null si aún no existe (pedidos a mano, sin sincronización). */
export interface MarketplaceGateways {
  for(provider: MarketplaceProvider): MarketplaceGateway | null;
}

export const MARKETPLACE_GATEWAYS = Symbol('MarketplaceGateways');

// ─── Persistencia ───────────────────────────────────────────────────────────

export interface MarketplaceAccountRepository {
  findById(id: string): Promise<MarketplaceAccount | null>;
  listActive(): Promise<MarketplaceAccount[]>;
  /** false si el código ya existe. */
  create(account: MarketplaceAccount): Promise<boolean>;
  /** Lanza `ConcurrencyConflictError` si cambió la versión. */
  save(account: MarketplaceAccount, expectedVersion: number): Promise<void>;
  /** La lista existe, está activa y tiene precios con IGV. */
  priceListUsable(priceListId: string): Promise<boolean>;
  recordOrderSync(accountId: string, cursor: string | null, at: Date): Promise<void>;
  recordOfferSync(accountId: string, at: Date): Promise<void>;
}

export const MARKETPLACE_ACCOUNT_REPOSITORY = Symbol('MarketplaceAccountRepository');

export interface ListingRecord {
  readonly id: string;
  readonly accountId: string;
  readonly variantId: string;
  readonly externalSku: string;
  readonly externalListingId: string | null;
  readonly status: ListingStatus;
  readonly publishedStock: number | null;
  readonly publishedPriceCents: number | null;
  readonly publishedAt: Date | null;
  readonly syncStatus: SyncStatus;
  readonly syncAttempts: number;
  readonly nextSyncAt: Date;
  readonly lastError: string | null;
  readonly version: number;
}

export interface ListingWithFacts {
  readonly listing: ListingRecord;
  readonly facts: OfferFacts;
}

export type ListingCreateOutcome = 'created' | 'variant_taken' | 'sku_taken' | 'variant_not_found';

export interface ListingRepository {
  findById(id: string): Promise<ListingRecord | null>;
  /** SKU de la variante (null si no existe o está archivada). */
  variantSku(variantId: string): Promise<string | null>;
  create(listing: ListingRecord): Promise<ListingCreateOutcome>;
  /**
   * Cambia estado, SKU o id externo y la deja pendiente de enviar. false si cambió la versión;
   * `sku_taken` si otro ya usa el SKU en la cuenta.
   */
  update(
    id: string,
    expectedVersion: number,
    changes: { status: ListingStatus; externalSku: string; externalListingId: string | null },
    now: Date,
  ): Promise<'updated' | 'version_mismatch' | 'sku_taken'>;
  /** Publicaciones de la cuenta con los hechos de su oferta (stock en línea y precio vigente). */
  withFacts(account: MarketplaceAccount, now: Date, limit: number): Promise<ListingWithFacts[]>;
  recordPushed(
    id: string,
    offer: { stock: number; priceCents: number },
    externalListingId: string | null,
    now: Date,
  ): Promise<void>;
  recordFailed(id: string, error: string, now: Date): Promise<void>;
  /** Variante de cada SKU del marketplace en la cuenta (solo los que tienen publicación). */
  matchSkus(accountId: string, externalSkus: readonly string[]): Promise<Map<string, LineMatch>>;
}

export const LISTING_REPOSITORY = Symbol('ListingRepository');

export interface MarketplaceOrderRecord {
  readonly id: string;
  readonly accountId: string;
  readonly externalOrderId: string;
  readonly source: MarketplaceOrderSource;
  readonly status: MarketplaceOrderStatus;
  readonly payload: unknown;
  readonly placedAt: Date;
  readonly totalCents: number;
  readonly salesOrderId: string | null;
  readonly attempts: number;
  readonly nextAttemptAt: Date;
  readonly lastError: string | null;
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
  readonly shipmentReportedAt: Date | null;
}

/** Despacho de un pedido de marketplace aún no informado. */
export interface ShipmentToReport {
  readonly marketplaceOrderId: string;
  readonly account: GatewayAccount;
  readonly notice: ShipmentNotice;
}

export interface MarketplaceOrderRepository {
  findById(id: string): Promise<MarketplaceOrderRecord | null>;
  findByExternal(accountId: string, externalOrderId: string): Promise<MarketplaceOrderRecord | null>;
  /** false si ya existía (misma cuenta e id externo). */
  insert(order: MarketplaceOrderRecord, createdByUserId: string | null): Promise<boolean>;
  /** Pedidos por pasar a pedido de venta (recibidos o fallidos, con intentos y ya en hora). */
  due(now: Date, limit: number): Promise<MarketplaceOrderRecord[]>;
  nextSalesOrderNumber(): Promise<number>;
  markImported(id: string, salesOrderId: string): Promise<void>;
  /** Fallo al importar o cancelar: guarda el motivo y la próxima hora de reintento. */
  markFailed(id: string, error: string, nextAttemptAt: Date, keepStatus: boolean): Promise<void>;
  linkSalesOrder(id: string, salesOrderId: string): Promise<void>;
  /**
   * El marketplace (o el personal) pidió cancelarlo: guarda el motivo sin cerrarlo y lo deja listo
   * para procesar ya (la anulación corre en `due`).
   */
  requestCancel(id: string, reason: string, now: Date): Promise<void>;
  markCancelled(id: string, reason: string, at: Date): Promise<void>;
  /** Vuelve a dejar un fallido listo para reintentar ya. */
  resetAttempts(id: string, now: Date): Promise<void>;
  shipmentsToReport(limit: number): Promise<ShipmentToReport[]>;
  markShipmentReported(id: string, at: Date): Promise<void>;
}

export const MARKETPLACE_ORDER_REPOSITORY = Symbol('MarketplaceOrderRepository');

/** Tasa del IGV vigente y nombres del Ubigeo. */
export interface MarketplaceReferenceData {
  igvRateBasisPoints(on: IsoDate): Promise<number | null>;
  ubigeo(code: string): Promise<UbigeoNames | null>;
}

export const MARKETPLACE_REFERENCE_DATA = Symbol('MarketplaceReferenceData');

// ─── Lectura ────────────────────────────────────────────────────────────────

export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface AccountView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly provider: MarketplaceProvider;
  readonly hasAdapter: boolean;
  readonly isActive: boolean;
  readonly stockBufferUnits: number;
  readonly priceList: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly settlementDays: number;
  readonly lastOrderSyncAt: Date | null;
  readonly lastOfferSyncAt: Date | null;
  readonly listings: { readonly total: number; readonly failed: number; readonly paused: number };
  readonly orders: { readonly failed: number; readonly toReport: number };
  readonly version: number;
}

export interface ListingView extends ListingRecord {
  readonly sku: string;
  readonly variantName: string;
}

export interface OrderSummaryView {
  readonly id: string;
  readonly account: { readonly id: string; readonly code: string };
  readonly externalOrderId: string;
  readonly source: MarketplaceOrderSource;
  readonly status: MarketplaceOrderStatus;
  readonly placedAt: Date;
  readonly totalCents: number;
  readonly buyerName: string | null;
  readonly salesOrder: { readonly id: string; readonly number: string; readonly status: string } | null;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly shipmentReportedAt: Date | null;
  readonly createdAt: Date;
}

export interface OrderView extends OrderSummaryView {
  readonly payload: unknown;
  readonly nextAttemptAt: Date;
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
  readonly invoices: readonly {
    readonly id: string;
    readonly number: string;
    readonly docType: string;
    readonly status: string;
  }[];
  readonly receivable: {
    readonly id: string;
    readonly totalCents: number;
    readonly balanceCents: number;
    readonly status: string;
  } | null;
}

export interface MarketplacesReadModel {
  accounts(): Promise<AccountView[]>;
  account(id: string): Promise<AccountView | null>;
  listings(filter: {
    accountId: string;
    q: string | null;
    syncStatus: SyncStatus | null;
    page: number;
    pageSize: number;
  }): Promise<Page<ListingView>>;
  orders(filter: {
    accountId: string | null;
    status: MarketplaceOrderStatus | null;
    q: string | null;
    page: number;
    pageSize: number;
  }): Promise<Page<OrderSummaryView>>;
  order(id: string): Promise<OrderView | null>;
}

export const MARKETPLACES_READ_MODEL = Symbol('MarketplacesReadModel');
