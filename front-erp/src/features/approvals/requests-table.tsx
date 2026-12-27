'use client';

import Link from 'next/link';
import { Badge } from '@commerce/ui/components/badge';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import type { RequestSummaryResponseDto } from '@/generated/erp/model';
import { formatDateTime, formatMoney, formatPercent } from '@/lib/format';
import { STATUS_LABELS, STATUS_VARIANTS, SYSTEM_LABELS, documentTypeLabel } from './labels';

const columns: DataTableColumn<RequestSummaryResponseDto>[] = [
  {
    id: 'title',
    header: 'Solicitud',
    cell: ({ row }) => (
      <div className="grid gap-0.5">
        <Link href={`/aprobaciones/${row.original.id}`} className="font-medium hover:underline">
          {row.original.title}
        </Link>
        <span className="text-xs text-muted-foreground">
          {documentTypeLabel(row.original.documentType)} · {SYSTEM_LABELS[row.original.system]}
        </span>
      </div>
    ),
  },
  {
    id: 'amount',
    header: 'Monto',
    cell: ({ row }) => (
      <div className="grid gap-0.5 tabular-nums">
        <span>{formatMoney(row.original.amountCents, row.original.currency ?? 'PEN')}</span>
        {row.original.discountPercent !== null && (
          <span className="text-xs text-muted-foreground">
            Descuento {formatPercent(row.original.discountPercent)}
          </span>
        )}
      </div>
    ),
  },
  {
    id: 'requestedBy',
    header: 'Pedida por',
    cell: ({ row }) => (
      <div className="grid gap-0.5">
        <span>{row.original.requestedBy.name}</span>
        <span className="text-xs text-muted-foreground">{formatDateTime(row.original.requestedAt)}</span>
      </div>
    ),
  },
  {
    id: 'level',
    header: 'Nivel',
    cell: ({ row }) => `${row.original.currentLevel} de ${row.original.levelCount}`,
  },
  {
    id: 'status',
    header: 'Estado',
    cell: ({ row }) => (
      <Badge variant={STATUS_VARIANTS[row.original.status]}>{STATUS_LABELS[row.original.status]}</Badge>
    ),
  },
];

export function RequestsTable({
  items,
  empty,
}: {
  readonly items: readonly RequestSummaryResponseDto[];
  readonly empty: string;
}) {
  return <DataTable columns={columns} data={items} empty={empty} getRowId={(row) => row.id} />;
}
