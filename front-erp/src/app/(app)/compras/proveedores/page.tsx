import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  PARTY_DOCUMENT,
  SUPPLIER_KIND,
  SUPPLIER_STATUS,
  type SupplierRow,
  supplierFields,
} from '@/features/purchasing/purchasing';
import { labelOf, optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Proveedores' };

export default async function SuppliersPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:purchasing.read');
  const query = listQuery('/compras/proveedores', await searchParams, ['q', 'status', 'kind']);
  const { values } = query;
  const result = await apiFetch<Page<SupplierRow>>(
    'erp',
    withQuery('/purchasing/suppliers', {
      q: values.q,
      status: oneOf(values.status, Object.keys(SUPPLIER_STATUS)),
      kind: oneOf(values.kind, Object.keys(SUPPLIER_KIND)),
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Proveedores"
        description="Proveedores con su documento validado, contactos y cuentas bancarias que verifica otra persona."
        actions={
          hasPermission(user.permissions, 'erp:suppliers.write') && (
            <ActionButton
              label="Nuevo proveedor"
              title="Nuevo proveedor"
              description="Nace como prospecto: actívalo para comprarle."
              request={{ api: 'erp', path: '/purchasing/suppliers' }}
              fields={supplierFields()}
              redirect="/compras/proveedores/{id}"
              success="Proveedor registrado"
            />
          )
        }
      />
      <QueryForm
        path="/compras/proveedores"
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Razón social o documento' }]}
        values={values}
        keep={{ status: values.status, kind: values.kind }}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(SUPPLIER_STATUS)}
        current={values.status}
        href={(status) => query.href({ status })}
      />
      <FilterChips
        label="Tipo"
        options={optionsOf(SUPPLIER_KIND)}
        current={values.kind}
        href={(kind) => query.href({ kind })}
      />
      <RecordTable
        rows={result.items}
        rowKey={(row) => row.id}
        empty="No hay proveedores con estos filtros."
        columns={[
          {
            header: 'Proveedor',
            cell: (row) => (
              <div className="grid">
                <Link
                  href={`/compras/proveedores/${row.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {row.legalName}
                </Link>
                {row.tradeName && <span className="text-xs text-muted-foreground">{row.tradeName}</span>}
              </div>
            ),
          },
          {
            header: 'Documento',
            cell: (row) => `${labelOf(PARTY_DOCUMENT, row.documentType)} ${row.documentNumber}`,
          },
          { header: 'Tipo', cell: (row) => labelOf(SUPPLIER_KIND, row.kind) },
          {
            header: 'Condiciones',
            cell: (row) =>
              `${row.currency} · ${row.paymentTermsDays ? `${row.paymentTermsDays} días` : 'contado'}`,
          },
          { header: 'OC abiertas', align: 'right', cell: (row) => row.openOrders },
          {
            header: 'Cuentas por verificar',
            align: 'right',
            cell: (row) => row.pendingBankAccounts || '—',
          },
          { header: 'Estado', cell: (row) => <StatusBadge map={SUPPLIER_STATUS} value={row.status} /> },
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
