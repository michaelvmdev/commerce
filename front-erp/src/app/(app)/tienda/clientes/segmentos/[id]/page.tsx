import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ADD_MEMBERS_FIELDS,
  SEGMENT_TYPE,
  type Segment,
  type SegmentMember,
  describeRules,
  segmentFields,
} from '@/features/store/customers/customers';
import { rfmNames } from '@/features/store/customers/rfm-names';
import { formatDateTime, formatMoney } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Segmento de clientes' };

export default async function SegmentPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ id: string }>;
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:customers.read');
  const canWrite = hasPermission(user.permissions, 'ecommerce:marketing.write');
  const { id } = await params;
  const segment = await loadOrNotFound(() => apiFetch<Segment>('store', `/backoffice/segments/${id}`));
  if (segment === null) notFound();
  const base = `/tienda/clientes/segmentos/${segment.id}`;
  const query = listQuery(base, await searchParams, ['q']);
  const path = `/backoffice/segments/${segment.id}`;
  const [members, names] = await Promise.all([
    apiFetch<Page<SegmentMember>>(
      'store',
      withQuery(`${path}/members`, { q: query.values.q, page: query.page, pageSize: 20 }),
    ),
    rfmNames(),
  ]);
  const isStatic = segment.type === 'static';

  return (
    <div className="grid gap-4">
      <PageHeader
        title={segment.name}
        description={segment.description ?? segment.code}
        back={{ href: '/tienda/clientes/segmentos', label: 'Segmentos' }}
        badge={<StatusBadge map={SEGMENT_TYPE} value={segment.type} />}
        actions={
          canWrite && (
            <div className="flex flex-wrap gap-2">
              <ActionButton
                label="Editar"
                variant="outline"
                title={`Editar ${segment.name}`}
                description={
                  isStatic
                    ? undefined
                    : 'Con reglas nuevas o al reactivarlo, recalcula sus miembros al instante.'
                }
                request={{ api: 'store', method: 'PUT', path, body: { version: segment.version } }}
                fields={segmentFields(segment)}
                success="Segmento guardado"
              />
              {!isStatic && segment.isActive && (
                <ActionButton
                  label="Recalcular"
                  variant="outline"
                  request={{ api: 'store', path: `${path}/recompute`, noBody: true }}
                  success="Miembros recalculados"
                />
              )}
              {isStatic && (
                <ActionButton
                  label="Agregar clientes"
                  title="Agregar clientes por correo"
                  request={{ api: 'store', path: `${path}/members` }}
                  fields={ADD_MEMBERS_FIELDS}
                  success="Clientes agregados"
                />
              )}
            </div>
          )
        }
      />
      <Section title="Definición">
        <DetailList
          columns={3}
          items={[
            ['Código', segment.code],
            ['Estado', segment.isActive ? 'Activo' : 'Inactivo'],
            ['Miembros', segment.membersCount],
            !isStatic && ['Reglas', describeRules(segment.rules, formatMoney, names)],
            ['Último cálculo', formatDateTime(segment.lastComputedAt)],
            ['Actualizado', formatDateTime(segment.updatedAt)],
          ]}
        />
      </Section>
      <Section title="Miembros">
        <QueryForm
          path={base}
          values={query.values}
          fields={[{ name: 'q', label: 'Buscar', placeholder: 'Correo o nombre' }]}
        />
        <RecordTable
          rows={members.items}
          rowKey={(member) => member.customerId}
          empty="Sin miembros."
          columns={[
            {
              header: 'Cliente',
              cell: (member) => (
                <div className="grid">
                  <span>{`${member.firstName} ${member.lastName}`.trim() || member.email}</span>
                  <span className="text-xs text-muted-foreground">{member.email}</span>
                </div>
              ),
            },
            {
              header: 'RFM',
              cell: (member) =>
                member.rfmSegment === null ? '—' : (names.get(member.rfmSegment) ?? member.rfmSegment),
            },
            { header: 'Pedidos', align: 'right', cell: (member) => member.ordersCount },
            { header: 'Gasto', align: 'right', cell: (member) => formatMoney(member.totalSpentCents) },
            { header: 'Última compra', cell: (member) => formatDateTime(member.lastOrderAt) },
            { header: 'Desde', cell: (member) => formatDateTime(member.addedAt) },
            ...(isStatic && canWrite
              ? [
                  {
                    header: '',
                    cell: (member: SegmentMember) => (
                      <ActionButton
                        label="Quitar"
                        variant="outline"
                        size="sm"
                        confirm={{ title: 'Quitar del segmento', description: member.email }}
                        request={{
                          api: 'store',
                          method: 'DELETE',
                          path: `${path}/members/${member.customerId}`,
                          noBody: true,
                        }}
                        success="Cliente quitado"
                      />
                    ),
                  },
                ]
              : []),
          ]}
        />
        <Pagination
          page={members.page}
          pageSize={members.pageSize}
          total={members.total}
          href={(next) => query.href({ page: next })}
        />
      </Section>
    </div>
  );
}
