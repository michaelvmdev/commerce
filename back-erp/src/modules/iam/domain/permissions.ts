/** Permisos efectivos: unión sin duplicados de los permisos de cada rol, ordenada. */
export function mergePermissions(roles: readonly { permissions: readonly string[] }[]): string[] {
  return [...new Set(roles.flatMap((role) => role.permissions))].sort();
}

/** `true` si se otorgan TODOS los permisos requeridos. */
export function hasAllPermissions(granted: readonly string[], required: readonly string[]): boolean {
  const set = new Set(granted);
  return required.every((permission) => set.has(permission));
}

/** Rol con sus permisos (catálogo sembrado en `prisma/seed/02_iam_approvals.sql`). */
export interface Role {
  readonly code: string;
  readonly name: string;
  readonly permissions: readonly string[];
}

export const ADMIN_ROLE = 'admin';
