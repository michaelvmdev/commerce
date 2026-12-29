import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { type AgingBucket, PAYABLE_STATUS, type PayableRow } from '@/features/payables/payables';
import { formatDate, formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cuentas por pagar' };

const SHOW = [{ value: 'true', label: 'Solo vencidas' }];

export default async function PayablesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:payables.read');
  const query = listQuery('/cuentas-por-pagar/saldos', await searchParams, [
    'status',
    'currency',
    'overdue',
    'dueTo',
  ]);
  const { values } = query;
  const [aging, result] = await Promise.all([
    apiFetch<AgingBucket[]>('erp', '/payables/aging'),
    apiFetch<Page<PayableRow>>(
      'erp',
      withQuery('/payables', {
        status: oneOf(values.status, Object.keys(PAYABLE_STATUS)),
        currency: oneOf(values.currency, ['PEN', 'USD']),
        overdue: oneOf(values.overdue, ['true']),
        dueTo: values.dueTo,
        page: query.page,
        pageSize: 50,
      }),
    ),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cuentas por pagar"
        description="Lo que se debe a cada proveedor con su próximo vencimiento; se paga con los lotes de tesorería."
      />
      <Section title="Antigüedad de saldos">
        <RecordTable
          rows={aging}
          rowKey={(row) => row.currency}
          empty="No hay saldos por pagar."
          columns={[
            { header: 'Moneda', cell: (row) => row.currency },
            {
              header: 'Por vencer',
              align: 'right',
              cell: (row) => formatMoney(row.notDueCents, row.currency),
            },
            {
              header: '1–30 días',
              align: 'right',
              cell: (row) => formatMoney(row.days1To30Cents, row.currency),
            },
            {
              header: '31–60',
              align: 'right',
              cell: (row) => formatMoney(row.days31To60Cents, row.currency),
            },
            {
              header: '61–90',
              align: 'right',
              cell: (row) => formatMoney(row.days61To90Cents, row.currency),
            },
            {
              header: 'Más de 90',
              align: 'right',
              cell: (row) => formatMoney(row.over90Cents, row.currency),
            },
            { header: 'Retenido', align: 'right', cell: (row) => formatMoney(row.onHoldCents, row.currency) },
          ]}
        />
      </Section>
      <QueryForm
        path="/cuentas-por-pagar/saldos"
        fields={[
          {
            name: 'currency',
            label: 'Moneda',
            type: 'select',
            options: [
              { value: 'PEN', label: 'PEN' },
              { value: 'USD', label: 'USD' },
            ],
          },
          { name: 'dueTo', label: 'Vence hasta', type: 'date' },
        ]}
        values={values}
        keep={{ status: values.status, overdue: values.overdue }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(PAYABLE_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <FilterChips
        label="Mostrar"
        options={SHOW}
        current={values.overdue}
        href={(overdue) => query.href({ overdue })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay cuentas con estos filtros."
        columns={[
          { header: 'Proveedor', cell: (row) => row.supplier.legalName },
          {
            header: 'Factura',
            cell: (row) =>
              row.invoice ? (
                <Link
                  href={`/cuentas-por-pagar/${row.invoice.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {row.invoice.number}
                </Link>
              ) : (
                '—'
              ),
          },
          {
            header: 'Estado',
            cell: (row) => (
              <div className="grid gap-1">
                <StatusBadge map={PAYABLE_STATUS} value={row.status} />
                {row.holdReason && <span className="text-xs text-muted-foreground">{row.holdReason}</span>}
              </div>
            ),
          },
          {
            header: 'Próximo vencimiento',
            cell: (row) => (row.nextDueDate ? formatDate(row.nextDueDate) : '—'),
          },
          {
            header: 'Neto a pagar',
            align: 'right',
            cell: (row) => formatMoney(row.netToPayCents, row.currency),
          },
          { header: 'Pagado', align: 'right', cell: (row) => formatMoney(row.paidCents, row.currency) },
          { header: 'Saldo', align: 'right', cell: (row) => formatMoney(row.balanceCents, row.currency) },
        ]}
      />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}
