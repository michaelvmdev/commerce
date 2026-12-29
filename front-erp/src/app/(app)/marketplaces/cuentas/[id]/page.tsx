import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  LISTING_STATUS,
  type Listing,
  type MarketplaceAccount,
  PROVIDER,
  SYNC_STATUS,
  SYNC_STATUSES,
  accountFields,
  editListingFields,
  listingFields,
  manualOrderFields,
} from '@/features/marketplaces/marketplaces';
import { sellableVariantOptions } from '@/features/products/variant-options';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cuenta de marketplace' };

export default async function MarketplaceAccountPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ id: string }>;
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:marketplaces.read');
  const canManage = hasPermission(user.permissions, 'erp:marketplaces.manage');
  const { id } = await params;
  const account = await loadOrNotFound(() =>
    apiFetch<MarketplaceAccount>('erp', `/marketplaces/accounts/${id}`),
  );
  if (account === null) notFound();
  const base = `/marketplaces/cuentas/${account.id}`;
  const query = listQuery(base, await searchParams, ['q', 'syncStatus']);
  const syncStatus = oneOf(query.values.syncStatus, SYNC_STATUSES);
  const [listings, variants, allListings] = await Promise.all([
    apiFetch<Page<Listing>>(
      'erp',
      withQuery(`/marketplaces/accounts/${account.id}/listings`, {
        q: query.values.q,
        syncStatus,
        page: query.page,
        pageSize: 20,
      }),
    ),
    canManage ? sellableVariantOptions() : [],
    canManage
      ? apiFetch<Page<Listing>>('erp', `/marketplaces/accounts/${account.id}/listings?pageSize=100`)
      : null,
  ]);
  const externalSkus = (allListings?.items ?? [])
    .filter((listing) => listing.status === 'active')
    .map((listing) => ({
      value: listing.externalSku,
      label: `${listing.externalSku} · ${listing.variantName}`,
    }));

  return (
    <div className="grid gap-4">
      <PageHeader
        title={account.name}
        description={`${account.code} · ${labelOf(PROVIDER, account.provider)}${account.hasAdapter ? '' : ' · sin adaptador: pedidos a mano'}`}
        back={{ href: '/marketplaces', label: 'Marketplaces' }}
        badge={account.isActive ? 'Activa' : 'Inactiva'}
        actions={
          canManage && (
            <div className="flex flex-wrap gap-2">
              <ActionButton
                label="Editar"
                variant="outline"
                title={`Editar ${account.name}`}
                description="Cambiarla deja toda su oferta pendiente de reenviar."
                request={{
                  api: 'erp',
                  method: 'PUT',
                  path: `/marketplaces/accounts/${account.id}`,
                  body: { version: account.version, priceListId: account.priceList?.id ?? null },
                }}
                fields={accountFields(account)}
                success="Cuenta guardada"
              />
              <ActionButton
                label="Registrar pedido"
                title="Registrar un pedido a mano"
                description={
                  externalSkus.length === 0
                    ? 'Primero publica los SKU que vende esta cuenta.'
                    : 'Pasa a pedido de venta MKT- con su comprobante y la cuenta por cobrar al marketplace.'
                }
                request={{ api: 'erp', path: `/marketplaces/accounts/${account.id}/orders` }}
                fields={manualOrderFields(externalSkus)}
                redirect="/marketplaces/pedidos/{id}"
                success="Pedido registrado"
              />
            </div>
          )
        }
      />
      <Section title="Condiciones">
        <DetailList
          columns={3}
          items={[
            ['Colchón de stock', `${account.stockBufferUnits} u.`],
            [
              'Lista de precios',
              account.priceList ? `${account.priceList.code} · ${account.priceList.name}` : 'DEFAULT',
            ],
            ['Plazo de liquidación', `${account.settlementDays} días`],
            ['Pedidos traídos', formatDateTime(account.lastOrderSyncAt)],
            ['Oferta enviada', formatDateTime(account.lastOfferSyncAt)],
            [
              'Pedidos',
              `${account.orders.failed} fallidos · ${account.orders.toReport} despachos por informar`,
            ],
          ]}
        />
      </Section>
      <Section
        title="Publicaciones"
        description="Stock y precio que se ofrecen por SKU; se envía solo lo que cambió."
        actions={
          canManage && (
            <ActionButton
              label="Publicar SKU"
              size="sm"
              title="Publicar un SKU"
              request={{ api: 'erp', path: `/marketplaces/accounts/${account.id}/listings` }}
              fields={listingFields(variants)}
              success="SKU publicado"
            />
          )
        }
      >
        <div className="grid gap-3">
          <QueryForm
            path={base}
            values={query.values}
            keep={{ syncStatus }}
            fields={[{ name: 'q', label: 'Buscar', placeholder: 'SKU o nombre' }]}
          />
          <FilterChips
            label="Envío"
            options={SYNC_STATUSES.map((value) => ({ value, label: labelOf(SYNC_STATUS, value) }))}
            current={syncStatus}
            href={(value) => query.href({ syncStatus: value })}
          />
          <RecordTable
            rows={listings.items}
            rowKey={(listing) => listing.id}
            empty="No hay publicaciones con esos filtros."
            columns={[
              {
                header: 'SKU',
                cell: (listing) => (
                  <div className="grid">
                    <span className="font-mono text-xs">{listing.sku}</span>
                    <span>{listing.variantName}</span>
                  </div>
                ),
              },
              {
                header: 'En el marketplace',
                cell: (listing) => (
                  <div className="grid">
                    <span className="font-mono text-xs">{listing.externalSku}</span>
                    {listing.externalListingId && (
                      <span className="text-xs text-muted-foreground">{listing.externalListingId}</span>
                    )}
                  </div>
                ),
              },
              { header: 'Stock ofrecido', align: 'right', cell: (listing) => listing.publishedStock ?? '—' },
              {
                header: 'Precio ofrecido',
                align: 'right',
                cell: (listing) =>
                  listing.publishedPriceCents === null ? '—' : formatMoney(listing.publishedPriceCents),
              },
              {
                header: 'Envío',
                cell: (listing) => (
                  <div className="grid">
                    <StatusBadge map={SYNC_STATUS} value={listing.syncStatus} />
                    {listing.lastError && (
                      <span className="max-w-xs text-xs text-destructive">{listing.lastError}</span>
                    )}
                    {listing.publishedAt && (
                      <span className="text-xs text-muted-foreground">
                        {formatDateTime(listing.publishedAt)}
                      </span>
                    )}
                  </div>
                ),
              },
              {
                header: 'Estado',
                cell: (listing) => <StatusBadge map={LISTING_STATUS} value={listing.status} />,
              },
              {
                header: '',
                cell: (listing) =>
                  canManage && (
                    <ActionButton
                      label="Editar"
                      variant="outline"
                      size="sm"
                      title={`Publicación de ${listing.sku}`}
                      request={{
                        api: 'erp',
                        method: 'PUT',
                        path: `/marketplaces/listings/${listing.id}`,
                        body: { version: listing.version },
                      }}
                      fields={editListingFields(listing)}
                      success="Publicación guardada"
                    />
                  ),
              },
            ]}
          />
          <Pagination
            page={listings.page}
            pageSize={listings.pageSize}
            total={listings.total}
            href={(next) => query.href({ page: next })}
          />
        </div>
      </Section>
    </div>
  );
}
