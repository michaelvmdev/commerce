import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { Badge } from '@commerce/ui/components/badge';
import { companyAccounts, operatingAccountOptions } from '@/features/treasury/options';
import { type InstallmentToPay, batchFields, installmentOption } from '@/features/treasury/treasury';
import { formatDate, formatMoney, limaToday } from '@/lib/format';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Cuotas por pagar' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function InstallmentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:treasury.read');
  const query = listQuery('/tesoreria/cuotas', await searchParams, ['currency', 'dueTo']);
  const { values } = query;
  const canPrepare = hasPermission(user.permissions, 'erp:treasury.prepare_payments');
  const [result, accounts] = await Promise.all([
    apiFetch<Page<InstallmentToPay>>(
      'erp',
      withQuery('/treasury/installments', {
        currency: oneOf(values.currency, ['PEN', 'USD']),
        dueTo: values.dueTo !== undefined && DATE.test(values.dueTo) ? values.dueTo : undefined,
        page: query.page,
        pageSize: 50,
      }),
    ),
    canPrepare ? companyAccounts() : [],
  ]);
  const ready = result.items.filter((item) => item.payableToAccount && item.availableCents > 0);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Cuotas por pagar"
        description="Cuotas de facturas de proveedor con saldo libre (sin lo reservado en otros lotes), las que vencen antes primero."
        actions={
          canPrepare &&
          ready.length > 0 && (
            <ActionButton
              label="Preparar lote con estas cuotas"
              title="Nuevo lote de pagos"
              description="Quita las cuotas que no van; sin monto se paga todo lo libre."
              request={{ api: 'erp', path: '/treasury/batches' }}
              fields={batchFields(
                operatingAccountOptions(accounts),
                ready.map(installmentOption),
                limaToday(),
                ready.map((item) => item.installmentId),
              )}
              redirect="/tesoreria/lotes/{id}"
              success="Lote preparado"
            />
          )
        }
      />
      <QueryForm
        path="/tesoreria/cuotas"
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
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.installmentId}
        empty="No hay cuotas por pagar con estos filtros."
        columns={[
          {
            header: 'Proveedor',
            cell: (row) => (
              <div className="grid">
                <span>{row.supplier.legalName}</span>
                {!row.payableToAccount && (
                  <span className="text-xs text-destructive">Sin cuenta verificada en {row.currency}</span>
                )}
              </div>
            ),
          },
          {
            header: 'Factura',
            cell: (row) => (
              <Link
                href={`/cuentas-por-pagar/${row.invoice.id}`}
                className="underline-offset-4 hover:underline"
              >
                {row.invoice.number} · cuota {row.number}
              </Link>
            ),
          },
          {
            header: 'Vence',
            cell: (row) => (
              <span className="flex items-center gap-2">
                {formatDate(row.dueDate)}
                {row.overdue && <Badge variant="destructive">Vencida</Badge>}
              </span>
            ),
          },
          { header: 'Cuota', align: 'right', cell: (row) => formatMoney(row.amountCents, row.currency) },
          { header: 'Pagado', align: 'right', cell: (row) => formatMoney(row.paidCents, row.currency) },
          {
            header: 'En otros lotes',
            align: 'right',
            cell: (row) => (row.reservedCents > 0 ? formatMoney(row.reservedCents, row.currency) : '—'),
          },
          {
            header: 'Libre',
            align: 'right',
            cell: (row) => (
              <span className="font-medium">{formatMoney(row.availableCents, row.currency)}</span>
            ),
          },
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
