import { Injectable } from '@nestjs/common';

import {
  type FetchedOrders,
  type GatewayAccount,
  type MarketplaceGateway,
  type MarketplaceGateways,
  type OfferResult,
  type OfferUpdate,
  type ShipmentNotice,
} from '../../application/ports';
import { type MarketplaceProvider } from '../../domain/marketplace-account';

interface PublishedOffer extends OfferUpdate {
  readonly externalListingId: string;
}

/**
 * Marketplace en memoria (doc 18, decisión 1), como el PSE falso de `billing`: acepta las ofertas
 * (asigna `FAKE-<sku>` como id de la publicación), entrega los pedidos encolados con `enqueueOrder`
 * desde el cursor y guarda los despachos informados. Para probar fallos: `failSku`, `failNextFetch`.
 * El estado vive en la instancia (se pierde entre invocaciones de Vercel): solo pruebas y demos.
 */
@Injectable()
export class FakeMarketplaceGateway implements MarketplaceGateway {
  private readonly offers = new Map<string, Map<string, PublishedOffer>>();
  private readonly queues = new Map<string, unknown[]>();
  private readonly shipments: { account: string; notice: ShipmentNotice }[] = [];
  private readonly failingSkus = new Set<string>();
  private fetchFailures = 0;

  async pushOffers(account: GatewayAccount, offers: readonly OfferUpdate[]): Promise<readonly OfferResult[]> {
    const published = this.offers.get(account.code) ?? new Map<string, PublishedOffer>();
    this.offers.set(account.code, published);
    return Promise.resolve(
      offers.map((offer): OfferResult => {
        if (this.failingSkus.has(offer.externalSku)) {
          return {
            externalSku: offer.externalSku,
            ok: false,
            error: 'SKU rechazado por el marketplace (falso)',
          };
        }
        const externalListingId = offer.externalListingId ?? `FAKE-${offer.externalSku}`;
        published.set(offer.externalSku, { ...offer, externalListingId });
        return { externalSku: offer.externalSku, ok: true, externalListingId };
      }),
    );
  }

  async fetchOrders(account: GatewayAccount, cursor: string | null): Promise<FetchedOrders> {
    if (this.fetchFailures > 0) {
      this.fetchFailures -= 1;
      throw new Error('Marketplace no disponible (falso)');
    }
    const queue = this.queues.get(account.code) ?? [];
    const from = cursor === null ? 0 : Number.parseInt(cursor, 10) || 0;
    return Promise.resolve({ orders: queue.slice(from), cursor: String(queue.length) });
  }

  async confirmShipment(account: GatewayAccount, notice: ShipmentNotice): Promise<void> {
    this.shipments.push({ account: account.code, notice });
    return Promise.resolve();
  }

  // ─── Solo pruebas ─────────────────────────────────────────────────────────

  enqueueOrder(accountCode: string, order: unknown): void {
    const queue = this.queues.get(accountCode) ?? [];
    queue.push(order);
    this.queues.set(accountCode, queue);
  }

  offerOf(accountCode: string, externalSku: string): PublishedOffer | undefined {
    return this.offers.get(accountCode)?.get(externalSku);
  }

  shipmentsOf(accountCode: string): ShipmentNotice[] {
    return this.shipments.filter((entry) => entry.account === accountCode).map((entry) => entry.notice);
  }

  failSku(externalSku: string, failing = true): void {
    if (failing) this.failingSkus.add(externalSku);
    else this.failingSkus.delete(externalSku);
  }

  failNextFetch(times = 1): void {
    this.fetchFailures = times;
  }
}

/** Solo `fake` tiene adaptador; los reales llegan con la cuenta de vendedor y sus credenciales. */
@Injectable()
export class StaticMarketplaceGateways implements MarketplaceGateways {
  constructor(private readonly fake: FakeMarketplaceGateway) {}

  for(provider: MarketplaceProvider): MarketplaceGateway | null {
    return provider === 'fake' ? this.fake : null;
  }
}
