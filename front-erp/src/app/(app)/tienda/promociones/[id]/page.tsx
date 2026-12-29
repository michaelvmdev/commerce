import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import { promotionFormOptions, targetNames } from '@/features/store/promotions/options';
import {
  APPROVAL_STATUS,
  COUPON_FIELDS,
  PROMOTION_CLASS,
  PROMOTION_STATUS,
  type Promotion,
  TRIGGER,
  describeAction,
  describeCondition,
  describeTarget,
  promotionFields,
} from '@/features/store/promotions/promotions';
import { formatDateTime, formatMoney } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Promoción' };

const ACTIVE = { true: ['Activo', 'success'], false: ['Inactivo', 'outline'] } as const;

const limit = (value: number | null) => (value === null ? 'Sin límite' : value);

export default async function PromotionPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('ecommerce:promotions.write');
  const { id } = await params;
  const promotion = await loadOrNotFound(() => apiFetch<Promotion>('store', `/backoffice/promotions/${id}`));
  if (promotion === null) notFound();
  const options = await promotionFormOptions(user.permissions);
  const names = targetNames(options);
  const path = `/backoffice/promotions/${promotion.id}`;
  const versioned = { version: promotion.version };
  const editable = promotion.status === 'draft' || promotion.status === 'paused';

  const actions = (
    <div className="flex flex-wrap gap-2">
      {editable && (
        <ActionButton
          label="Editar"
          variant="outline"
          title={`Editar ${promotion.name}`}
          description="Si ya fue aprobada, al editarla se pide la aprobación de nuevo."
          request={{ api: 'store', method: 'PUT', path, body: versioned }}
          fields={promotionFields(options, promotion)}
          success="Promoción guardada"
        />
      )}
      {editable && (
        <ActionButton
          label={promotion.status === 'paused' ? 'Reanudar' : 'Activar'}
          confirm={{
            title: promotion.status === 'paused' ? 'Reanudar la promoción' : 'Activar la promoción',
            description:
              'Empieza a aplicarse en su vigencia. Si el descuento supera la política de aprobación, queda esperando la decisión del ERP.',
          }}
          request={{ api: 'store', path: `${path}/activate`, body: versioned }}
          success="Promoción enviada"
        />
      )}
      {promotion.status === 'active' && (
        <ActionButton
          label="Pausar"
          variant="outline"
          request={{ api: 'store', path: `${path}/pause`, body: versioned }}
          success="Promoción pausada"
        />
      )}
      {promotion.status === 'pending_approval' && (
        <ActionButton
          label="Retirar de aprobación"
          variant="outline"
          title="Retirar la solicitud"
          description="Vuelve a borrador y la solicitud se cancela en el ERP."
          request={{ api: 'store', path: `${path}/approval/withdraw`, body: versioned }}
          fields={[{ name: 'reason', label: 'Motivo', kind: 'textarea', maxLength: 500 }]}
          success="Solicitud retirada"
        />
      )}
      {promotion.status !== 'archived' && (
        <ActionButton
          label="Archivar"
          variant="destructive"
          confirm={{
            title: 'Archivar la promoción',
            description:
              'Deja de aplicarse para siempre y sus cupones dejan de servir. No se puede reactivar.',
          }}
          request={{ api: 'store', path: `${path}/archive`, body: versioned }}
          success="Promoción archivada"
        />
      )}
    </div>
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title={promotion.name}
        description={`${promotion.code} · «${promotion.publicName}» en el carrito`}
        back={{ href: '/tienda/promociones', label: 'Promociones' }}
        badge={<StatusBadge map={PROMOTION_STATUS} value={promotion.effectiveStatus} />}
        actions={actions}
      />
      {promotion.approval && (
        <Section title="Aprobación">
          <DetailList
            columns={3}
            items={[
              ['Estado', <StatusBadge key="s" map={APPROVAL_STATUS} value={promotion.approval.status} />],
              ['Decidió', promotion.approval.decidedBy ?? '—'],
              ['Fecha', formatDateTime(promotion.approval.decidedAt)],
              promotion.approval.comment !== null && ['Comentario', promotion.approval.comment],
            ]}
          />
        </Section>
      )}
      <Section title="Beneficio">
        <DetailList
          columns={3}
          items={[
            ['Beneficio', describeAction(promotion.action, formatMoney)],
            [
              'Clase',
              <span key="c" className="flex gap-1">
                <StatusBadge map={PROMOTION_CLASS} value={promotion.promotionClass} />
                <StatusBadge map={TRIGGER} value={promotion.trigger} />
              </span>,
            ],
            [
              'Vigencia',
              `${formatDateTime(promotion.startsAt)} – ${promotion.endsAt === null ? 'sin fin' : formatDateTime(promotion.endsAt)}`,
            ],
            ['Prioridad', promotion.priority],
            [
              'Requisitos',
              promotion.conditions.length === 0
                ? 'Ninguno'
                : promotion.conditions
                    .map((condition) => describeCondition(condition, formatMoney))
                    .join(promotion.conditionLogic === 'all' ? ' y ' : ' o '),
            ],
            [
              'Productos',
              promotion.targets.length === 0
                ? 'Todo el catálogo'
                : promotion.targets.map((target) => describeTarget(target, names)).join(' · '),
            ],
            [
              'Combinación',
              promotion.exclusive
                ? 'Exclusiva'
                : [
                    promotion.combinesWithProduct ? 'con otras de producto' : 'sin otras de producto',
                    promotion.combinesWithOrder ? 'con las de pedido' : 'sin las de pedido',
                    promotion.stopFurtherRules && 'detiene las siguientes',
                  ]
                    .filter(Boolean)
                    .join(', '),
            ],
            ['Precio tachado', promotion.excludeDiscountedItems ? 'No aplica' : 'Sí aplica'],
            [
              'T&C',
              promotion.termsVersionId === null
                ? 'Sin términos'
                : (options.terms.find((term) => term.value === promotion.termsVersionId)?.label ??
                  promotion.termsVersionId),
            ],
          ]}
        />
      </Section>
      <Section title="Límites y quién puede usarla">
        <DetailList
          columns={3}
          items={[
            ['Usos', `${promotion.usedCount} usados, ${promotion.reservedCount} reservados`],
            ['Usos en total', limit(promotion.usageLimitTotal)],
            ['Usos por cliente', limit(promotion.usageLimitPerCustomer)],
            ['Aplicaciones por pedido', limit(promotion.maxApplicationsPerOrder)],
            [
              'Tope por pedido',
              promotion.maxDiscountCents === null ? 'Sin tope' : formatMoney(promotion.maxDiscountCents),
            ],
            [
              'Presupuesto',
              promotion.budgetCents === null
                ? 'Sin presupuesto'
                : `${formatMoney(promotion.budgetUsedCents)} de ${formatMoney(promotion.budgetCents)}`,
            ],
            ['Unidades anunciadas', promotion.minimumUnitsAvailable ?? '—'],
            [
              'Clientes',
              [
                promotion.eligibility.firstOrderOnly
                  ? 'Primera compra'
                  : promotion.eligibility.requiresAccount
                    ? 'Con cuenta'
                    : 'Todos',
                promotion.eligibility.customerIds.length > 0 &&
                  `${promotion.eligibility.customerIds.length} clientes elegidos`,
                (promotion.eligibility.segmentIds?.length ?? 0) > 0 &&
                  `${promotion.eligibility.segmentIds?.length} segmentos`,
              ]
                .filter(Boolean)
                .join(' · '),
            ],
            promotion.eligibility.ubigeoPrefixes.length > 0 && [
              'Destinos',
              promotion.eligibility.ubigeoPrefixes.join(', '),
            ],
          ]}
        />
        {promotion.description && (
          <p className="mt-3 text-sm text-muted-foreground">{promotion.description}</p>
        )}
      </Section>
      {promotion.trigger === 'coupon' && (
        <Section
          title="Cupones"
          description="Genéricos (cualquiera los usa) o personales (solo un cliente)."
          actions={
            promotion.status !== 'archived' && (
              <ActionButton
                label="Nuevo cupón"
                title="Nuevo código de cupón"
                request={{ api: 'store', path: `${path}/coupon-codes` }}
                fields={COUPON_FIELDS}
                success="Cupón creado"
              />
            )
          }
        >
          <RecordTable
            rows={promotion.couponCodes}
            rowKey={(coupon) => coupon.id}
            empty="Todavía no tiene códigos: sin uno, nadie puede usarla."
            columns={[
              { header: 'Código', cell: (coupon) => <span className="font-mono">{coupon.code}</span> },
              {
                header: 'Para',
                cell: (coupon) => (coupon.customerId === null ? 'Cualquiera' : 'Un cliente'),
              },
              {
                header: 'Usos',
                align: 'right',
                cell: (coupon) =>
                  `${coupon.usedCount}${coupon.usageLimitPerCode === null ? '' : ` de ${coupon.usageLimitPerCode}`}`,
              },
              { header: 'Vence', cell: (coupon) => formatDateTime(coupon.expiresAt) },
              {
                header: 'Estado',
                cell: (coupon) => <StatusBadge map={ACTIVE} value={String(coupon.isActive)} />,
              },
              {
                header: '',
                cell: (coupon) => (
                  <ActionButton
                    label={coupon.isActive ? 'Desactivar' : 'Activar'}
                    variant="outline"
                    size="sm"
                    request={{
                      api: 'store',
                      method: 'PATCH',
                      path: `${path}/coupon-codes/${coupon.id}`,
                      body: { isActive: !coupon.isActive },
                    }}
                    success={coupon.isActive ? 'Cupón desactivado' : 'Cupón activado'}
                  />
                ),
              },
            ]}
          />
        </Section>
      )}
    </div>
  );
}
