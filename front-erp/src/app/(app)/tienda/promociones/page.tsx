import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { promotionFormOptions } from '@/features/store/promotions/options';
import {
  PROMOTION_CLASS,
  PROMOTION_STATUS,
  type PromotionRow,
  STORED_STATUSES,
  TRIGGER,
  promotionFields,
} from '@/features/store/promotions/promotions';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Promociones' };

export default async function PromotionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:promotions.write');
  const query = listQuery('/tienda/promociones', await searchParams, ['text', 'status']);
  const status = oneOf(query.values.status, STORED_STATUSES);
  const [page, options] = await Promise.all([
    apiFetch<Page<PromotionRow>>(
      'store',
      withQuery('/backoffice/promotions', {
        text: query.values.text,
        status,
        page: query.page,
        pageSize: 20,
      }),
    ),
    promotionFormOptions(user.permissions),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Promociones"
        description="Descuentos automáticos y con cupón. Nacen en borrador; al activarlas, las de descuento alto esperan la aprobación del ERP."
        actions={
          <ActionButton
            label="Nueva promoción"
            title="Nueva promoción"
            description="Queda en borrador: revísala y actívala desde su detalle."
            request={{ api: 'store', path: '/backoffice/promotions' }}
            fields={promotionFields(options)}
            redirect="/tienda/promociones/{id}"
            success="Promoción creada"
          />
        }
      />
      <QueryForm
        path="/tienda/promociones"
        values={query.values}
        keep={{ status }}
        fields={[{ name: 'text', label: 'Buscar', placeholder: 'Código o nombre' }]}
      />
      <FilterChips
        label="Estado"
        options={STORED_STATUSES.map((value) => ({ value, label: labelOf(PROMOTION_STATUS, value) }))}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(promotion) => promotion.id}
        empty="No hay promociones con esos filtros."
        columns={[
          {
            header: 'Promoción',
            cell: (promotion) => (
              <div className="grid">
                <Link
                  href={`/tienda/promociones/${promotion.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {promotion.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{promotion.code}</span>
              </div>
            ),
          },
          {
            header: 'Tipo',
            cell: (promotion) => (
              <div className="flex flex-wrap gap-1">
                <StatusBadge map={PROMOTION_CLASS} value={promotion.promotionClass} />
                <StatusBadge map={TRIGGER} value={promotion.trigger} />
              </div>
            ),
          },
          {
            header: 'Vigencia',
            cell: (promotion) =>
              `${formatDateTime(promotion.startsAt)} – ${promotion.endsAt === null ? 'sin fin' : formatDateTime(promotion.endsAt)}`,
          },
          { header: 'Usos', align: 'right', cell: (promotion) => promotion.usedCount },
          {
            header: 'Estado',
            cell: (promotion) => <StatusBadge map={PROMOTION_STATUS} value={promotion.status} />,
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
