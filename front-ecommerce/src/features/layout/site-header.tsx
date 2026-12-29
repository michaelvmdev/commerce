import { Search } from 'lucide-react';
import Link from 'next/link';
import { storeMenu, storeName, storeSettings } from '@/features/content/content';
import { MobileMenu } from './mobile-menu';
import { toNavItems } from './nav';
import { SessionBadge } from './session-badge';

export async function SiteHeader() {
  const [settings, menu] = await Promise.all([storeSettings(), storeMenu('header')]);
  const items = toNavItems(menu);
  const name = storeName(settings);
  return (
    <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:rounded focus:bg-background focus:px-3 focus:py-2"
      >
        Ir al contenido
      </a>
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-2 px-4">
        <MobileMenu items={items} title={name} />
        <Link href="/" className="shrink-0 text-lg font-bold tracking-tight">
          {name}
        </Link>
        <nav aria-label="Principal" className="ml-4 hidden items-center gap-1 md:flex">
          <Link href="/productos" className="rounded-md px-3 py-2 text-sm font-medium hover:bg-accent">
            Productos
          </Link>
          {items.map((item) => (
            <div key={item.label} className="group relative">
              {item.href === null ? (
                <span className="block rounded-md px-3 py-2 text-sm font-medium">{item.label}</span>
              ) : (
                <Link
                  href={item.href}
                  className="block rounded-md px-3 py-2 text-sm font-medium hover:bg-accent"
                >
                  {item.label}
                </Link>
              )}
              {item.children.length > 0 && (
                <div className="invisible absolute top-full left-0 z-50 min-w-52 rounded-md border bg-popover p-1 opacity-0 shadow-md transition group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
                  {item.children.map((child) =>
                    child.href === null ? null : (
                      <Link
                        key={child.label}
                        href={child.href}
                        className="block rounded-sm px-3 py-2 text-sm hover:bg-accent"
                      >
                        {child.label}
                      </Link>
                    ),
                  )}
                </div>
              )}
            </div>
          ))}
        </nav>
        <form action="/productos" role="search" className="ml-auto flex max-w-xs flex-1 items-center">
          <label htmlFor="buscar" className="sr-only">
            Buscar productos
          </label>
          <div className="relative w-full">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              id="buscar"
              name="q"
              type="search"
              maxLength={100}
              placeholder="Buscar"
              className="h-9 w-full rounded-md border bg-background pr-3 pl-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </form>
        <SessionBadge />
      </div>
    </header>
  );
}
