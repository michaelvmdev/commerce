import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { DOCUMENT_TYPES, documentTypeLabel } from '@/features/approvals/labels';
import {
  type ApprovalPolicy,
  type Role,
  policyFields,
  roleOptions,
  settingsTabs,
} from '@/features/settings/settings';
import { formatDate, formatMoney, formatPercent } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr } from '@/lib/server/load';
import type { SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Políticas de aprobación' };

function conditionsOf(policy: ApprovalPolicy): string {
  const { minAmountCents, maxAmountCents, minDiscountPercent } = policy.conditions;
  const parts = [
    minAmountCents !== undefined && `desde ${formatMoney(minAmountCents)}`,
    maxAmountCents !== undefined && `hasta ${formatMoney(maxAmountCents)}`,
    minDiscountPercent !== undefined && `descuento desde ${formatPercent(minDiscountPercent / 100)}`,
  ].filter(Boolean);
  return parts.length === 0 ? 'Siempre' : parts.join(', ');
}

export default async function ApprovalPoliciesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:settings.manage');
  const query = listQuery('/configuracion/aprobaciones', await searchParams, ['documentType']);
  const all = await apiFetch<ApprovalPolicy[]>('erp', '/approvals/policies');
  // El catálogo de roles es de `erp:users.manage`: sin ese permiso, solo se ven los códigos.
  const roles = hasPermission(user.permissions, 'erp:users.manage')
    ? await loadOr(() => apiFetch<Role[]>('erp', '/roles'), [])
    : [];
  const roleName = new Map(roles.map((role) => [role.code, role.name]));
  const types = [...new Set([...Object.keys(DOCUMENT_TYPES), ...all.map((policy) => policy.documentType)])];
  const typeOptions = types.map((value) => ({ value, label: documentTypeLabel(value) }));
  const current = types.includes(query.values.documentType ?? '') ? query.values.documentType : undefined;
  const rows = all
    .filter((policy) => current === undefined || policy.documentType === current)
    .sort((a, b) => a.documentType.localeCompare(b.documentType) || b.priority - a.priority);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Configuración"
        description="Quién aprueba cada documento: gana la política activa y vigente de mayor prioridad cuyas condiciones se cumplen; sin ninguna, el documento se aprueba solo (salvo lotes de pago y asientos manuales, que la exigen)."
        actions={
          <ActionButton
            label="Nueva política"
            title="Nueva política de aprobación"
            request={{ api: 'erp', path: '/approvals/policies', body: { conditions: {} } }}
            fields={policyFields(typeOptions, roleOptions(roles))}
            success="Política creada"
          />
        }
      />
      <LinkTabs label="Configuración" tabs={settingsTabs('policies')} />
      <FilterChips
        label="Documento"
        options={typeOptions.filter((option) => all.some((policy) => policy.documentType === option.value))}
        current={current}
        href={(value) => query.href({ documentType: value })}
      />
      <RecordTable
        rows={rows}
        rowKey={(policy) => policy.id}
        empty="No hay políticas para ese documento."
        columns={[
          {
            header: 'Política',
            cell: (policy) => (
              <div className="grid">
                <span className="font-medium">{policy.name}</span>
                <span className="text-xs text-muted-foreground">
                  {documentTypeLabel(policy.documentType)}
                </span>
              </div>
            ),
          },
          { header: 'Condiciones', cell: conditionsOf },
          {
            header: 'Niveles',
            cell: (policy) => (
              <ol className="grid text-sm">
                {policy.levels.map((level) => (
                  <li key={level.level}>
                    {level.level}. {level.roles.map((code) => roleName.get(code) ?? code).join(' o ')}
                  </li>
                ))}
                {policy.requires2fa && (
                  <li className="text-xs text-muted-foreground">Con verificación en dos pasos</li>
                )}
              </ol>
            ),
          },
          { header: 'Prioridad', align: 'right', cell: (policy) => policy.priority },
          {
            header: 'Vigencia',
            cell: (policy) => (
              <div className="grid text-sm">
                <span>
                  {policy.validFrom === null ? 'Desde siempre' : formatDate(policy.validFrom)} –{' '}
                  {policy.validTo === null ? 'sin fin' : formatDate(policy.validTo)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {policy.isActive ? 'Activa' : 'Inactiva'}
                </span>
              </div>
            ),
          },
          {
            header: '',
            cell: (policy) => (
              <ActionButton
                label="Editar"
                variant="outline"
                title={`Editar ${policy.name}`}
                description={`Documento: ${documentTypeLabel(policy.documentType)} (no cambia).`}
                request={{
                  api: 'erp',
                  method: 'PUT',
                  path: `/approvals/policies/${policy.id}`,
                  body: { version: policy.version, conditions: {} },
                }}
                fields={policyFields(typeOptions, roleOptions(roles), policy)}
                success="Política actualizada"
              />
            ),
          },
        ]}
      />
    </div>
  );
}
