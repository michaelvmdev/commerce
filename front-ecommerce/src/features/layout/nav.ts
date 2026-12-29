import { menuHref } from '@/features/content/content';
import { type StoreMenuItem } from '@/features/content/types';

/** Ítem de menú listo para los componentes de cliente (serializable). */
export interface NavItem {
  readonly label: string;
  readonly href: string | null;
  readonly children: readonly NavItem[];
}

export function toNavItems(items: readonly StoreMenuItem[]): NavItem[] {
  return items.map((item) => ({
    label: item.label,
    href: menuHref(item.target),
    children: toNavItems(item.children),
  }));
}
