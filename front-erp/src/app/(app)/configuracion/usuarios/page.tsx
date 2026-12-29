import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  type Role,
  type StaffUserRow,
  TEMPORARY_PASSWORD,
  USER_STATUS,
  accessTabs,
  newUserFields,
} from '@/features/settings/settings';
import { formatDateTime } from '@/lib/format';
import { optionsOf } from '@/lib/labels';
import { type Page, listQuery } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { oneOf, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Usuarios' };

export default async function UsersPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  await requirePermission('erp:users.manage');
  const query = listQuery('/configuracion/usuarios', await searchParams, ['q', 'status', 'role']);
  const roles = await apiFetch<Role[]>('erp', '/roles');
  const status = oneOf(query.values.status, Object.keys(USER_STATUS));
  const role = roles.some((item) => item.code === query.values.role) ? query.values.role : undefined;
  const page = await apiFetch<Page<StaffUserRow>>(
    'erp',
    withQuery('/users', { q: query.values.q, status, role, page: query.page, pageSize: 20 }),
  );
  const roleName = new Map(roles.map((item) => [item.code, item.name]));

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Usuarios y roles"
        description="Personal con acceso al backoffice (ERP y tienda). Los permisos son la unión de sus roles; quien cambia roles, suspende o restablece la contraseña no puede hacerlo sobre su propia cuenta."
        actions={
          <ActionButton
            label="Nuevo usuario"
            title="Nuevo usuario"
            description="Recibe una contraseña temporal que debe cambiar al entrar."
            request={{ api: 'erp', path: '/users' }}
            fields={newUserFields(roles)}
            reveal={TEMPORARY_PASSWORD}
            redirect="/configuracion/usuarios/{id}"
            success="Usuario creado"
          />
        }
      />
      <LinkTabs label="Acceso" tabs={accessTabs('users')} />
      <QueryForm
        path="/configuracion/usuarios"
        values={query.values}
        keep={{ status, role }}
        fields={[{ name: 'q', label: 'Buscar', placeholder: 'Nombre o correo' }]}
      />
      <FilterChips
        label="Estado"
        options={optionsOf(USER_STATUS)}
        current={status}
        href={(value) => query.href({ status: value })}
      />
      <FilterChips
        label="Rol"
        options={roles.map((item) => ({ value: item.code, label: item.name }))}
        current={role}
        href={(value) => query.href({ role: value })}
      />
      <RecordTable
        rows={page.items}
        rowKey={(user) => user.id}
        empty="No hay usuarios con esos filtros."
        columns={[
          {
            header: 'Usuario',
            cell: (user) => (
              <div className="grid">
                <Link
                  href={`/configuracion/usuarios/${user.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {user.fullName}
                </Link>
                <span className="text-xs text-muted-foreground">{user.email}</span>
              </div>
            ),
          },
          {
            header: 'Roles',
            cell: (user) =>
              user.roles.length === 0 ? '—' : user.roles.map((code) => roleName.get(code) ?? code).join(', '),
          },
          {
            header: 'Estado',
            cell: (user) => (
              <div className="flex flex-wrap gap-1">
                <StatusBadge map={USER_STATUS} value={user.status} />
                {user.lockedUntil !== null && <StatusBadge map={LOCKED} value="locked" />}
              </div>
            ),
          },
          { header: '2FA', cell: (user) => (user.totpEnabled ? 'Activa' : '—') },
          { header: 'Último acceso', cell: (user) => formatDateTime(user.lastLoginAt) },
        ]}
      />
      <Pagination
        page={page.page}
        pageSize={page.pageSize}
        total={page.total}
        href={(next) => query.href({ page: next })}
      />
    </div>
  );
}

const LOCKED = { locked: ['Bloqueado por intentos', 'warning'] } as const;
