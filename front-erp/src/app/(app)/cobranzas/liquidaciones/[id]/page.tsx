import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { Badge } from '@commerce/ui/components/badge';
import {
  SETTLEMENT_DEPOSIT_FIELDS,
  SETTLEMENT_ITEM_KIND,
  SETTLEMENT_STATUS,
  type Settlement,
} from '@/features/receivables/receivables';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Liquidación' };

export default async function SettlementPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const user = await requirePermission('erp:receivables.read');
  const { id } = await params;
  const settlement = await loadOrNotFound(() =>
    apiFetch<Settlement>('erp', `/receivables/settlements/${encodeURIComponent(id)}`),
  );
  if (settlement === null) notFound();
  const canReconcile = hasPermission(user.permissions, 'erp:treasury.reconcile');
  const money = (cents: number) => formatMoney(cents, settlement.currency);
  const path = `/receivables/settlements/${settlement.id}`;
  const version = { version: settlement.version };

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/cobranzas/liquidaciones', label: 'Liquidaciones' }}
        title={`Liquidación ${settlement.externalId}`}
        badge={<StatusBadge map={SETTLEMENT_STATUS} value={settlement.status} />}
        description={`${settlement.provider} · ${formatDate(settlement.settlementDate)} · neto ${money(settlement.netCents)}`}
        actions={
          canReconcile && (
            <>
              {settlement.status === 'exception' && (
                <ActionButton
                  label="Volver a cruzar"
                  request={{ api: 'erp', path: `${path}/rematch`, body: version }}
                  success="Liquidación cruzada de nuevo"
                />
              )}
              {settlement.status === 'matched' && (
                <ActionButton
                  label="Registrar depósito"
                  title={`Depósito de ${settlement.externalId}`}
                  description={`${money(settlement.netCents)} en la cuenta del banco; la conciliación bancaria lo cierra.`}
                  request={{ api: 'erp', path: `${path}/deposit`, body: version }}
                  fields={SETTLEMENT_DEPOSIT_FIELDS}
                  success="Depósito registrado"
                />
              )}
            </>
          )
        }
      />
      <Section title="Totales">
        <DetailList
          columns={4}
          items={[
            ['Bruto', money(settlement.grossCents)],
            ['Comisiones', money(settlement.feesCents)],
            ['IGV de comisiones', money(settlement.feesTaxCents)],
            ['Reembolsos', money(settlement.refundsCents)],
            ['Contracargos', money(settlement.chargebacksCents)],
            ['Neto', money(settlement.netCents)],
            settlement.depositedAt !== null && [
              'Depositada',
              `${formatDateTime(settlement.depositedAt)}${settlement.depositReference ? ` · ${settlement.depositReference}` : ''}`,
            ],
            ['Registró', `${settlement.createdBy?.name ?? '—'} · ${formatDateTime(settlement.createdAt)}`],
          ]}
        />
      </Section>
      <Section title="Filas">
        <RecordTable
          rows={settlement.items}
          rowKey={(item) => item.id}
          columns={[
            { header: 'Tipo', cell: (item) => labelOf(SETTLEMENT_ITEM_KIND, item.kind) },
            {
              header: 'Cargo',
              cell: (item) =>
                item.receivableId ? (
                  <Link
                    href={`/cobranzas/culqi/${item.receivableId}`}
                    className="font-mono text-xs underline"
                  >
                    {item.chargeId}
                  </Link>
                ) : (
                  <span className="font-mono text-xs">{item.chargeId}</span>
                ),
            },
            { header: 'Monto', align: 'right', cell: (item) => money(item.amountCents) },
            { header: 'Comisión', align: 'right', cell: (item) => money(item.feeCents) },
            { header: 'IGV', align: 'right', cell: (item) => money(item.feeTaxCents) },
            {
              header: 'Cruce',
              cell: (item) =>
                item.matched ? (
                  <Badge variant="secondary">Cruzada</Badge>
                ) : (
                  <span className="text-xs text-destructive">{item.exception ?? 'Sin cruzar'}</span>
                ),
            },
          ]}
        />
      </Section>
    </div>
  );
}
