import type { Metadata } from 'next';
import { QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import type { ReceiptRow } from '@/features/purchasing/purchasing';
import { ReceiptsTable } from '@/features/purchasing/receipts-table';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Recepciones de compra' };

export default async function ReceiptsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:purchasing.read');
  const query = listQuery('/compras/recepciones', await searchParams, ['q', 'from', 'to']);
  const { values } = query;
  const result = await apiFetch<Page<ReceiptRow>>(
    'erp',
    withQuery('/purchasing/receipts', {
      q: values.q,
      from: values.from ? `${values.from}T00:00:00-05:00` : undefined,
      to: values.to ? `${values.to}T23:59:59.999-05:00` : undefined,
      page: query.page,
      pageSize: 25,
    }),
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Recepciones de compra"
        description="Mercadería recibida contra las órdenes: lo aceptado entra al stock al costo de la orden."
      />
      <QueryForm
        path="/compras/recepciones"
        fields={[
          { name: 'q', label: 'Buscar', placeholder: 'REC-, OC-, guía o proveedor' },
          { name: 'from', label: 'Desde', type: 'date' },
          { name: 'to', label: 'Hasta', type: 'date' },
        ]}
        values={values}
      />
      <ReceiptsTable rows={result.items} />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(page) => query.href({ page })}
      />
    </div>
  );
}
