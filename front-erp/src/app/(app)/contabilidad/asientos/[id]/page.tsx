import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ENTRY_STATUS,
  type EntryDetail,
  JOURNALS,
  REASON_FIELD,
  SOURCE_TYPE,
  periodLabel,
} from '@/features/accounting/accounting';
import { formatDate, formatDateTime, formatMoney, trimDecimal } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Asiento contable' };

/** Documento de origen del asiento automático, en su pantalla. */
function sourceHref(type: string | null, id: string | null): string | null {
  if (type === null || id === null) return null;
  const paths: Record<string, string> = {
    invoice: '/facturacion',
    inventory_document: '/inventario/documentos',
    supplier_invoice: '/cuentas-por-pagar',
    manual_journal_entry: '/contabilidad/manuales',
    psp_settlement: '/cobranzas/liquidaciones',
  };
  return paths[type] === undefined ? null : `${paths[type]}/${id}`;
}

export default async function EntryPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:accounting.read');
  const { id } = await params;
  const entry = await loadOrNotFound(() => apiFetch<EntryDetail>('erp', `/accounting/entries/${id}`));
  if (entry === null) notFound();
  const source = sourceHref(entry.sourceType, entry.sourceId);
  const debit = entry.lines.reduce((sum, line) => sum + line.debitCents, 0);
  const credit = entry.lines.reduce((sum, line) => sum + line.creditCents, 0);

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Asiento ${entry.cuo}`}
        description={entry.description}
        back={{ href: '/contabilidad', label: 'Asientos' }}
        badge={<StatusBadge map={ENTRY_STATUS} value={entry.status} />}
        actions={
          entry.status === 'posted' &&
          entry.reversalOfId === null &&
          hasPermission(user.permissions, 'erp:accounting.post') && (
            <ActionButton
              label="Extornar"
              title="Extornar el asiento"
              description={
                entry.isAutomatic
                  ? 'Se registra el asiento inverso con fecha de hoy; el documento se vuelve a contabilizar con las reglas vigentes.'
                  : 'Se registra el asiento inverso con fecha de hoy.'
              }
              submitLabel="Extornar"
              request={{ api: 'erp', method: 'POST', path: `/accounting/entries/${entry.id}/reversal` }}
              fields={[REASON_FIELD]}
              confirm={{
                title: '¿Extornar el asiento?',
                description: 'El extorno queda en el libro diario y no se puede deshacer.',
              }}
              redirect="/contabilidad/asientos/{id}"
              success="Asiento extornado"
              variant="outline"
            />
          )
        }
      />
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            ['Periodo', periodLabel(entry.period)],
            ['Fecha', formatDate(entry.date)],
            [
              'Diario',
              `${entry.journalCode} · ${labelOf(JOURNALS, entry.journalCode)} · N.º ${entry.entryNumber}`,
            ],
            ['Origen', entry.isAutomatic ? 'Automático' : 'Manual'],
            entry.sourceType !== null && [
              'Documento',
              source === null ? (
                labelOf(SOURCE_TYPE, entry.sourceType)
              ) : (
                <Link href={source} className="underline">
                  {labelOf(SOURCE_TYPE, entry.sourceType)}
                </Link>
              ),
            ],
            entry.rule !== null && ['Regla', `${entry.rule.code} · ${entry.rule.name}`],
            [
              'Contabilizado',
              `${formatDateTime(entry.postedAt)}${entry.postedBy ? ` por ${entry.postedBy}` : ''}`,
            ],
            entry.reversalOfId !== null && [
              'Extorno de',
              <Link key="r" href={`/contabilidad/asientos/${entry.reversalOfId}`} className="underline">
                Ver asiento original
              </Link>,
            ],
            entry.reversedById !== null && [
              'Extornado por',
              <Link key="b" href={`/contabilidad/asientos/${entry.reversedById}`} className="underline">
                Ver extorno
              </Link>,
            ],
          ]}
        />
      </Section>
      <Section title="Líneas">
        <RecordTable
          rows={entry.lines}
          rowKey={(line) => String(line.lineNumber)}
          columns={[
            {
              header: 'Cuenta',
              cell: (line) => (
                <Link
                  href={`/contabilidad/mayor?accountCode=${line.accountCode}&period=${entry.period}`}
                  className="underline-offset-4 hover:underline"
                >
                  <span className="font-mono text-xs">{line.accountCode}</span> {line.accountName}
                </Link>
              ),
            },
            {
              header: 'Tercero y comprobante',
              cell: (line) => (
                <div className="grid text-xs">
                  {line.thirdParty !== null && (
                    <span>
                      {line.thirdParty.docNumber} · {line.thirdParty.name}
                    </span>
                  )}
                  {line.document !== null && (
                    <span className="text-muted-foreground">
                      {line.document.typeCode} {line.document.series}-{line.document.number}
                    </span>
                  )}
                  {line.costCenter !== null && (
                    <span className="text-muted-foreground">CC {line.costCenter}</span>
                  )}
                  {line.thirdParty === null && line.document === null && line.costCenter === null && '—'}
                </div>
              ),
            },
            {
              header: 'Moneda',
              cell: (line) =>
                line.currency === 'PEN' || line.foreignAmountCents === null
                  ? line.currency
                  : `${formatMoney(line.foreignAmountCents, line.currency)} × ${trimDecimal(line.exchangeRate, 3)}`,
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
