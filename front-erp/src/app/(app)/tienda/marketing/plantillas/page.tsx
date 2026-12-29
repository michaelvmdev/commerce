import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CATEGORY,
  CONTENT_SOURCE,
  type TemplateRow,
  marketingTabs,
} from '@/features/store/marketing/marketing';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, param, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Plantillas de correo' };

const ACTIVE = { true: ['Se envía', 'success'], false: ['Desactivada', 'outline'] } as const;

export default async function TemplatesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:notifications.manage');
  const category = oneOf(param(await searchParams, 'category'), ['transactional', 'marketing'] as const);
  const templates = await apiFetch<TemplateRow[]>('store', '/backoffice/notifications/templates');
  const rows =
    category === undefined ? templates : templates.filter((template) => template.category === category);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Marketing"
        description="Plantillas de los correos de la tienda: cada cambio es una versión nueva e inmutable; se puede volver a la de fábrica."
      />
      <LinkTabs label="Marketing" tabs={marketingTabs('templates', user.permissions)} />
      <FilterChips
        label="Tipo"
        options={[
          { value: 'transactional', label: 'Transaccionales' },
          { value: 'marketing', label: 'Marketing' },
        ]}
        current={category}
        href={(value) =>
          value === undefined
            ? '/tienda/marketing/plantillas'
            : `/tienda/marketing/plantillas?category=${value}`
        }
      />
      <RecordTable
        rows={rows}
        rowKey={(template) => template.code}
        empty="No hay plantillas."
        columns={[
          {
            header: 'Plantilla',
            cell: (template) => (
              <div className="grid">
                <Link
                  href={`/tienda/marketing/plantillas/${template.code}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {template.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{template.code}</span>
              </div>
            ),
          },
          { header: 'Tipo', cell: (template) => <StatusBadge map={CATEGORY} value={template.category} /> },
          {
            header: 'Contenido',
            cell: (template) => (
              <span className="flex items-center gap-1">
                <StatusBadge map={CONTENT_SOURCE} value={template.contentSource} />
                {template.activeVersionNumber !== null && (
                  <span className="text-xs text-muted-foreground">v{template.activeVersionNumber}</span>
                )}
              </span>
            ),
          },
          { header: 'Versiones', align: 'right', cell: (template) => template.versionsCount },
          {
            header: 'Estado',
            cell: (template) => (
              <span className="flex items-center gap-1">
                <StatusBadge map={ACTIVE} value={String(template.isActive)} />
                {template.mandatory && <span className="text-xs text-muted-foreground">obligatoria</span>}
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}
