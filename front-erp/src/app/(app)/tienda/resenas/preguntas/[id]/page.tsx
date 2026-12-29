import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import {
  ANSWER_FIELDS,
  FLAG,
  QUESTION_STATUS,
  type Question,
  REJECT_FIELDS,
} from '@/features/store/aftersales/aftersales';
import { formatDateTime } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Pregunta de producto' };

export default async function QuestionPage({ params }: { readonly params: Promise<{ id: string }> }) {
  await requirePermission('ecommerce:reviews.moderate');
  const { id } = await params;
  const question = await loadOrNotFound(() => apiFetch<Question>('store', `/backoffice/questions/${id}`));
  if (question === null) notFound();
  const path = `/backoffice/questions/${question.id}`;
  const versioned = { version: question.version };

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Pregunta"
        description={question.productTitle}
        back={{ href: '/tienda/resenas/preguntas', label: 'Preguntas' }}
        badge={<StatusBadge map={QUESTION_STATUS} value={question.status} />}
        actions={
          <div className="flex flex-wrap gap-2">
            {question.status !== 'rejected' && (
              <ActionButton
                label="Responder"
                title="Responder como la tienda"
                request={{ api: 'store', path: `${path}/answers`, body: versioned }}
                fields={ANSWER_FIELDS}
                success="Respuesta publicada"
              />
            )}
            {question.status === 'pending' && (
              <ActionButton
                label="Publicar"
                variant="outline"
                request={{ api: 'store', path: `${path}/approve`, body: versioned }}
                success="Pregunta publicada"
              />
            )}
            {question.status !== 'rejected' && (
              <ActionButton
                label="Rechazar"
                variant="destructive"
                title="Rechazar la pregunta"
                request={{ api: 'store', path: `${path}/reject`, body: versioned }}
                fields={REJECT_FIELDS}
                success="Pregunta rechazada"
              />
            )}
          </div>
        }
      />
      <Section title="Pregunta">
        <p className="text-sm whitespace-pre-wrap">{question.body}</p>
        <div className="mt-3">
          <DetailList
            columns={3}
            items={[
              [
                'Autor',
                `${question.displayName}${question.customerEmail ? ` · ${question.customerEmail}` : ''}`,
              ],
              ['Hecha', formatDateTime(question.createdAt)],
              ['Publicada', formatDateTime(question.publishedAt)],
              question.flags.length > 0 && [
                'Marcas automáticas',
                <span key="f" className="flex flex-wrap gap-1">
                  {question.flags.map((flag) => (
                    <StatusBadge key={flag} map={FLAG} value={flag} />
                  ))}
                </span>,
              ],
              question.rejectionReason !== null && ['Motivo del rechazo', question.rejectionReason],
            ]}
          />
        </div>
      </Section>
      <Section
        title="Respuestas"
        description={question.answers.length === 0 ? 'Todavía nadie respondió.' : undefined}
      >
        <ul className="grid gap-3">
          {question.answers.map((answer) => {
            const answerPath = `${path}/answers/${answer.id}`;
            return (
              <li key={answer.id} className="grid gap-2 rounded-md border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {answer.authorType === 'staff' ? `${answer.displayName} (tienda)` : answer.displayName}
                  </span>
                  {answer.isVerifiedBuyer && (
                    <span className="text-xs text-emerald-700">Compra verificada</span>
                  )}
                  <StatusBadge map={QUESTION_STATUS} value={answer.status} />
                  {answer.flags.map((flag) => (
                    <StatusBadge key={flag} map={FLAG} value={flag} />
                  ))}
                  <span className="text-xs text-muted-foreground">{formatDateTime(answer.createdAt)}</span>
                </div>
                <p className="whitespace-pre-wrap">{answer.body}</p>
                {answer.rejectionReason && (
                  <p className="text-xs text-muted-foreground">Rechazada: {answer.rejectionReason}</p>
                )}
                <div className="flex flex-wrap gap-1">
                  {answer.authorType === 'customer' && answer.status === 'pending' && (
                    <ActionButton
                      label="Publicar"
                      size="sm"
                      request={{ api: 'store', path: `${answerPath}/approve`, body: versioned }}
                      success="Respuesta publicada"
                    />
                  )}
                  {answer.authorType === 'customer' && answer.status !== 'rejected' && (
                    <ActionButton
                      label="Rechazar"
                      variant="outline"
                      size="sm"
                      title="Rechazar la respuesta"
                      request={{ api: 'store', path: `${answerPath}/reject`, body: versioned }}
                      fields={REJECT_FIELDS}
                      success="Respuesta rechazada"
                    />
                  )}
                  <ActionButton
                    label="Quitar"
                    variant="destructive"
                    size="sm"
                    confirm={{ title: 'Quitar la respuesta', description: 'Deja de verse en la tienda.' }}
                    request={{
                      api: 'store',
                      method: 'DELETE',
                      path: `${answerPath}?version=${question.version}`,
                      noBody: true,
                    }}
                    success="Respuesta quitada"
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}
