import { hasPermission } from './permissions';

export type NavIcon = 'home' | 'approvals' | 'products';

export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: NavIcon;
  /** Basta con uno; sin permiso, visible para todo el personal. */
  readonly permission?: string | readonly string[];
}

export interface NavGroup {
  readonly label: string;
  readonly items: readonly NavItem[];
}

/** Secciones del backoffice (se suman a medida que se construyen sus pantallas). */
export const NAVIGATION: readonly NavGroup[] = [
  {
    label: 'General',
    items: [
      { href: '/', label: 'Inicio', icon: 'home' },
      { href: '/aprobaciones', label: 'Aprobaciones', icon: 'approvals' },
    ],
  },
  {
    label: 'Catálogo',
    items: [{ href: '/productos', label: 'Productos', icon: 'products', permission: 'erp:products.read' }],
  },
];

export function navigationFor(permissions: readonly string[]): NavGroup[] {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items.filter((item) => hasPermission(permissions, item.permission)),
  })).filter((group) => group.items.length > 0);
}

/** La sección activa: la ruta exacta para Inicio, el prefijo para las demás. */
export function isActive(href: string, pathname: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
