import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { DeadlineBadge } from '@/features/complaints/deadline-badge';
import {
  COMPLAINT_KIND,
  DOCUMENT_TYPE,
  GOOD_TYPE,
  RESPONSE_CHANNEL,
  STORE_STATUS,
} from '@/features/complaints/labels';
import type { CaseRow, StoreComplaintDetail } from '@/features/complaints/types';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { type Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { loadOr, loadOrNotFound } from '@/lib/server/load';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Hoja de reclamación' };

const RESPONSE_MAX = 5000;

export default async function StoreComplaintPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('ecommerce:complaints.manage');
  const { id } = await params;
  const sheet = await loadOrNotFound(() =>
    apiFetch<StoreComplaintDetail>('store', `/backoffice/complaints/${encodeURIComponent(id)}`),
  );
  if (sheet === null) notFound();

  const internal = hasPermission(user.permissions, 'erp:complaints.manage')
    ? await loadOr(
        () =>
          apiFetch<Page<CaseRow>>('erp', withQuery('/complaints', { q: sheet.code, pageSize: 5 })).then(
            (page) => page.items.find((row) => row.code === sheet.code) ?? null,
          ),
        null,
      )
    : null;

  const path = `/backoffice/complaints/${sheet.id}`;
  const version = { version: sheet.version };
  const open = sheet.status === 'filed' || sheet.status === 'in_review';

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/reclamos', label: 'Libro de Reclamaciones' }}
        title={`${labelOf(COMPLAINT_KIND, sheet.kind)} ${sheet.code}`}
        badge={
          <>
            <StatusBadge map={STORE_STATUS} value={sheet.status} />
            <DeadlineBadge state={sheet.deadline.state} daysLeft={sheet.deadline.daysLeft} />
          </>
        }
        description={`Registrada el ${formatDateTime(sheet.filedAt)} · responder hasta el ${formatDate(sheet.dueOn)}`}
        actions={
          <>
            {sheet.status === 'filed' && (
              <ActionButton
                label="Marcar en revisión"
                variant="outline"
                request={{ api: 'store', path: `${path}/review`, body: version }}
                success="Hoja en revisión"
              />
            )}
            {open && (
              <ActionButton
                label="Responder"
                title={`Responder la hoja ${sheet.code}`}
                description={
                  sheet.responseChannel === 'email'
                    ? 'La respuesta es definitiva y se envía al correo del consumidor.'
                    : 'La respuesta es definitiva. El consumidor eligió recibirla en su domicilio: envíala por ese medio.'
                }
                request={{ api: 'store', path: `${path}/response`, body: version }}
                fields={[
                  {
                    name: 'response',
                    label: 'Respuesta al consumidor',
                    kind: 'textarea',
                    required: true,
                    maxLength: RESPONSE_MAX,
                  },
                ]}
                confirm={{
                  title: '¿Registrar la respuesta?',
                  description: 'La hoja es inmutable: la respuesta no se puede editar después.',
                }}
                success="Respuesta registrada"
              />
            )}
            {sheet.status === 'answered' && (
              <ActionButton
                label="Cerrar hoja"
                variant="outline"
                request={{ api: 'store', path: `${path}/close`, body: version }}
                confirm={{ title: '¿Cerrar la hoja?', description: 'Una hoja cerrada ya no admite cambios.' }}
                success="Hoja cerrada"
              />
            )}
            <ActionButton
              label="Reenviar constancia"
              variant="ghost"
              request={{ api: 'store', path: `${path}/acknowledgment/resend`, noBody: true }}
              success="Constancia reenviada"
            />
            {sheet.response !== null && sheet.responseChannel === 'email' && (
              <ActionButton
                label="Reenviar respuesta"
                variant="ghost"
                request={{ api: 'store', path: `${path}/response/resend`, noBody: true }}
                success="Respuesta reenviada"
              />
            )}
          </>
        }
      />
      {internal && (
        <p className="text-sm">
          Gestión interna:{' '}
          <Link href={`/reclamos/gestion/${internal.id}`} className="underline">
            {internal.assignee ? `a cargo de ${internal.assignee.name}` : 'sin responsable'} ·{' '}
            {internal.actions} acciones
          </Link>
        </p>
      )}
      <Section title="Consumidor">
        <DetailList
          items={[
            ['Nombre', sheet.consumer.name],
            [
              'Documento',
              `${labelOf(DOCUMENT_TYPE, sheet.consumer.documentType)} ${sheet.consumer.documentNumber}`,
            ],
            ['Correo', sheet.consumer.email],
            ['Teléfono', sheet.consumer.phone],
            ['Domicilio', sheet.consumer.address],
            ['Respuesta por', labelOf(RESPONSE_CHANNEL, sheet.responseChannel)],
            sheet.consumer.isMinor && ['Menor de edad: apoderado', sheet.consumer.guardianName],
          ]}
        />
      </Section>
      <Section title="Bien contratado">
        <DetailList
          items={[
            ['Tipo', labelOf(GOOD_TYPE, sheet.good.type)],
            ['Descripción', sheet.good.description],
            ['Monto reclamado', formatMoney(sheet.good.amountClaimedCents)],
            ['Pedido', sheet.good.orderNumber],
          ]}
        />
      </Section>
      <Section title={sheet.kind === 'claim' ? 'Detalle del reclamo' : 'Detalle de la queja'}>
        <DetailList
          columns={1}
          items={[
            ['Detalle', sheet.detail],
            ['Pedido del consumidor', sheet.consumerRequest],
          ]}
        />
      </Section>
      <Section title="Respuesta y envíos">
        <DetailList
          items={[
            ['Constancia enviada', formatDateTime(sheet.acknowledgmentSentAt)],
            ['Respondida', formatDateTime(sheet.respondedAt)],
            ['Respuesta enviada', formatDateTime(sheet.responseSentAt)],
            ['Cerrada', formatDateTime(sheet.closedAt)],
          ]}
        />
        {sheet.response !== null ? (
          <blockquote className="rounded-md bg-muted p-3 text-sm whitespace-pre-line">
            {sheet.response}
          </blockquote>
        ) : (
          <p className="text-sm text-muted-foreground">Todavía no se responde.</p>
        )}
      </Section>
    </div>
  );
}
