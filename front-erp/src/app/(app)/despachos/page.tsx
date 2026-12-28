import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@commerce/ui/components/button';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { DELIVERY_FIELDS } from '@/features/sales/forms';
import { ON_THE_WAY, SHIPMENT_STATUS } from '@/features/sales/labels';
import type { ShipmentRow } from '@/features/sales/types';
import { formatDate, formatDateTime } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Despachos' };

export default async function ShipmentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:shipping.write');
  const query = listQuery('/despachos', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<ShipmentRow>>(
    'erp',
    withQuery('/sales/shipments', {
      q: values.q,
      status: oneOf(values.status, Object.keys(SHIPMENT_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );
  const canReadOrders = hasPermission(user.permissions, 'erp:sales.read');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Despachos"
        description="Seguimiento de lo que salió del almacén; registra la entrega cuando el courier la confirme."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/despachos/couriers">Couriers</Link>
          </Button>
        }
      />
      <QueryForm
        path="/despachos"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Despacho, pedido, guía o cliente' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(SHIPMENT_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay despachos con estos filtros."
        columns={[
          { header: 'Despacho', cell: (row) => <span className="font-medium">{row.number}</span> },
          {
            header: 'Pedido',
            cell: (row) =>
              canReadOrders ? (
                <Link href={`/ventas/${row.salesOrderId}`} className="underline-offset-4 hover:underline">
                  {row.salesOrderNumber}
                </Link>
              ) : (
                row.salesOrderNumber
              ),
          },
          {
            header: 'Cliente',
            cell: (row) => (
              <div className="grid">
                <span>{row.customerName ?? '—'}</span>
                {row.destination && <span className="text-xs text-muted-foreground">{row.destination}</span>}
              </div>
            ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={SHIPMENT_STATUS} value={row.status} /> },
          {
            header: 'Courier',
            cell: (row) => (
              <div className="grid">
                <span>{row.carrier?.name ?? 'Reparto propio'}</span>
                {row.trackingUrl ? (
                  <a href={row.trackingUrl} target="_blank" rel="noreferrer" className="text-xs underline">
                    {row.trackingNumber ?? 'Seguimiento'}
                  </a>
                ) : (
                  row.trackingNumber && <span className="text-xs">{row.trackingNumber}</span>
                )}
              </div>
            ),
          },
          {
            header: 'Fechas',
            cell: (row) => (
              <div className="grid text-xs">
                <span>Salió: {formatDateTime(row.dispatchedAt)}</span>
                {row.deliveredAt ? (
                  <span>Entregado: {formatDateTime(row.deliveredAt)}</span>
                ) : (
                  row.estimatedTo && <span>Estimado: {formatDate(row.estimatedTo)}</span>
                )}
              </div>
            ),
          },
          {
            header: '',
            align: 'right',
            cell: (row) =>
              ON_THE_WAY.has(row.status) && (
                <ActionButton
                  label="Registrar entrega"
                  variant="outline"
                  title={`Entrega de ${row.number}`}
                  request={{
                    api: 'erp',
                    path: `/sales/shipments/${row.id}/delivery`,
                    body: { version: row.version },
                  }}
                  fields={DELIVERY_FIELDS}
                  success="Entrega registrada"
                />
              ),
          },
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
