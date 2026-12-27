/** El backend valida cada permiso; aquí solo se ocultan las acciones y secciones no permitidas. */
export function hasPermission(
  permissions: readonly string[],
  required: string | readonly string[] | undefined,
): boolean {
  if (required === undefined) return true;
  const list = typeof required === 'string' ? [required] : required;
  return list.length === 0 || list.some((permission) => permissions.includes(permission));
}
