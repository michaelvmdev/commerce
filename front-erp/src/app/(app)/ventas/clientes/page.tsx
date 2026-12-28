import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { CREDIT_STATUS, CUSTOMER_STATUS, type CustomerRow, customerFields } from '@/features/sales/b2b';
import { formatMoney } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Clientes de venta directa' };

export default async function B2bCustomersPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:sales.read');
  const query = listQuery('/ventas/clientes', await searchParams, ['q', 'status']);
  const { values } = query;
  const result = await apiFetch<Page<CustomerRow>>(
    'erp',
    withQuery('/sales/customers', {
      q: values.q,
      status: oneOf(values.status, Object.keys(CUSTOMER_STATUS)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Clientes de venta directa"
        description="Empresas con RUC: lista de precios, contactos y línea de crédito."
        actions={
          hasPermission(user.permissions, 'erp:sales.write') && (
            <ActionButton
              label="Nuevo cliente"
              request={{ api: 'erp', path: '/sales/customers' }}
              fields={customerFields()}
              success="Cliente creado"
              redirect="/ventas/clientes/{id}"
            />
          )
        }
      />
      <QueryForm
        path="/ventas/clientes"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'RUC o razón social' }]}
        values={values}
        keep={{ status: values.status }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(CUSTOMER_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="Sin clientes de venta directa."
        columns={[
          {
            header: 'Cliente',
            cell: (row) => (
              <div className="grid">
                <Link
                  href={`/ventas/clientes/${row.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {row.legalName}
                </Link>
                {row.tradeName && <span className="text-xs text-muted-foreground">{row.tradeName}</span>}
              </div>
            ),
          },
          { header: 'RUC', cell: (row) => <span className="font-mono text-xs">{row.documentNumber}</span> },
          {
            header: 'Crédito',
            cell: (row) =>
              row.creditStatus ? (
                <div className="grid gap-0.5">
                  <StatusBadge map={CREDIT_STATUS} value={row.creditStatus} />
                  {row.creditStatus === 'active' && (
                    <span className="text-xs">
                      {formatMoney(row.creditLimitCents)} a {row.paymentTermsDays} días
                    </span>
                  )}
                </div>
              ) : (
                'Contado'
              ),
          },
          {
            header: 'Estado',
            cell: (row) => (
              <div className="flex flex-wrap gap-1">
                <StatusBadge map={CUSTOMER_STATUS} value={row.status} />
                {row.creditRequestPending && <StatusBadge map={CREDIT_STATUS} value="pending" />}
              </div>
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
