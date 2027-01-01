'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@commerce/ui/lib/utils';

export const ACCOUNT_LINKS = [
  { href: '/cuenta', label: 'Mis datos' },
  { href: '/cuenta/pedidos', label: 'Mis pedidos' },
  { href: '/cuenta/listas', label: 'Listas de deseos' },
  { href: '/cuenta/direcciones', label: 'Direcciones' },
  { href: '/cuenta/puntos', label: 'Mis puntos' },
  { href: '/cuenta/resenas', label: 'Reseñas' },
  { href: '/cuenta/preguntas', label: 'Preguntas' },
  { href: '/cuenta/avisos', label: 'Avisos de productos' },
  { href: '/cuenta/consultas', label: 'Consultas' },
  { href: '/cuenta/preferencias', label: 'Preferencias' },
  { href: '/cuenta/contrasena', label: 'Contraseña' },
  { href: '/cuenta/privacidad', label: 'Privacidad y datos' },
] as const;

export function isActive(pathname: string, href: string): boolean {
  return href === '/cuenta' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

export function AccountNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Mi cuenta">
      <ul className="flex gap-1 overflow-x-auto pb-2 text-sm md:flex-col md:overflow-visible">
        {ACCOUNT_LINKS.map((link) => {
          const active = isActive(pathname, link.href);
          return (
            <li key={link.href} className="shrink-0">
              <Link
                href={link.href}
                aria-current={active ? 'page' : undefined}
                className={cn('block rounded-md px-3 py-2 hover:bg-muted', active && 'bg-muted font-medium')}
              >
                {link.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
