import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { LINE_STATUS, MATCH_TYPE, type Statement, accountLabel } from '@/features/treasury/treasury';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Extracto bancario' };

export default async function StatementPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:treasury.read');
  const { id } = await params;
  const statement = await loadOrNotFound(() =>
    apiFetch<Statement>('erp', `/treasury/statements/${encodeURIComponent(id)}`),
  );
  if (statement === null) notFound();
  const canReconcile = hasPermission(user.permissions, 'erp:treasury.reconcile');
  const money = (cents: number) => formatMoney(cents, statement.currency);

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: `/tesoreria/extractos?bankAccountId=${statement.bankAccountId}`, label: 'Extractos' }}
        title={`Extracto ${formatDate(statement.periodFrom)} – ${formatDate(statement.periodTo)}`}
        description={`${accountLabel(statement)} · ${statement.reconciledLines} de ${statement.lines} líneas conciliadas`}
        actions={
          canReconcile && (
            <>
              {statement.pendingLines > 0 && (
                <ActionButton
                  label="Cruzar automáticamente"
                  request={{
                    api: 'erp',
                    path: `/treasury/statements/${statement.id}/auto-match`,
                    noBody: true,
                  }}
                  success="Cruce automático hecho"
                />
              )}
              {statement.reconciledLines === 0 && (
                <ActionButton
                  label="Borrar"
                  variant="destructive"
                  request={{ api: 'erp', method: 'DELETE', path: `/treasury/statements/${statement.id}` }}
                  confirm={{
                    title: '¿Borrar el extracto?',
                    description:
                      'Solo se puede porque no tiene líneas conciliadas; luego se importa de nuevo.',
                  }}
                  redirect={`/tesoreria/extractos?bankAccountId=${statement.bankAccountId}`}
                  success="Extracto borrado"
                />
              )}
            </>
          )
        }
      />
      <Section title="Saldos">
        <DetailList
          columns={4}
          items={[
            ['Saldo inicial', money(statement.openingBalanceCents)],
            ['Saldo final', money(statement.closingBalanceCents)],
            ['Por conciliar', `${statement.pendingLines} · ${money(statement.pendingAmountCents)}`],
            ['Importado', `${formatDateTime(statement.importedAt)} · ${statement.importedBy ?? '—'}`],
          ]}
        />
      </Section>
      <Section title="Movimientos">
        <RecordTable
          rows={statement.items}
          rowKey={(line) => line.id}
          empty="El extracto no tiene movimientos."
          columns={[
            { header: 'Fecha', cell: (line) => formatDate(line.date) },
            {
              header: 'Descripción',
              cell: (line) => (
                <div className="grid">
                  <span>{line.description}</span>
                  {line.reference && (
                    <span className="text-xs text-muted-foreground">Op. {line.reference}</span>
                  )}
                </div>
              ),
            },
            {
              header: 'Monto',
              align: 'right',
              cell: (line) => (
                <span className={line.amountCents < 0 ? 'text-destructive' : undefined}>
                  {money(line.amountCents)}
                </span>
              ),
            },
            {
              header: 'Saldo',
              align: 'right',
              cell: (line) => (line.balanceCents === null ? '—' : money(line.balanceCents)),
            },
            {
              header: 'Conciliación',
              cell: (line) => (
                <div className="grid gap-1">
                  <StatusBadge map={LINE_STATUS} value={line.status} />
                  {line.matches.map((match, index) => (
                    <span key={index} className="text-xs text-muted-foreground">
                      {labelOf(MATCH_TYPE, match.type)}
                      {match.label ? ` ${match.label}` : ''} · {money(match.amountCents)}
                      {match.note ? ` · ${match.note}` : ''}
                    </span>
                  ))}
                  {line.matches[0] && (
                    <span className="text-xs text-muted-foreground">
                      {line.matches[0].reconciledBy ?? 'Automática'} ·{' '}
                      {formatDateTime(line.matches[0].reconciledAt)}
                    </span>
                  )}
                </div>
              ),
            },
            {
              header: '',
              cell: (line) =>
                canReconcile &&
                (line.status === 'unreconciled' ? (
                  <Link
                    href={`/tesoreria/extractos/${statement.id}/lineas/${line.id}`}
                    className="text-sm font-medium underline-offset-4 hover:underline"
                  >
                    Conciliar
                  </Link>
                ) : (
                  line.status === 'reconciled' && (
                    <ActionButton
                      label="Deshacer"
                      size="sm"
                      variant="ghost"
                      request={{
                        api: 'erp',
                        method: 'DELETE',
                        path: `/treasury/statement-lines/${line.id}/reconciliation`,
                      }}
                      confirm={{
                        title: '¿Deshacer la conciliación?',
                        description:
                          'El pago vuelve a «pagado» y la liquidación se desenlaza (su depósito queda).',
                      }}
                      success="Conciliación deshecha"
                    />
                  )
                )),
            },
          ]}
        />
      </Section>
      <Section
        title="Partidas en tránsito"
        description="Registrado hasta el fin del periodo que todavía no aparece en el banco."
      >
        <RecordTable
          rows={statement.outstanding}
          rowKey={(item) => `${item.type}:${item.id}`}
          empty="No hay partidas en tránsito."
          columns={[
            { header: 'Tipo', cell: (item) => labelOf(MATCH_TYPE, item.type) },
            { header: 'Documento', cell: (item) => item.label },
            { header: 'Fecha', cell: (item) => (item.date ? formatDate(item.date) : '—') },
            { header: 'Monto', align: 'right', cell: (item) => money(item.amountCents) },
          ]}
        />
        {statement.outstanding.length > 0 && (
          <p className="text-right text-sm font-medium">
            Total en tránsito: {money(statement.outstandingCents)}
          </p>
        )}
      </Section>
    </div>
  );
}
