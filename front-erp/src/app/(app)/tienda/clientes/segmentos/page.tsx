import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  SEGMENT_TYPE,
  type Segment,
  customersTabs,
  describeRules,
  previewFields,
  segmentFields,
} from '@/features/store/customers/customers';
import { rfmNames } from '@/features/store/customers/rfm-names';
import { formatDateTime, formatMoney } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Segmentos de clientes' };

const ACTIVE = { true: ['Activo', 'success'], false: ['Inactivo', 'outline'] } as const;

export default async function SegmentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:customers.read');
  const canWrite = hasPermission(user.permissions, 'ecommerce:marketing.write');
  const query = listQuery('/tienda/clientes/segmentos', await searchParams, ['q', 'type']);
  const type = oneOf(query.values.type, ['static', 'dynamic'] as const);
  const [page, names] = await Promise.all([
    apiFetch<Page<Segment>>(
      'store',
      withQuery('/backoffice/segments', { q: query.values.q, type, page: query.page, pageSize: 20 }),
    ),
    rfmNames(),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Clientes"
        description="Segmentos estáticos (por correo) y dinámicos (por reglas, recalculados cada noche). Los dinámicos solo incluyen a quien dio el consentimiento de perfilamiento."
        actions={
          canWrite && (
            <div className="flex flex-wrap gap-2">
              <ActionButton
                label="Probar reglas"
                variant="outline"
                title="Vista previa de un segmento"
                description="Cuántos clientes cumplirían las reglas hoy, sin guardar."
                request={{ api: 'store', path: '/backoffice/segments/preview' }}
                fields={previewFields(null)}
                reveal={{
                  field: 'count',
                  title: 'Clientes que cumplen las reglas',
                  description: 'Con las métricas de la última corrida nocturna.',
                }}
                success="Vista previa lista"
              />
              <ActionButton
                label="Nuevo segmento"
                title="Nuevo segmento"
                request={{ api: 'store', path: '/backoffice/segments' }}
                fields={segmentFields()}
                redirect="/tienda/clientes/segmentos/{id}"
                success="Segmento creado"
              />
            </div>
          )
        }
      />
      <LinkTabs label="Clientes" tabs={customersTabs('segments', user.permissions)} />
      <QueryForm
        path="/tienda/clientes/segmentos"
        values={query.values}
        keep={{ type }}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Código o nombre' }]}
      />
      <FilterChips
        label="Tipo"
        options={[
          { value: 'dynamic', label: 'Dinámicos' },
          { value: 'static', label: 'Estáticos' },
        ]}
        current={type}
        href={(value) => query.href({ type: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(segment) => segment.id}
        empty="No hay segmentos."
        columns={[
          {
            header: 'Segmento',
            cell: (segment) => (
              <div className="grid">
                <Link
                  href={`/tienda/clientes/segmentos/${segment.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {segment.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{segment.code}</span>
              </div>
            ),
          },
          { header: 'Tipo', cell: (segment) => <StatusBadge map={SEGMENT_TYPE} value={segment.type} /> },
          {
            header: 'Reglas',
            cell: (segment) =>
              segment.type === 'static' ? (
                'Lista de correos'
              ) : (
                <span className="line-clamp-2 max-w-sm text-xs">
                  {describeRules(segment.rules, formatMoney, names)}
                </span>
              ),
          },
          { header: 'Miembros', align: 'right', cell: (segment) => segment.membersCount },
          { header: 'Calculado', cell: (segment) => formatDateTime(segment.lastComputedAt) },
          {
            header: 'Estado',
            cell: (segment) => <StatusBadge map={ACTIVE} value={String(segment.isActive)} />,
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
