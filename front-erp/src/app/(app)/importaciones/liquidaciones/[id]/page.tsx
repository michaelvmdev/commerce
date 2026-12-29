import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import type { Liquidation } from '@/features/customs/customs';
import { formatDateTime, formatMoney } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Liquidación de importación' };

/** Céntimos con decimales por unidad → soles con 4 decimales. */
const unitAdded = (cents: number) => `S/ ${(cents / 100).toFixed(4)}`;

export default async function LiquidationPage({ params }: { readonly params: Promise<{ id: string }> }) {
  await requirePermission('erp:customs.read');
  const { id } = await params;
  const liquidation = await loadOrNotFound(() => apiFetch<Liquidation>('erp', `/customs/liquidations/${id}`));
  if (liquidation === null) notFound();

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Liquidación ${liquidation.number}`}
        description={`Expediente ${liquidation.importFile.number} · ${formatDateTime(liquidation.createdAt)}`}
        back={{ href: `/importaciones/${liquidation.importFile.id}`, label: liquidation.importFile.number }}
      />
      <Section title="Resultado">
        <DetailList
          columns={3}
          items={[
            ['Gastos repartidos', formatMoney(liquidation.totalCents)],
            ['A inventario', formatMoney(liquidation.inventoryCents)],
            ['A costo de ventas', formatMoney(liquidation.costOfSalesCents)],
            [
              'Documento de inventario',
              <Link
                key="doc"
                href={`/inventario/documentos/${liquidation.inventoryDocument.id}`}
                className="font-mono text-xs underline-offset-4 hover:underline"
              >
                {liquidation.inventoryDocument.number}
              </Link>,
            ],
            ['Liquidó', liquidation.createdBy ?? '—'],
          ]}
        />
      </Section>
      <Section
        title="Reparto por SKU"
        description="Lo recibido de las OC del expediente, con lo que agrega cada gasto."
      >
        <RecordTable
          rows={liquidation.lines}
          rowKey={(line) => line.variantId}
          empty="Sin líneas."
          columns={[
            {
              header: 'Producto',
              cell: (line) => (
                <div className="grid">
                  <span className="font-mono text-xs">{line.sku}</span>
                  <span>{line.name}</span>
                </div>
              ),
            },
            { header: 'Unidades', align: 'right', cell: (line) => line.quantity },
            { header: 'Valor', align: 'right', cell: (line) => formatMoney(line.valueCents) },
            {
              header: 'Peso',
              align: 'right',
              cell: (line) =>
                line.weightGrams === null ? '—' : `${(line.weightGrams / 1000).toFixed(3)} kg`,
            },
            { header: 'Asignado', align: 'right', cell: (line) => formatMoney(line.allocatedCents) },
            { header: 'Por unidad', align: 'right', cell: (line) => unitAdded(line.unitAddedCents) },
            { header: 'A inventario', align: 'right', cell: (line) => formatMoney(line.inventoryCents) },
            {
              header: 'A costo de ventas',
              align: 'right',
              cell: (line) => formatMoney(line.costOfSalesCents),
            },
          ]}
        />
      </Section>
    </div>
  );
}
