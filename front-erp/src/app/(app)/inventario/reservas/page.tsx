import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { RESERVATION_CHANNEL, type Reservation } from '@/features/inventory/inventory';
import { RESERVATION_STATUS } from '@/features/sales/labels';
import { formatDateTime } from '@/lib/format';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Reservas de stock' };

export default async function ReservationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:inventory.read');
  const query = listQuery('/inventario/reservas', await searchParams, ['status', 'variantId']);
  const { values } = query;
  const result = await apiFetch<Page<Reservation>>(
    'erp',
    withQuery('/inventory/reservations', {
      status: oneOf(values.status, Object.keys(RESERVATION_STATUS)),
      variantId: values.variantId,
      page: query.page,
      pageSize: 50,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Reservas de stock"
        description="Lo apartado por los pedidos: la tienda reserva antes de cobrar (15 min), el pago la confirma y la asignación la pasa a un almacén."
      />
      <FilterChips
        label="Estado"
        options={optionsOf(RESERVATION_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay reservas con estos filtros."
        columns={[
          {
            header: 'SKU',
            cell: (row) => (
              <Link
                href={`/inventario/stock/${row.variantId}`}
                className="font-mono text-xs underline-offset-4 hover:underline"
              >
                {row.sku}
              </Link>
            ),
          },
          { header: 'Canal', cell: (row) => labelOf(RESERVATION_CHANNEL, row.channel) },
          { header: 'Pedido', cell: (row) => <span className="font-mono text-xs">{row.orderId}</span> },
          { header: 'Almacén', cell: (row) => row.warehouseCode ?? 'Red' },
          { header: 'Unidades', align: 'right', cell: (row) => row.quantity },
          {
            header: 'Estado',
            cell: (row) => (
              <div className="grid gap-1">
                <StatusBadge map={RESERVATION_STATUS} value={row.status} />
                {row.releaseReason && (
                  <span className="text-xs text-muted-foreground">{row.releaseReason}</span>
                )}
              </div>
            ),
          },
          { header: 'Vence', cell: (row) => (row.expiresAt ? formatDateTime(row.expiresAt) : '—') },
          { header: 'Creada', cell: (row) => formatDateTime(row.createdAt) },
        ]}
      />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}
