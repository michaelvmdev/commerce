import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import {
  FOLLOW_UP_STATUS,
  NPS_CATEGORY,
  type SurveyResponse,
  THEME,
  scaleOf,
  themesFields,
} from '@/features/store/aftersales/aftersales';
import { FollowUpActions } from '@/features/store/aftersales/follow-up-actions';
import { formatDateTime } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Respuesta de encuesta' };

export default async function SurveyResponsePage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('ecommerce:feedback.manage');
  const { id } = await params;
  const response = await loadOrNotFound(() =>
    apiFetch<SurveyResponse>('store', `/backoffice/feedback/responses/${id}`),
  );
  if (response === null) notFound();
  const followUp = response.followUp;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`${response.score} en ${response.surveyName}`}
        description={`${response.question} (${scaleOf(response.surveyType)})`}
        back={{ href: '/tienda/encuestas/respuestas', label: 'Respuestas' }}
        badge={
          response.npsCategory === null ? undefined : (
            <StatusBadge map={NPS_CATEGORY} value={response.npsCategory} />
          )
        }
        actions={
          <ActionButton
            label="Clasificar"
            variant="outline"
            title="Temas del comentario"
            request={{
              api: 'store',
              method: 'PUT',
              path: `/backoffice/feedback/responses/${response.id}/themes`,
            }}
            fields={themesFields(response.themes)}
            success="Temas guardados"
          />
        }
      />
      <Section title="Respuesta">
        <DetailList
          columns={3}
          items={[
            ['Cliente', `${response.customerName ?? 'Invitado'} · ${response.email}`],
            [
              'Pedido',
              response.orderId ? (
                <Link
                  key="o"
                  href={`/tienda/pedidos/${response.orderId}`}
                  className="underline-offset-4 hover:underline"
                >
                  N.º {response.orderNumber}
                </Link>
              ) : (
                '—'
              ),
            ],
            ['Respondió', formatDateTime(response.respondedAt)],
            ['Temas', response.themes.map((value) => labelOf(THEME, value)).join(', ') || 'Sin clasificar'],
          ]}
        />
        {response.comment && (
          <div className="mt-3 text-sm">
            <p className="text-muted-foreground">{response.commentQuestion ?? 'Comentario'}</p>
            <p className="whitespace-pre-wrap">{response.comment}</p>
          </div>
        )}
      </Section>
      {followUp && (
        <Section
          title="Seguimiento del detractor"
          actions={<FollowUpActions followUp={followUp} userId={user.id} />}
        >
          <DetailList
            columns={3}
            items={[
              ['Estado', <StatusBadge key="s" map={FOLLOW_UP_STATUS} value={followUp.status} />],
              [
                'Plazo',
                followUp.dueAt === null ? (
                  '—'
                ) : (
                  <span key="d" className={followUp.overdue ? 'text-destructive' : undefined}>
                    {formatDateTime(followUp.dueAt)}
                    {followUp.overdue ? ' (vencido)' : ''}
                  </span>
                ),
              ],
              [
                'Responsable',
                followUp.assignedToStaffId === null
                  ? 'Sin asignar'
                  : followUp.assignedToStaffId === user.id
                    ? 'Yo'
                    : 'Otra persona',
              ],
              followUp.resolvedAt !== null && ['Resuelto', formatDateTime(followUp.resolvedAt)],
              followUp.note !== null && ['Qué se hizo', followUp.note],
            ]}
          />
        </Section>
      )}
    </div>
  );
}
