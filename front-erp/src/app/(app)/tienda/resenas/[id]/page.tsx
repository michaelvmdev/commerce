import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  ASPECT,
  FIT,
  FLAG,
  REJECTION_CODE,
  REJECT_FIELDS,
  REPORT_REASON,
  REPORT_STATUS,
  REVIEW_STATUS,
  type Review,
  responseFields,
  stars,
} from '@/features/store/aftersales/aftersales';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Reseña' };

export default async function ReviewPage({ params }: { readonly params: Promise<{ id: string }> }) {
  await requirePermission('ecommerce:reviews.moderate');
  const { id } = await params;
  const review = await loadOrNotFound(() => apiFetch<Review>('store', `/backoffice/reviews/${id}`));
  if (review === null) notFound();
  const path = `/backoffice/reviews/${review.id}`;
  const versioned = { version: review.version };

  return (
    <div className="grid gap-4">
      <PageHeader
        title={review.title ?? 'Reseña sin título'}
        description={`${review.productTitle}${review.variantTitle ? ` · ${review.variantTitle}` : ''}`}
        back={{ href: '/tienda/resenas', label: 'Reseñas' }}
        badge={<StatusBadge map={REVIEW_STATUS} value={review.status} />}
        actions={
          <div className="flex flex-wrap gap-2">
            {review.status !== 'approved' && (
              <ActionButton
                label="Publicar"
                confirm={
                  review.reports.some((report) => report.status === 'open')
                    ? { title: 'Publicar la reseña', description: 'Los reportes abiertos se descartan.' }
                    : undefined
                }
                request={{ api: 'store', path: `${path}/approve`, body: versioned }}
                success="Reseña publicada"
              />
            )}
            {review.status !== 'rejected' && (
              <ActionButton
                label="Rechazar"
                variant="destructive"
                title="Rechazar la reseña"
                description="El autor ve el motivo y puede editarla. Nunca se rechaza por ser negativa."
                request={{ api: 'store', path: `${path}/reject`, body: versioned }}
                fields={REJECT_FIELDS}
                success="Reseña rechazada"
              />
            )}
            <ActionButton
              label={review.response ? 'Cambiar respuesta' : 'Responder'}
              variant="outline"
              title="Respuesta de la tienda"
              request={{ api: 'store', method: 'PUT', path: `${path}/response`, body: versioned }}
              fields={responseFields(review.response?.body ?? null)}
              success="Respuesta guardada"
            />
            {review.response && (
              <ActionButton
                label="Quitar respuesta"
                variant="outline"
                confirm={{ title: 'Quitar la respuesta', description: 'Deja de verse en la tienda.' }}
                request={{
                  api: 'store',
                  method: 'DELETE',
                  path: `${path}/response?version=${review.version}`,
                  noBody: true,
                }}
                success="Respuesta quitada"
              />
            )}
          </div>
        }
      />
      <Section title="Reseña">
        <p className="text-lg text-amber-500">{stars(review.rating)}</p>
        {review.body ? (
          <p className="mt-2 text-sm whitespace-pre-wrap">{review.body}</p>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Solo estrellas, sin texto.</p>
        )}
        <div className="mt-3">
          <DetailList
            columns={3}
            items={[
              ['Autor', `${review.displayName} · ${review.customerEmail}`],
              [
                'Pedido',
                review.orderId ? (
                  <Link
                    key="o"
                    href={`/tienda/pedidos/${review.orderId}`}
                    className="underline-offset-4 hover:underline"
                  >
                    N.º {review.orderNumber}
                  </Link>
                ) : (
                  '—'
                ),
              ],
              ['Escrita', formatDateTime(review.createdAt)],
              review.editedAt !== null && ['Editada', formatDateTime(review.editedAt)],
              ['Publicada', formatDateTime(review.publishedAt)],
              ['Útil', `${review.helpfulYes} sí · ${review.helpfulNo} no`],
              review.fit !== null && ['Talla', labelOf(FIT, review.fit)],
              review.wouldRecommend !== null && ['La recomienda', review.wouldRecommend ? 'Sí' : 'No'],
              review.aspects.length > 0 && [
                'Aspectos',
                review.aspects
                  .map((aspect) => `${labelOf(ASPECT, aspect.aspect)} ${aspect.rating}/5`)
                  .join(' · '),
              ],
              review.flags.length > 0 && [
                'Marcas automáticas',
                <span key="f" className="flex flex-wrap gap-1">
                  {review.flags.map((flag) => (
                    <StatusBadge key={flag} map={FLAG} value={flag} />
                  ))}
                </span>,
              ],
              review.rejectionCode !== null && [
                'Motivo del rechazo',
                `${labelOf(REJECTION_CODE, review.rejectionCode)}${review.rejectionReason ? `: ${review.rejectionReason}` : ''}`,
              ],
            ]}
          />
        </div>
      </Section>
      {review.response && (
        <Section title="Respuesta de la tienda" description={formatDateTime(review.response.at)}>
          <p className="text-sm whitespace-pre-wrap">{review.response.body}</p>
        </Section>
      )}
      <Section title="Reportes de clientes">
        <RecordTable
          rows={review.reports}
          rowKey={(report) => report.id}
          empty="Nadie la reportó."
          columns={[
            { header: 'Motivo', cell: (report) => labelOf(REPORT_REASON, report.reason) },
            { header: 'Detalle', cell: (report) => report.details ?? '—' },
            { header: 'Fecha', cell: (report) => formatDateTime(report.createdAt) },
            { header: 'Estado', cell: (report) => <StatusBadge map={REPORT_STATUS} value={report.status} /> },
          ]}
        />
      </Section>
    </div>
  );
}
