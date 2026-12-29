import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DownloadLink } from '@/components/download-link';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CHECK_STATUS,
  type Checklist,
  PERIOD_STATUS,
  REASON_FIELD,
  periodLabel,
  periodParam,
} from '@/features/accounting/accounting';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Cierre del periodo' };

export default async function PeriodPage({ params }: { readonly params: Promise<{ period: string }> }) {
  const user = await requirePermission('erp:accounting.read');
  const period = periodParam((await params).period);
  if (period === undefined) notFound();
  const checklist = await loadOrNotFound(() =>
    apiFetch<Checklist>('erp', `/accounting/periods/${period}/checklist`),
  );
  if (checklist === null) notFound();
  const open = checklist.status !== 'closed';
  const blocking = checklist.items.filter((item) => item.blocking && item.status === 'failed').length;
  const fxPending = checklist.items.some(
    (item) => item.code === 'fx_revaluation' && item.status === 'failed',
  );
  const can = (permission: string) => hasPermission(user.permissions, permission);

  return (
    <div className="grid gap-4">
      <PageHeader
        title={<span className="capitalize">{periodLabel(period)}</span>}
        description="Lista de verificación del cierre mensual: los puntos bloqueantes deben estar listos para cerrar."
        back={{ href: `/contabilidad/periodos?year=${period.slice(0, 4)}`, label: 'Periodos' }}
        badge={<StatusBadge map={PERIOD_STATUS} value={checklist.status} />}
        actions={
          <div className="flex flex-wrap gap-2">
            {open && fxPending && can('erp:accounting.post') && (
              <ActionButton
                label="Diferencia de cambio"
                title="Diferencia de cambio de cierre"
                description="Revalúa los saldos monetarios en dólares al tipo de cambio de cierre del mes y registra la ganancia o pérdida."
                submitLabel="Revaluar"
                request={{
                  api: 'erp',
                  method: 'POST',
                  path: `/accounting/periods/${period}/fx-revaluation`,
                  noBody: true,
                }}
                success="Diferencia de cambio registrada"
                variant="outline"
              />
            )}
            {open && can('erp:accounting.close_period') && (
              <ActionButton
                label="Cerrar el mes"
                title={`Cerrar ${periodLabel(period)}`}
                description={
                  blocking > 0
                    ? `Quedan ${blocking} puntos bloqueantes: el cierre los vuelve a revisar después de contabilizar lo pendiente.`
                    : 'Contabiliza lo pendiente y bloquea el periodo: no se podrá registrar nada con fecha de este mes.'
                }
                submitLabel="Cerrar"
                request={{ api: 'erp', method: 'POST', path: `/accounting/periods/${period}/close` }}
                fields={[{ name: 'notes', label: 'Notas', kind: 'textarea', maxLength: 500 }]}
                confirm={{
                  title: '¿Cerrar el periodo?',
                  description: 'Solo un administrador puede reabrirlo, con motivo.',
                }}
                success="Periodo cerrado"
              />
            )}
            {!open && can('erp:periods.reopen') && (
              <ActionButton
                label="Reabrir"
                title="Reabrir el periodo"
                description="Queda auditado con el motivo. Lo registrado después cambia los libros ya entregados."
                submitLabel="Reabrir"
                request={{ api: 'erp', method: 'POST', path: `/accounting/periods/${period}/reopen` }}
                fields={[{ ...REASON_FIELD, maxLength: 500 }]}
                confirm={{ title: '¿Reabrir el periodo?', description: 'El cambio queda en la auditoría.' }}
                success="Periodo reabierto"
                variant="destructive"
              />
            )}
          </div>
        }
      />
      <Section title="Lista de verificación">
        <RecordTable
          rows={checklist.items}
          rowKey={(item) => item.code}
          columns={[
            {
              header: 'Punto',
              cell: (item) => (
                <div className="grid">
                  <span className="font-medium">{item.title}</span>
                  {!item.blocking && <span className="text-xs text-muted-foreground">Informativo</span>}
                </div>
              ),
            },
            { header: 'Estado', cell: (item) => <StatusBadge map={CHECK_STATUS} value={item.status} /> },
            { header: 'Detalle', cell: (item) => item.detail },
          ]}
        />
        <p className="text-sm text-muted-foreground">
          Lo que falta contabilizar está en{' '}
          <Link href={`/contabilidad/pendientes?period=${period}`} className="underline">
            Pendientes
          </Link>
          .
        </p>
      </Section>
      <Section title="Para el contador">
        <div className="flex flex-wrap gap-2">
          <Link href={`/contabilidad/balance?period=${period}`} className="text-sm underline">
            Balance de comprobación
          </Link>
          <DownloadLink
            api="erp"
            path={`/accounting/exports/journal?period=${period}`}
            label="Libro diario (CSV)"
          />
          <DownloadLink
            api="erp"
            path={`/accounting/exports/ple/diario?period=${period}`}
            label="PLE Diario 5.1"
          />
          <DownloadLink
            api="erp"
            path={`/accounting/exports/ple/mayor?period=${period}`}
            label="PLE Mayor 6.1"
          />
        </div>
      </Section>
    </div>
  );
}
