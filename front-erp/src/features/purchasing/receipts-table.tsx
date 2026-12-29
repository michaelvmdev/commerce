import Link from 'next/link';
import { RecordTable } from '@/components/record-table';
import { formatDateTime } from '@/lib/format';
import type { ReceiptRow } from './purchasing';

export function ReceiptsTable({
  rows,
  showOrder = true,
}: {
  readonly rows: readonly ReceiptRow[];
  readonly showOrder?: boolean;
}) {
  return (
    <RecordTable
      rows={rows}
      rowKey={(row) => row.id}
      empty="Sin recepciones."
      columns={[
        {
          header: 'Recepción',
          cell: (row) => (
            <Link
              href={`/compras/recepciones/${row.id}`}
              className="font-medium underline-offset-4 hover:underline"
            >
              {row.number}
            </Link>
          ),
        },
        ...(showOrder
          ? [
              {
                header: 'Orden',
                cell: (row: ReceiptRow) => (
                  <div className="grid">
                    <Link
                      href={`/compras/${row.purchaseOrderId}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {row.purchaseOrderNumber}
                    </Link>
                    <span className="text-xs text-muted-foreground">{row.supplierName}</span>
                  </div>
                ),
              },
            ]
          : []),
        { header: 'Almacén', cell: (row) => row.warehouseCode },
        { header: 'Guía', cell: (row) => row.supplierGuide ?? '—' },
        { header: 'Aceptadas', align: 'right', cell: (row) => row.unitsAccepted },
        { header: 'Rechazadas', align: 'right', cell: (row) => row.unitsRejected || '—' },
        { header: 'Recibida', cell: (row) => formatDateTime(row.receivedAt) },
        {
          header: 'Kardex',
          cell: (row) =>
            row.inventoryDocumentId ? (
              <Link href={`/inventario/documentos/${row.inventoryDocumentId}`} className="text-sm underline">
                Documento
              </Link>
            ) : (
              '—'
            ),
        },
      ]}
    />
  );
}
