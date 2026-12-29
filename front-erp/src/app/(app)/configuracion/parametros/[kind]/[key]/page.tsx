import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  SETTING_KIND,
  type Setting,
  VERSION_STATE,
  settingName,
  settingValue,
  settingVersionFields,
  versionState,
} from '@/features/settings/settings';
import { formatDate, limaToday } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Parámetro' };

const KINDS = new Set(['tax_parameter', 'business_policy']);

export default async function SettingPage({
  params,
}: {
  readonly params: Promise<{ kind: string; key: string }>;
}) {
  await requirePermission('erp:settings.manage');
  const { kind, key } = await params;
  if (!KINDS.has(kind) || !/^[a-z][a-z0-9_]{0,59}$/.test(key)) notFound();
  const versions = await apiFetch<Setting[]>('erp', `/settings/${kind}/${key}/versions`);
  const today = limaToday();
  const current =
    versions.find((version) => versionState(version, today) === 'current') ?? versions.at(-1) ?? null;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={settingName(key)}
        description="Historial de versiones: la vigente rige hoy; las programadas, desde su fecha. Una versión no se edita: se programa otra."
        back={{ href: '/configuracion/parametros', label: 'Parámetros' }}
        badge={<StatusBadge map={SETTING_KIND} value={kind} />}
        actions={
          <ActionButton
            label="Programar versión"
            title={`Nueva versión de ${settingName(key)}`}
            description="La tienda recibe los parámetros que usa (IGV, plazos) apenas se guarda."
            request={{ api: 'erp', path: `/settings/${kind}/${key}/versions` }}
            fields={settingVersionFields(today, current)}
            success="Versión programada"
          />
        }
      />
      <RecordTable
        rows={[...versions].reverse()}
        rowKey={(version) => version.validFrom}
        empty="Este parámetro todavía no tiene versiones."
        columns={[
          {
            header: 'Vigencia',
            cell: (version) =>
              `${formatDate(version.validFrom)} – ${version.validTo === null ? 'sin fin' : formatDate(version.validTo)}`,
          },
          {
            header: 'Estado',
            cell: (version) => <StatusBadge map={VERSION_STATE} value={versionState(version, today)} />,
          },
          {
            header: 'Valor',
            cell: (version) => <code className="text-xs break-all">{settingValue(version.value)}</code>,
          },
          { header: 'Motivo', cell: (version) => version.notes ?? '—' },
        ]}
      />
    </div>
  );
}
