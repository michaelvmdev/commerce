import type { Metadata } from 'next';
import Link from 'next/link';
import { LinkTabs } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { type Role, accessTabs } from '@/features/settings/settings';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Roles' };

export default async function RolesPage() {
  await requirePermission('erp:users.manage');
  const roles = await apiFetch<Role[]>('erp', '/roles');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Usuarios y roles"
        description="Roles del sistema con sus permisos (de la semilla; se asignan a cada usuario). Los permisos `erp:` son del ERP y los `ecommerce:` de la tienda."
      />
      <LinkTabs label="Acceso" tabs={accessTabs('roles')} />
      {roles.map((role) => (
        <Section
          key={role.code}
          title={role.name}
          description={role.description ?? undefined}
          actions={
            <Link
              href={`/configuracion/usuarios?role=${role.code}`}
              className="text-sm underline-offset-4 hover:underline"
            >
              {role.userCount === 1 ? '1 usuario' : `${role.userCount} usuarios`}
            </Link>
          }
        >
          <p className="mb-2 font-mono text-xs text-muted-foreground">{role.code}</p>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {role.permissions.map((permission) => (
              <li key={permission.code} className="flex flex-col">
                <code className="text-xs">{permission.code}</code>
                {permission.description && (
                  <span className="text-xs text-muted-foreground">{permission.description}</span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}
