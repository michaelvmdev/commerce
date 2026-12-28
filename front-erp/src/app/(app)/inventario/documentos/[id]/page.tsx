import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  DIRECTION,
  DOCUMENT_STATUS,
  DOCUMENT_TYPE,
  type DocumentDetail,
  STOCK_STATUS,
  roundCents,
} from '@/features/inventory/inventory';
import { MovementsTable } from '@/features/inventory/movements-table';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Documento de inventario' };

export default async function DocumentPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  await requirePermission('erp:inventory.read');
  const { id } = await params;
  const document = await loadOrNotFound(() =>
    apiFetch<DocumentDetail>('erp', `/inventory/documents/${encodeURIComponent(id)}`),
  );
  if (document === null) notFound();

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/inventario/documentos', label: 'Documentos de inventario' }}
        title={`${labelOf(DOCUMENT_TYPE, document.type)} ${document.number}`}
        badge={<StatusBadge map={DOCUMENT_STATUS} value={document.status} />}
        description={`${document.warehouseCode} · ${formatDateTime(document.occurredAt)}`}
        actions={
          document.approvalRequestId && (
            <Link
              href={`/aprobaciones/${document.approvalRequestId}`}
              className="self-center text-sm underline"
            >
              Ver la aprobación
            </Link>
          )
        }
      />
      {document.status === 'pending_approval' && (
        <p className="text-sm text-muted-foreground">
          Espera la aprobación: el stock no cambia hasta que se apruebe. Quien lo pidió puede retirarla desde
          Aprobaciones.
        </p>
      )}
      <Section title="Datos">
        <DetailList
          columns={3}
          items={[
            ['Motivo', document.notes ?? '—'],
            ['Referencia', document.reference ?? '—'],
            ['Registró', document.createdBy ?? 'Sistema'],
            ['Contabilizado', document.postedAt ? formatDateTime(document.postedAt) : '—'],
            document.postedBy ? ['Contabilizó', document.postedBy] : null,
            document.cancelledAt !== null && ['Anulado', formatDateTime(document.cancelledAt)],
            document.cancelReason ? ['Motivo de la anulación', document.cancelReason] : null,
          ]}
        />
      </Section>
      <Section title="Líneas">
        <RecordTable
          rows={document.lines}
          rowKey={(line) => line.id}
          columns={[
            { header: 'SKU', cell: (line) => <span className="font-mono text-xs">{line.sku}</span> },
            { header: 'Producto', cell: (line) => line.name },
            { header: 'Ubicación', cell: (line) => line.locationCode ?? 'Por defecto' },
            {
              header: 'Movimiento',
              cell: (line) => (
                <span className="flex flex-wrap gap-1">
                  <StatusBadge map={DIRECTION} value={line.direction} />
                  {line.fromStatus && <StatusBadge map={STOCK_STATUS} value={line.fromStatus} />}
                  {line.fromStatus && line.toStatus && '→'}
                  {line.toStatus && <StatusBadge map={STOCK_STATUS} value={line.toStatus} />}
                </span>
              ),
            },
            { header: 'Unidades', align: 'right', cell: (line) => line.quantity },
            {
              header: 'Costo unitario',
              align: 'right',
              cell: (line) =>
                line.unitCostCents === null ? '—' : formatMoney(roundCents(line.unitCostCents) ?? 0),
            },
            ...(document.type === 'cost_revaluation'
              ? [
                  {
                    header: 'Valor agregado',
                    align: 'right' as const,
                    cell: (line: DocumentDetail['lines'][number]) =>
                      line.valueCents === null ? '—' : formatMoney(Math.round(line.valueCents)),
                  },
                ]
              : []),
          ]}
        />
      </Section>
      {document.movements.length > 0 && (
        <Section title="Movimientos en el kardex">
          <MovementsTable rows={document.movements} />
        </Section>
      )}
    </div>
  );
}
