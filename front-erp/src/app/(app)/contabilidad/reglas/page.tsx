import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type EventType, type PostingRule, ruleFields, setupTabs } from '@/features/accounting/accounting';
import { formatDate, limaToday } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Reglas de contabilización' };

export default async function RulesPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  const user = await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/reglas', await searchParams, ['eventType']);
  const events = await apiFetch<EventType[]>('erp', '/accounting/event-types');
  const eventType = oneOf(
    query.values.eventType,
    events.map((event) => event.eventType),
  );
  const rules = await apiFetch<PostingRule[]>('erp', withQuery('/accounting/posting-rules', { eventType }));
  const describe = (type: string) => events.find((event) => event.eventType === type)?.description ?? type;

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Configuración contable"
        description="Qué asiento genera cada evento: gana la regla vigente de mayor prioridad cuyas condiciones cumple el documento. Cambiarla no rehace lo ya contabilizado."
        actions={
          hasPermission(user.permissions, 'erp:accounting.configure') && (
            <ActionButton
              label="Nueva regla"
              title="Nueva regla de contabilización"
              submitLabel="Crear"
              request={{ api: 'erp', method: 'POST', path: '/accounting/posting-rules' }}
              fields={ruleFields(events, limaToday())}
              redirect="/contabilidad/reglas/{id}"
              success="Regla creada"
            />
          )
        }
      />
      <LinkTabs label="Configuración contable" tabs={setupTabs('rules')} />
      <FilterChips
        label="Evento"
        options={events.map((event) => ({ value: event.eventType, label: event.eventType }))}
        current={eventType}
        href={(value) => query.href({ eventType: value })}
      />
      <RecordTable
        rows={rules}
        rowKey={(rule) => rule.id}
        empty="No hay reglas para este evento."
        columns={[
          {
            header: 'Regla',
            cell: (rule) => (
              <div className="grid">
                <Link
                  href={`/contabilidad/reglas/${rule.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {rule.name}
                </Link>
                <span className="font-mono text-xs text-muted-foreground">{rule.code}</span>
              </div>
            ),
          },
          {
            header: 'Evento y condiciones',
            cell: (rule) => (
              <div className="grid" title={describe(rule.eventType)}>
                <span className="font-mono text-xs">{rule.eventType}</span>
                {Object.keys(rule.conditions).length > 0 && (
                  <code className="text-xs text-muted-foreground">{JSON.stringify(rule.conditions)}</code>
                )}
              </div>
            ),
          },
          { header: 'Diario', cell: (rule) => rule.journalCode },
          { header: 'Prioridad', align: 'right', cell: (rule) => rule.priority },
          {
            header: 'Vigencia',
            cell: (rule) =>
              `${formatDate(rule.validFrom)} – ${rule.validTo === null ? 'sin fin' : formatDate(rule.validTo)}${rule.isActive ? '' : ' · inactiva'}`,
          },
        ]}
      />
    </div>
  );
}
