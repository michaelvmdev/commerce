import type { Metadata } from 'next';
import Link from 'next/link';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  SETTING_KIND,
  type Setting,
  settingHref,
  settingName,
  settingValue,
  settingsTabs,
} from '@/features/settings/settings';
import { formatDate, limaToday } from '@/lib/format';
import { dateParam } from '@/features/reports/reports';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { param, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Parámetros y políticas' };

export default async function SettingsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:settings.manage');
  const date = dateParam(param(await searchParams, 'date')) ?? limaToday();
  const effective = await apiFetch<{ date: string; settings: Setting[] }>(
    'erp',
    withQuery('/settings/effective', { date }),
  );
  const rows = [...effective.settings].sort(
    (a, b) => a.kind.localeCompare(b.kind) || settingName(a.key).localeCompare(settingName(b.key)),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Configuración"
        description="Valores vigentes en la fecha: cada cambio es una versión nueva que rige desde hoy o después, nunca hacia atrás."
      />
      <LinkTabs label="Configuración" tabs={settingsTabs('parameters')} />
      <QueryForm
        path="/configuracion/parametros"
        values={{ date }}
        fields={[{ name: 'date', label: 'Vigentes al', type: 'date' }]}
      />
      <RecordTable
        rows={rows}
        rowKey={(setting) => `${setting.kind}/${setting.key}`}
        empty="No hay valores vigentes en esa fecha."
        columns={[
          {
            header: 'Parámetro',
            cell: (setting) => (
              <div className="grid">
                <Link href={settingHref(setting)} className="font-medium underline-offset-4 hover:underline">
                  {settingName(setting.key)}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{setting.key}</span>
              </div>
            ),
          },
          { header: 'Tipo', cell: (setting) => <StatusBadge map={SETTING_KIND} value={setting.kind} /> },
          {
            header: 'Valor',
            cell: (setting) => <code className="text-xs break-all">{settingValue(setting.value)}</code>,
          },
          {
            header: 'Vigencia',
            cell: (setting) =>
              `${formatDate(setting.validFrom)} – ${setting.validTo === null ? 'sin fin' : formatDate(setting.validTo)}`,
          },
        ]}
      />
    </div>
  );
}
