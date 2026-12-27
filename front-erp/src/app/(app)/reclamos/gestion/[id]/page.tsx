import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { DeadlineBadge } from '@/features/complaints/deadline-badge';
import {
  ACTION_KIND,
  CASE_STATUS,
  COMPLAINT_KIND,
  DOCUMENT_TYPE,
  MANUAL_ACTIONS,
} from '@/features/complaints/labels';
import type { CaseView } from '@/features/complaints/types';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Caso de reclamo' };

export default async function ComplaintCasePage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:complaints.manage');
  const { id } = await params;
  const item = await loadOrNotFound(() => apiFetch<CaseView>('erp', `/complaints/${encodeURIComponent(id)}`));
  if (item === null) notFound();
  const { sheet } = item;
  const path = `/complaints/${item.id}`;
  const mine = item.assignee?.userId === user.id;

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/reclamos/gestion', label: 'Gestión de reclamos' }}
        title={`${labelOf(COMPLAINT_KIND, sheet.kind)} ${sheet.code}`}
        badge={
          <>
            <StatusBadge map={CASE_STATUS} value={item.status} />
            <DeadlineBadge state={item.deadline.state} daysLeft={item.deadline.daysLeft} />
          </>
        }
        description={`Registrada el ${formatDateTime(sheet.filedAt)} · responder hasta el ${formatDate(sheet.dueOn)}`}
        actions={
          <>
            {hasPermission(user.permissions, 'ecommerce:complaints.manage') && (
              <Link href={`/reclamos/${sheet.complaintId}`} className="self-center text-sm underline">
                Ver la hoja en la tienda
              </Link>
            )}
            {!mine && (
              <ActionButton
                label="Asignarme"
                variant="outline"
                request={{
                  api: 'erp',
                  path: `${path}/assignment`,
                  body: { version: item.version, userId: user.id },
                }}
                success="Ahora estás a cargo"
              />
            )}
            {item.assignee !== null && (
              <ActionButton
                label="Quitar responsable"
                variant="ghost"
                request={{
                  api: 'erp',
                  path: `${path}/assignment`,
                  body: { version: item.version, userId: null },
                }}
                success="Caso sin responsable"
              />
            )}
            <ActionButton
              label="Registrar acción"
              description="Queda en el historial con tu nombre y no se puede borrar."
              request={{ api: 'erp', path: `${path}/actions` }}
              fields={[
                {
                  name: 'kind',
                  label: 'Tipo',
                  kind: 'select',
                  required: true,
                  options: MANUAL_ACTIONS,
                  defaultValue: 'note',
                },
                {
                  name: 'note',
                  label: 'Detalle',
                  kind: 'textarea',
                  required: true,
                  minLength: 3,
                  maxLength: 2000,
                },
              ]}
              success="Acción registrada"
            />
          </>
        }
      />
      <Section title="Hoja">
        <DetailList
          items={[
            ['Consumidor', sheet.consumer.name],
            [
              'Documento',
              `${labelOf(DOCUMENT_TYPE, sheet.consumer.documentType)} ${sheet.consumer.documentNumber}`,
            ],
            ['Correo', sheet.consumer.email],
            ['Teléfono', sheet.consumer.phone],
            ['Bien', sheet.good.description],
            ['Monto reclamado', formatMoney(sheet.good.amountClaimedCents)],
            ['Pedido', sheet.good.orderNumber],
            [
              'Responsable',
              item.assignee ? `${item.assignee.name} (desde ${formatDateTime(item.assignedAt)})` : null,
            ],
          ]}
        />
        <DetailList
          columns={1}
          items={[
            ['Detalle', sheet.detail],
            ['Pedido del consumidor', sheet.consumerRequest],
            ['Respuesta', item.response],
          ]}
        />
      </Section>
      <Section title="Historial" description="Del más reciente al más antiguo; no se edita ni se borra.">
        {item.actions.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin acciones todavía.</p>
        ) : (
          <ol className="grid gap-3">
            {[...item.actions].reverse().map((action) => (
              <li key={action.id} className="grid gap-1 border-l-2 pl-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{labelOf(ACTION_KIND, action.kind)}</span>
                  <span className="text-muted-foreground">
                    {formatDateTime(action.at)} · {action.by?.name ?? 'Tienda'}
                  </span>
                </div>
                <p className="text-sm whitespace-pre-line">{action.note}</p>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}
