import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type EventType, type PostingRule, ruleFields } from '@/features/accounting/accounting';
import { formatDate, limaToday } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Regla de contabilización' };

const json = (value: unknown) =>
  value === null || value === undefined || Object.keys(value as object).length === 0
    ? '—'
    : JSON.stringify(value);

export default async function RulePage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:accounting.read');
  const { id } = await params;
  const [rules, events] = await Promise.all([
    apiFetch<PostingRule[]>('erp', '/accounting/posting-rules'),
    apiFetch<EventType[]>('erp', '/accounting/event-types'),
  ]);
  const rule = rules.find((item) => item.id === id);
  if (rule === undefined) notFound();
  const event = events.find((item) => item.eventType === rule.eventType);

  return (
    <div className="grid gap-4">
      <PageHeader
        title={rule.name}
        description={event?.description}
        back={{ href: `/contabilidad/reglas?eventType=${rule.eventType}`, label: 'Reglas' }}
        actions={
          hasPermission(user.permissions, 'erp:accounting.configure') && (
            <ActionButton
              label="Editar"
              title={`Editar ${rule.code}`}
              description="Reemplaza la regla; lo ya contabilizado no cambia (para rehacerlo, extornar y volver a generar)."
              submitLabel="Guardar"
              request={{
                api: 'erp',
                method: 'PUT',
                path: `/accounting/posting-rules/${rule.id}`,
                body: { code: rule.code, eventType: rule.eventType },
              }}
              fields={ruleFields(events, limaToday(), rule)}
              success="Regla guardada"
            />
          )
        }
      />
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            ['Código', rule.code],
            ['Evento', rule.eventType],
            ['Diario', rule.journalCode],
            ['Prioridad', rule.priority],
            ['Estado', rule.isActive ? 'Activa' : 'Inactiva'],
            [
              'Vigencia',
              `${formatDate(rule.validFrom)} – ${rule.validTo === null ? 'sin fin' : formatDate(rule.validTo)}`,
            ],
            [
              'Condiciones',
              <code key="c" className="text-xs">
                {json(rule.conditions)}
              </code>,
            ],
            ['Glosa', rule.descriptionTemplate ?? '—'],
          ]}
        />
      </Section>
      {event !== undefined && (
        <Section title="Lo que trae el evento">
          <DetailList
            columns={2}
            items={[
              ['Dimensiones', event.dimensions.join(', ') || '—'],
              ['Montos', event.amounts.join(', ') || '—'],
              event.itemDimensions !== undefined && ['Dimensiones por ítem', event.itemDimensions.join(', ')],
              event.itemAmounts !== undefined && [
                'Montos por ítem',
                event.itemAmounts.map((amount) => `items.${amount}`).join(', '),
              ],
            ]}
          />
        </Section>
      )}
      <Section title="Líneas">
        <RecordTable
          rows={rule.lines}
          rowKey={(line) => String(line.lineNumber)}
          columns={[
            { header: '#', cell: (line) => line.lineNumber },
            { header: 'Lado', cell: (line) => (line.side === 'debit' ? 'Debe' : 'Haber') },
            {
              header: 'Cuenta',
              cell: (line) =>
                line.accountCode ?? (
                  <span className="text-muted-foreground">por {line.determinationKey}</span>
                ),
            },
            { header: 'Monto', cell: (line) => <code className="text-xs">{line.amountSource}</code> },
            {
              header: 'Condiciones',
              cell: (line) => <code className="text-xs">{json(line.conditions)}</code>,
            },
            {
              header: 'Lleva',
              cell: (line) =>
                [line.withParty && 'tercero y comprobante', line.withCostCenter && 'centro de costo']
                  .filter(Boolean)
                  .join(', ') || '—',
            },
          ]}
        />
      </Section>
    </div>
  );
}
