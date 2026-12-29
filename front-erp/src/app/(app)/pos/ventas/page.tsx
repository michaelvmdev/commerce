import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { STEP_STATUS, type SaleRow, posTabs } from '@/features/pos/pos';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Ventas de caja' };

const STATUSES = ['pending', 'completed'] as const;

export default async function PosSalesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:pos.read');
  const query = listQuery('/pos/ventas', await searchParams, ['q', 'status']);
  const status = oneOf(query.values.status, STATUSES);
  const page = await apiFetch<Page<SaleRow>>(
    'erp',
    withQuery('/pos/sales', { q: query.values.q, status, page: query.page, pageSize: 20 }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Punto de venta"
        description="Ventas de caja; las pendientes esperan su comprobante o la cuenta por cobrar al adquirente y se reintentan solas."
      />
      <LinkTabs label="Punto de venta" tabs={posTabs('sales')} />
      <QueryForm
        path="/pos/ventas"
        values={query.values}
        keep={{ status }}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'POS-, operación, documento o nombre' }]}
      />
      <FilterChips
        label="Estado"
        options={STATUSES.map((value) => ({ value, label: labelOf(STEP_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(sale) => sale.id}
        empty="No hay ventas con esos filtros."
        columns={[
          {
            header: 'Venta',
            cell: (sale) => (
              <Link
                href={`/pos/ventas/${sale.id}`}
                className="font-mono text-xs underline-offset-4 hover:underline"
              >
                {sale.number}
              </Link>
            ),
          },
          { header: 'Turno', cell: (sale) => sale.sessionNumber },
          { header: 'Fecha', cell: (sale) => formatDateTime(sale.createdAt) },
          { header: 'Cliente', cell: (sale) => sale.customerName },
          { header: 'Total', align: 'right', cell: (sale) => formatMoney(sale.totalCents) },
          { header: 'Estado', cell: (sale) => <StatusBadge map={STEP_STATUS} value={sale.status} /> },
        ]}
      />
      <Pagination
        page={page.page}
        pageSize={page.pageSize}
        total={page.total}
        href={(next) => query.href({ page: next })}
      />
    </div>
  );
}
