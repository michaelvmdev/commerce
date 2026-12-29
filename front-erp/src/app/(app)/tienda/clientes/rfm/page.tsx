import type { Metadata } from 'next';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { type RfmOverview, customersTabs } from '@/features/store/customers/customers';
import { formatDateTime, formatMoney } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'RFM de clientes' };

export default async function RfmPage() {
  const user = await requirePermission('ecommerce:customers.read');
  const overview = await apiFetch<RfmOverview>('store', '/backoffice/segments/rfm');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Clientes"
        description={
          overview.computedAt === null
            ? 'RFM por quintiles de recencia, frecuencia y monto: todavía no hay una corrida nocturna.'
            : `RFM por quintiles de recencia, frecuencia y monto: ${overview.ranked} clientes clasificados el ${formatDateTime(overview.computedAt)}.`
        }
      />
      <LinkTabs label="Clientes" tabs={customersTabs('rfm', user.permissions)} />
      <RecordTable
        rows={overview.segments}
        rowKey={(segment) => segment.segment}
        empty="Sin segmentos."
        columns={[
          { header: 'Segmento', cell: (segment) => <span className="font-medium">{segment.name}</span> },
          { header: 'Acción sugerida', cell: (segment) => segment.action },
          { header: 'Clientes', align: 'right', cell: (segment) => segment.customers },
          { header: 'Gasto total', align: 'right', cell: (segment) => formatMoney(segment.totalSpentCents) },
        ]}
      />
    </div>
  );
}
