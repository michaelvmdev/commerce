import Link from 'next/link';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { DIRECTION, DOCUMENT_TYPE, type Movement, STOCK_STATUS, roundCents } from './inventory';

/** Kardex: cada movimiento con su costo y el saldo y promedio que dejó (campos del registro SUNAT). */
export function MovementsTable({
  rows,
  showSku = true,
}: {
  readonly rows: readonly Movement[];
  readonly showSku?: boolean;
}) {
  return (
    <RecordTable
      rows={rows}
      rowKey={(row) => row.id}
      empty="Sin movimientos."
      columns={[
        { header: 'Fecha', cell: (row) => formatDateTime(row.occurredAt) },
        {
          header: 'Documento',
          cell: (row) => (
            <div className="grid">
              <Link
                href={`/inventario/documentos/${row.documentId}`}
                className="underline-offset-4 hover:underline"
              >
                {row.documentNumber}
              </Link>
              <span className="text-xs text-muted-foreground">
                {labelOf(DOCUMENT_TYPE, row.documentType)}
                {row.sunatOperationType && ` · SUNAT ${row.sunatOperationType}`}
              </span>
            </div>
          ),
        },
        ...(showSku
          ? [{ header: 'SKU', cell: (row: Movement) => <span className="font-mono text-xs">{row.sku}</span> }]
          : []),
        { header: 'Ubicación', cell: (row) => `${row.warehouseCode} · ${row.locationCode}` },
        {
          header: 'Movimiento',
          cell: (row) => (
            <span className="flex flex-wrap gap-1">
              <StatusBadge map={DIRECTION} value={row.direction} />
              {row.fromStatus && <StatusBadge map={STOCK_STATUS} value={row.fromStatus} />}
              {row.fromStatus && row.toStatus && '→'}
              {row.toStatus && <StatusBadge map={STOCK_STATUS} value={row.toStatus} />}
            </span>
          ),
        },
        { header: 'Unidades', align: 'right', cell: (row) => row.quantity },
        {
          header: 'Costo unitario',
          align: 'right',
          cell: (row) => formatMoney(roundCents(row.unitCostCents) ?? 0),
        },
        { header: 'Costo total', align: 'right', cell: (row) => formatMoney(Math.round(row.totalCostCents)) },
        { header: 'Saldo', align: 'right', cell: (row) => row.balanceQuantityAfter ?? '—' },
        {
          header: 'Promedio',
          align: 'right',
          cell: (row) =>
            row.averageCostAfterCents === null
              ? '—'
              : formatMoney(roundCents(row.averageCostAfterCents) ?? 0),
        },
      ]}
    />
  );
}
