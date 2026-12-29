import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { type PosReturn, RETURN_KIND, STEP_STATUS, mediumText, posTabs } from '@/features/pos/pos';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Devoluciones de caja' };

const STATUSES = ['pending', 'completed'] as const;

export default async function PosReturnsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:pos.read');
  const canSell = hasPermission(user.permissions, 'erp:pos.sell');
  const query = listQuery('/pos/devoluciones', await searchParams, ['status']);
  const status = oneOf(query.values.status, STATUSES);
  const page = await apiFetch<Page<PosReturn>>(
    'erp',
    withQuery('/pos/returns', { status, page: query.page, pageSize: 20 }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Punto de venta"
        description="Anulaciones y devoluciones de caja con su nota de crédito y el reingreso al almacén."
      />
      <LinkTabs label="Punto de venta" tabs={posTabs('returns')} />
      <FilterChips
        label="Estado"
        options={STATUSES.map((value) => ({ value, label: labelOf(STEP_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(item) => item.id}
        empty="No hay devoluciones con esos filtros."
        columns={[
          {
            header: 'Número',
            cell: (item) => (
              <div className="grid">
                <span className="font-mono text-xs">{item.number}</span>
                <StatusBadge map={RETURN_KIND} value={item.kind} />
              </div>
            ),
          },
          {
            header: 'Venta',
            cell: (item) => (
              <Link
                href={`/pos/ventas/${item.saleId}`}
                className="font-mono text-xs underline-offset-4 hover:underline"
              >
                {item.saleNumber}
              </Link>
            ),
          },
          { header: 'Fecha', cell: (item) => formatDateTime(item.createdAt) },
          { header: 'Motivo', cell: (item) => item.reason },
          {
            header: 'Reembolso',
            cell: (item) =>
              item.refunds
                .map(
                  (refund) =>
                    `${mediumText(refund.medium, refund.provider)} ${formatMoney(refund.amountCents)}`,
                )
                .join(' · '),
          },
          { header: 'Monto', align: 'right', cell: (item) => formatMoney(item.amountCents) },
          {
            header: 'Estado',
            cell: (item) => (
              <div className="grid gap-1">
                <StatusBadge map={STEP_STATUS} value={item.status} />
                {item.lastError && (
                  <span className="max-w-xs text-xs text-destructive">{item.lastError}</span>
                )}
                {canSell && item.status === 'pending' && (
                  <ActionButton
                    label="Reintentar"
                    variant="outline"
                    size="sm"
                    request={{ api: 'erp', path: `/pos/returns/${item.id}/retry`, noBody: true }}
                    success="Devolución completada"
                  />
                )}
              </div>
            ),
          },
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
