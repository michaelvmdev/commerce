import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import type { StoreCategory } from '@/features/store/catalog/catalog';
import {
  MENU_CODES,
  type Menu,
  type MenuItem,
  type PageRow,
  contentTabs,
  describeTarget,
  menuFields,
} from '@/features/store/content/content';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Menús de la tienda' };

type Names = Parameters<typeof describeTarget>[1];

function MenuTree({ items, names }: { readonly items: readonly MenuItem[]; readonly names: Names }) {
  return (
    <ul className="grid gap-1 text-sm">
      {items.map((item) => (
        <li key={item.id}>
          <span className="font-medium">{item.label}</span>{' '}
          <span className="text-muted-foreground">→ {describeTarget(item.target, names)}</span>
          {item.children.length > 0 && (
            <div className="mt-1 ml-5 border-l pl-3">
              <MenuTree items={item.children} names={names} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export default async function MenusPage() {
  const user = await requirePermission('ecommerce:content.write');
  const [menus, pages, categories] = await Promise.all([
    Promise.all(MENU_CODES.map((code) => apiFetch<Menu>('store', `/backoffice/content/menus/${code}`))),
    apiFetch<PageRow[]>('store', '/backoffice/content/pages'),
    hasPermission(user.permissions, 'ecommerce:catalog.write')
      ? loadOr(() => apiFetch<StoreCategory[]>('store', '/backoffice/catalog/categories'), [])
      : [],
  ]);
  const names: Names = {
    categories: new Map(categories.map((category) => [category.id, category.name])),
    pages: new Map(pages.map((page) => [page.id, page.title])),
  };

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contenido de la tienda"
        description="Menús de la cabecera y del pie: se reemplazan enteros al guardar."
      />
      <LinkTabs label="Contenido" tabs={contentTabs('menus')} />
      {menus.map((menu) => (
        <Section
          key={menu.code}
          title={menu.name}
          description={menu.code}
          actions={
            <ActionButton
              label="Editar"
              variant="outline"
              title={`Editar ${menu.name}`}
              description={
                pages.length > 0
                  ? `Páginas: ${pages.map((page) => `${page.title} = ${page.id}`).join(' · ')}`
                  : undefined
              }
              request={{ api: 'store', method: 'PUT', path: `/backoffice/content/menus/${menu.code}/items` }}
              fields={menuFields(menu)}
              success="Menú guardado"
            />
          }
        >
          {menu.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Vacío.</p>
          ) : (
            <MenuTree items={menu.items} names={names} />
          )}
        </Section>
      ))}
    </div>
  );
}
