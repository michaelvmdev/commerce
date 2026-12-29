import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  LOGIN_REASON,
  type Role,
  type StaffUserDetail,
  TEMPORARY_PASSWORD,
  USER_STATUS,
  assignRolesFields,
} from '@/features/settings/settings';
import { formatDateTime } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Usuario' };

const RESULT = { true: ['Entró', 'success'], false: ['Falló', 'destructive'] } as const;

export default async function UserPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const me = await requirePermission('erp:users.manage');
  const { id } = await params;
  const user = await loadOrNotFound(() => apiFetch<StaffUserDetail>('erp', `/users/${id}`));
  if (user === null) notFound();
  const roles = await apiFetch<Role[]>('erp', '/roles');
  const roleName = new Map(roles.map((role) => [role.code, role.name]));
  const self = user.id === me.id;
  const disabled = user.status === 'suspended' || user.status === 'deactivated';
  const path = `/users/${user.id}`;

  const actions = !self && (
    <div className="flex flex-wrap gap-2">
      <ActionButton
        label="Cambiar roles"
        title={`Roles de ${user.fullName}`}
        description="Se cierran sus sesiones para que los permisos nuevos apliquen al volver a entrar."
        request={{ api: 'erp', method: 'PUT', path: `${path}/roles` }}
        fields={assignRolesFields(roles, user.roles)}
        success="Roles actualizados"
      />
      {!disabled && (
        <ActionButton
          label="Restablecer contraseña"
          variant="outline"
          confirm={{
            title: 'Restablecer la contraseña',
            description: `${user.fullName} recibirá una contraseña temporal, se cerrarán sus sesiones y se quitará el bloqueo por intentos.`,
          }}
          request={{ api: 'erp', path: `${path}/password-reset`, noBody: true }}
          reveal={TEMPORARY_PASSWORD}
          success="Contraseña restablecida"
        />
      )}
      {user.status === 'suspended' ? (
        <ActionButton
          label="Reactivar"
          variant="outline"
          request={{ api: 'erp', path: `${path}/reactivate`, noBody: true }}
          success="Cuenta reactivada"
        />
      ) : (
        !disabled && (
          <ActionButton
            label="Suspender"
            variant="destructive"
            confirm={{
              title: 'Suspender la cuenta',
              description: `${user.fullName} no podrá entrar hasta que la reactiven y se cerrarán sus sesiones (el acceso abierto caduca en minutos).`,
            }}
            request={{ api: 'erp', path: `${path}/suspend`, noBody: true }}
            success="Cuenta suspendida"
          />
        )
      )}
    </div>
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title={user.fullName}
        description={user.email}
        back={{ href: '/configuracion/usuarios', label: 'Usuarios' }}
        badge={<StatusBadge map={USER_STATUS} value={user.status} />}
        actions={actions}
      />
      {self && (
        <p className="text-sm text-muted-foreground">
          Es tu cuenta: tus roles y tu estado los cambia otra persona con este permiso; tu contraseña y la
          verificación en dos pasos, desde tu cuenta.
        </p>
      )}
      <Section title="Acceso">
        <DetailList
          columns={3}
          items={[
            [
              'Roles',
              user.roles.length === 0 ? '—' : user.roles.map((code) => roleName.get(code) ?? code).join(', '),
            ],
            ['Verificación en dos pasos', user.totpEnabled ? 'Activa' : 'No activada'],
            ['Contraseña', user.mustChangePassword ? 'Temporal: debe cambiarla al entrar' : 'Propia'],
            [
              'Bloqueo por intentos',
              user.lockedUntil === null ? 'No' : `Hasta ${formatDateTime(user.lockedUntil)}`,
            ],
            ['Sesiones abiertas', user.activeSessions],
            ['Último acceso', formatDateTime(user.lastLoginAt)],
            ['Alta', formatDateTime(user.createdAt)],
          ]}
        />
      </Section>
      <Section title="Permisos" description="La unión de los permisos de sus roles.">
        {user.permissions.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin permisos: solo ve el inicio y su cuenta.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {user.permissions.map((permission) => (
              <li key={permission}>
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{permission}</code>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Últimos intentos de acceso">
        <RecordTable
          rows={user.recentLogins}
          rowKey={(attempt, index) => `${attempt.at}-${index}`}
          empty="Todavía no ha intentado entrar."
          columns={[
            { header: 'Fecha', cell: (attempt) => formatDateTime(attempt.at) },
            {
              header: 'Resultado',
              cell: (attempt) => <StatusBadge map={RESULT} value={String(attempt.succeeded)} />,
            },
            {
              header: 'Motivo',
              cell: (attempt) =>
                attempt.reason === null ? '—' : (LOGIN_REASON[attempt.reason] ?? attempt.reason),
            },
            { header: 'IP', cell: (attempt) => attempt.ip ?? '—' },
          ]}
        />
      </Section>
    </div>
  );
}
