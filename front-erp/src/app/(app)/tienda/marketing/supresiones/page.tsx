import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  SUPPRESSION_FIELDS,
  SUPPRESSION_REASON,
  SUPPRESSION_REASONS,
  type Suppression,
  marketingTabs,
} from '@/features/store/marketing/marketing';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Direcciones suprimidas' };

export default async function SuppressionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:notifications.manage');
  const query = listQuery('/tienda/marketing/supresiones', await searchParams, ['q', 'reason']);
  const reason = oneOf(query.values.reason, SUPPRESSION_REASONS);
  const page = await apiFetch<Page<Suppression>>(
    'store',
    withQuery('/backoffice/notifications/suppressions', {
      q: query.values.q,
      reason,
      page: query.page,
      pageSize: 20,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Marketing"
        description="Direcciones que no reciben marketing: rebotes duros y quejas de spam (llegan solas), bajas y altas manuales."
        actions={
          <ActionButton
            label="Suprimir dirección"
            title="Suprimir una dirección"
            request={{ api: 'store', path: '/backoffice/notifications/suppressions' }}
            fields={SUPPRESSION_FIELDS}
            success="Dirección suprimida"
          />
        }
      />
      <LinkTabs label="Marketing" tabs={marketingTabs('suppressions', user.permissions)} />
      <QueryForm
        path="/tienda/marketing/supresiones"
        values={query.values}
        keep={{ reason }}
        fields={[{ name: 'q', label: 'Correo', placeholder: 'cliente@correo.pe' }]}
      />
      <FilterChips
        label="Motivo"
        options={SUPPRESSION_REASONS.map((value) => ({ value, label: labelOf(SUPPRESSION_REASON, value) }))}
        current={reason}
        href={(value) => query.href({ reason: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(suppression) => suppression.id}
        empty="No hay direcciones suprimidas."
        columns={[
          { header: 'Dirección', cell: (suppression) => suppression.address },
          {
            header: 'Motivo',
            cell: (suppression) => <StatusBadge map={SUPPRESSION_REASON} value={suppression.reason} />,
          },
          { header: 'Desde', cell: (suppression) => formatDateTime(suppression.createdAt) },
          {
            header: '',
            cell: (suppression) => (
              <ActionButton
                label="Quitar"
                variant="outline"
                size="sm"
                confirm={{
                  title: 'Quitar de la lista',
                  description: `${suppression.address} vuelve a recibir correos (si dio su consentimiento).`,
                }}
                request={{
                  api: 'store',
                  method: 'DELETE',
                  path: `/backoffice/notifications/suppressions/${suppression.id}`,
                  noBody: true,
                }}
                success="Dirección quitada"
              />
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
