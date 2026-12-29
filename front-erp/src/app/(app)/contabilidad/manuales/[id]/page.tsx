import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  JOURNALS,
  MANUAL_KIND,
  MANUAL_STATUS,
  type ManualEntry,
  REASON_FIELD,
  manualEntryFields,
} from '@/features/accounting/accounting';
import { formatDate, formatDateTime, formatMoney, limaToday } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Asiento manual' };

export default async function ManualEntryPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:accounting.read');
  const { id } = await params;
  const entry = await loadOrNotFound(() => apiFetch<ManualEntry>('erp', `/accounting/manual-entries/${id}`));
  if (entry === null) notFound();
  const canPost = hasPermission(user.permissions, 'erp:accounting.post');
  const path = `/accounting/manual-entries/${entry.id}`;
  const inSoles = entry.lines.every((line) => line.currency === 'PEN');
  const debit = entry.lines.reduce((sum, line) => sum + line.debitCents, 0);
  const credit = entry.lines.reduce((sum, line) => sum + line.creditCents, 0);

  const actions = canPost && (
    <div className="flex flex-wrap gap-2">
      {entry.status === 'draft' && inSoles && (
        <ActionButton
          label="Editar"
          title={`Editar ${entry.code}`}
          submitLabel="Guardar"
          request={{ api: 'erp', method: 'PUT', path, body: { version: entry.version } }}
          fields={manualEntryFields(limaToday(), entry)}
          success="Asiento guardado"
          variant="outline"
        />
      )}
      {entry.status === 'draft' && (
        <ActionButton
          label="Enviar a aprobación"
          title="Enviar a aprobación"
          description="Otra persona con permiso lo aprueba o rechaza; mientras tanto no se puede editar."
          submitLabel="Enviar"
          request={{ api: 'erp', method: 'POST', path: `${path}/submit`, body: { version: entry.version } }}
          success="Asiento enviado a aprobación"
        />
      )}
      {entry.status === 'approved' && (
        <ActionButton
          label="Contabilizar"
          title="Contabilizar el asiento"
          description="Pasa al libro diario en el periodo de su fecha, que debe estar abierto."
          submitLabel="Contabilizar"
          request={{ api: 'erp', method: 'POST', path: `${path}/post`, body: { version: entry.version } }}
          confirm={{
            title: '¿Contabilizar?',
            description: 'Ya contabilizado, solo se corrige con un extorno.',
          }}
          success="Asiento contabilizado"
        />
      )}
      {['draft', 'pending_approval', 'approved'].includes(entry.status) && (
        <ActionButton
          label="Anular"
          title="Anular el asiento manual"
          submitLabel="Anular"
          request={{ api: 'erp', method: 'POST', path: `${path}/cancel`, body: { version: entry.version } }}
          fields={[{ ...REASON_FIELD, maxLength: 500 }]}
          confirm={{ title: '¿Anular?', description: 'El asiento anulado no se puede recuperar.' }}
          success="Asiento anulado"
          variant="destructive"
        />
      )}
    </div>
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Asiento manual ${entry.code}`}
        description={entry.description}
        back={{ href: '/contabilidad/manuales', label: 'Asientos manuales' }}
        badge={<StatusBadge map={MANUAL_STATUS} value={entry.status} />}
        actions={actions}
      />
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            ['Tipo', labelOf(MANUAL_KIND, entry.kind)],
            ['Diario', `${entry.journalCode} · ${labelOf(JOURNALS, entry.journalCode)}`],
            ['Fecha', formatDate(entry.date)],
            ['Total', formatMoney(entry.totalCents)],
            [
              'Registrado',
              `${formatDateTime(entry.createdAt)}${entry.createdByName ? ` por ${entry.createdByName}` : ''}`,
            ],
            entry.statusReason !== null && ['Motivo', entry.statusReason],
            entry.approvalRequestId !== null && [
              'Aprobación',
              <Link key="a" href={`/aprobaciones/${entry.approvalRequestId}`} className="underline">
                Ver solicitud
              </Link>,
            ],
            entry.journalEntryId !== null && [
              'En el libro diario',
              <Link key="j" href={`/contabilidad/asientos/${entry.journalEntryId}`} className="underline">
                {entry.cuo ?? 'Ver asiento'}
              </Link>,
            ],
            entry.postedAt !== null && ['Contabilizado', formatDateTime(entry.postedAt)],
          ]}
        />
      </Section>
      <Section title="Líneas">
        <RecordTable
          rows={entry.lines}
          rowKey={(_line, index) => String(index)}
          columns={[
            {
              header: 'Cuenta',
              cell: (line) => <span className="font-mono text-xs">{line.accountCode}</span>,
            },
            { header: 'Glosa', cell: (line) => line.description ?? '—' },
            {
              header: 'Tercero y comprobante',
              cell: (line) => (
                <div className="grid text-xs">
                  {line.party !== null && (
                    <span>
                      {line.party.docNumber} · {line.party.name}
                    </span>
                  )}
                  {line.document !== null && (
                    <span className="text-muted-foreground">
                      {line.document.typeCode} {line.document.series}-{line.document.number} ·{' '}
                      {formatDate(line.document.date)}
                    </span>
                  )}
                  {line.party === null && line.document === null && '—'}
                </div>
              ),
            },
            {
              header: 'Moneda',
              cell: (line) =>
                line.currency === 'PEN' || line.foreignAmountCents === null
                  ? line.currency
                  : `${formatMoney(line.foreignAmountCents, line.currency)} × ${line.exchangeRate ?? ''}`,
            },
            {
              header: 'Debe',
              align: 'right',
              cell: (line) => (line.debitCents === 0 ? '' : formatMoney(line.debitCents)),
            },
            {
              header: 'Haber',
              align: 'right',
              cell: (line) => (line.creditCents === 0 ? '' : formatMoney(line.creditCents)),
            },
          ]}
        />
        <p className="text-right text-sm font-medium">
          Debe {formatMoney(debit)} · Haber {formatMoney(credit)}
        </p>
      </Section>
    </div>
  );
}
