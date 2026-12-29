import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { CLOSING_STATUS, type Closing } from '@/features/receivables/receivables';
import { formatDate, formatMoney, limaToday } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cierre diario de ventas' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (value: string | undefined) => (value !== undefined && DATE.test(value) ? value : undefined);

export default async function ClosingsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:receivables.read');
  const query = listQuery('/cobranzas/cierres', await searchParams, ['from', 'to']);
  const { values } = query;
  const canReconcile = hasPermission(user.permissions, 'erp:treasury.reconcile');
  const result = await apiFetch<Page<Closing>>(
    'erp',
    withQuery('/receivables/closings', {
      from: dateOf(values.from),
      to: dateOf(values.to),
      page: query.page,
      pageSize: 31,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cierre diario de ventas"
        description="Ocho controles por día entre pedidos pagados, comprobantes, reembolsos, liquidaciones y depósitos; corre solo cada madrugada."
        actions={
          canReconcile && (
            <ActionButton
              label="Calcular un día"
              title="Calcular el cierre"
              description="Vuelve a correr los controles del día (por defecto, ayer); un día cerrado no cambia."
              request={{ api: 'erp', path: '/receivables/closings' }}
              fields={[
                {
                  name: 'date',
                  label: 'Día',
                  kind: 'date',
                  emptyAs: 'omit',
                  help: `Hasta hoy (${formatDate(limaToday())}).`,
                },
              ]}
              redirect="/cobranzas/cierres/{date}"
              success="Cierre calculado"
            />
          )
        }
      />
      <QueryForm
        path="/cobranzas/cierres"
        fields={[
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.date}
        empty="No hay cierres en estas fechas."
        columns={[
          {
            header: 'Día',
            cell: (row) => (
              <Link
                href={`/cobranzas/cierres/${row.date}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {formatDate(row.date)}
              </Link>
            ),
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={CLOSING_STATUS} value={row.status} /> },
          { header: 'Pedidos pagados', align: 'right', cell: (row) => row.summary.paidOrders },
          { header: 'Ventas', align: 'right', cell: (row) => formatMoney(row.summary.salesCents) },
          { header: 'Reembolsos', align: 'right', cell: (row) => formatMoney(row.summary.refundsCents) },
          {
            header: 'Liquidado neto',
            align: 'right',
            cell: (row) => formatMoney(row.summary.settlementsNetCents),
          },
          { header: 'Excepciones', align: 'right', cell: (row) => row.exceptions.length || '—' },
          { header: 'Cerró', cell: (row) => row.closedBy?.name ?? '—' },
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
