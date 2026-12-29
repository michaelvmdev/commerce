import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { STOCK_STATUS } from '@/features/inventory/inventory';
import type { Receipt } from '@/features/purchasing/purchasing';
import { formatDateTime, trimDecimal } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Recepción de compra' };

export default async function ReceiptPage({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  await requirePermission('erp:purchasing.read');
  const { id } = await params;
  const receipt = await loadOrNotFound(() =>
    apiFetch<Receipt>('erp', `/purchasing/receipts/${encodeURIComponent(id)}`),
  );
  if (receipt === null) notFound();

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/compras/recepciones', label: 'Recepciones de compra' }}
        title={`Recepción ${receipt.number}`}
        description={`${receipt.supplierName} · ${receipt.warehouseCode} · ${formatDateTime(receipt.receivedAt)}`}
      />
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            [
              'Orden de compra',
              <Link key="o" href={`/compras/${receipt.purchaseOrderId}`} className="underline">
                {receipt.purchaseOrderNumber}
              </Link>,
            ],
            ['Guía del proveedor', receipt.supplierGuide ?? '—'],
            ['Recibió', receipt.receivedBy.name ?? '—'],
            [
              'Documento de inventario',
              receipt.inventoryDocumentId ? (
                <Link
                  key="d"
                  href={`/inventario/documentos/${receipt.inventoryDocumentId}`}
                  className="underline"
                >
                  {receipt.inventoryDocumentNumber ?? 'Ver'}
                </Link>
              ) : (
                '—'
              ),
            ],
            ['Aceptadas', receipt.unitsAccepted],
            ['Rechazadas', receipt.unitsRejected],
            receipt.notes !== null && ['Notas', receipt.notes],
          ]}
        />
      </Section>
      <Section title="Líneas">
        <RecordTable
          rows={receipt.lines}
          rowKey={(line) => line.id}
          columns={[
            { header: '#', cell: (line) => line.lineNumber ?? '—' },
            {
              header: 'Producto',
              cell: (line) => (
                <div className="grid">
                  <span>{line.productName}</span>
                  <span className="font-mono text-xs text-muted-foreground">{line.sku}</span>
                </div>
              ),
            },
            { header: 'Recibidas', align: 'right', cell: (line) => line.quantityReceived },
            { header: 'Aceptadas', align: 'right', cell: (line) => line.quantityAccepted },
            {
              header: 'Rechazadas',
              cell: (line) =>
                line.quantityRejected ? `${line.quantityRejected} · ${line.rejectionReason ?? ''}` : '—',
            },
            {
              header: 'Entró como',
              cell: (line) =>
                line.toStatus ? <StatusBadge map={STOCK_STATUS} value={line.toStatus} /> : '—',
            },
            {
              header: 'Costo por unidad de compra',
              align: 'right',
              cell: (line) => `S/ ${trimDecimal(line.unitCost)}`,
            },
          ]}
        />
      </Section>
    </div>
  );
}
