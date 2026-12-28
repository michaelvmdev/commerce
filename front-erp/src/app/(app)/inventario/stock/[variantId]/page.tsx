import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ONLINE_STATUS,
  RESERVATION_CHANNEL,
  STOCK_STATUS,
  type StockDetail,
  roundCents,
} from '@/features/inventory/inventory';
import { RESERVATION_STATUS } from '@/features/sales/labels';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Stock del SKU' };

export default async function StockDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly variantId: string }>;
}) {
  await requirePermission('erp:inventory.read');
  const { variantId } = await params;
  const stock = await loadOrNotFound(() =>
    apiFetch<StockDetail>('erp', `/inventory/stock/${encodeURIComponent(variantId)}`),
  );
  if (stock === null) notFound();
  const average = roundCents(stock.valuation.averageUnitCostCents);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/inventario', label: 'Stock' }}
        title={stock.sku}
        badge={<StatusBadge map={ONLINE_STATUS} value={stock.online.status} />}
        description={
          stock.name === stock.productName ? stock.productName : `${stock.productName} · ${stock.name}`
        }
        actions={
          <Link
            href={`/inventario/movimientos?variantId=${stock.variantId}`}
            className="self-center text-sm underline"
          >
            Ver kardex
          </Link>
        }
      />
      <Section title="Valorización y tienda online">
        <DetailList
          columns={4}
          items={[
            ['Existencias', stock.valuation.quantity],
            ['Costo promedio', average === null ? '—' : formatMoney(average)],
            ['Valor', formatMoney(Math.round(stock.valuation.valueCents))],
            ['Disponible en almacenes que venden en línea', stock.online.available],
            ['Reservado por pedidos sin almacén', stock.online.networkReserved],
            ['Se ofrece en la tienda', stock.online.sellable],
          ]}
        />
      </Section>
      <Section title="Por almacén">
        <RecordTable
          rows={stock.warehouses}
          rowKey={(row) => row.warehouseId}
          empty="Sin stock en ningún almacén."
          columns={[
            { header: 'Almacén', cell: (row) => `${row.code} · ${row.name}` },
            { header: 'Físico', align: 'right', cell: (row) => row.onHand },
            { header: 'Bloqueado', align: 'right', cell: (row) => row.blocked },
            { header: 'Reservado', align: 'right', cell: (row) => row.reserved },
            { header: 'Disponible', align: 'right', cell: (row) => row.available },
          ]}
        />
      </Section>
      <Section title="Saldos por ubicación y estado">
        <RecordTable
          rows={stock.balances.filter((row) => row.quantity !== 0)}
          rowKey={(row) => `${row.locationId}-${row.status}`}
          empty="Sin saldos."
          columns={[
            { header: 'Almacén', cell: (row) => row.warehouseCode },
            { header: 'Ubicación', cell: (row) => row.locationCode },
            { header: 'Estado', cell: (row) => <StatusBadge map={STOCK_STATUS} value={row.status} /> },
            { header: 'Unidades', align: 'right', cell: (row) => row.quantity },
          ]}
        />
      </Section>
      <Section title="Reservas vigentes">
        <RecordTable
          rows={stock.reservations}
          rowKey={(row) => row.id}
          empty="Sin reservas."
          columns={[
            { header: 'Canal', cell: (row) => labelOf(RESERVATION_CHANNEL, row.channel) },
            { header: 'Pedido', cell: (row) => <span className="font-mono text-xs">{row.orderId}</span> },
            { header: 'Almacén', cell: (row) => row.warehouseCode ?? 'Red' },
            { header: 'Estado', cell: (row) => <StatusBadge map={RESERVATION_STATUS} value={row.status} /> },
            { header: 'Vence', cell: (row) => (row.expiresAt ? formatDateTime(row.expiresAt) : '—') },
            { header: 'Unidades', align: 'right', cell: (row) => row.quantity },
          ]}
        />
      </Section>
    </div>
  );
}
