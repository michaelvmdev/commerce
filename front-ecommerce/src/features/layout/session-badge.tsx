'use client';

import { ShoppingBag, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

export const CART_CHANGED_EVENT = 'shop:cart-changed';

/** Avisa al encabezado que el carrito o la sesión cambiaron (tras una acción del cliente). */
export function notifyCartChanged(): void {
  window.dispatchEvent(new Event(CART_CHANGED_EVENT));
}

interface Summary {
  readonly signedIn: boolean;
  readonly firstName: string | null;
  readonly cartCount: number;
}

export function SessionBadge() {
  const [summary, setSummary] = useState<Summary | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      fetch('/api/session', { cache: 'no-store' })
        .then((response) => (response.ok ? (response.json() as Promise<Summary>) : null))
        .then((value) => {
          if (active && value !== null) setSummary(value);
        })
        .catch(() => undefined);
    };
    load();
    window.addEventListener(CART_CHANGED_EVENT, load);
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.removeEventListener(CART_CHANGED_EVENT, load);
      window.removeEventListener('focus', load);
    };
  }, []);

  const count = summary?.cartCount ?? 0;
  return (
    <div className="flex items-center gap-1">
      <Link
        href={summary?.signedIn === true ? '/cuenta' : '/ingresar'}
        className="flex items-center gap-1 rounded-md px-2 py-2 text-sm hover:bg-accent"
      >
        <UserRound className="size-5" aria-hidden />
        <span className="hidden sm:inline">
          {summary?.signedIn === true ? `Hola, ${summary.firstName ?? ''}` : 'Ingresar'}
        </span>
      </Link>
      <Link
        href="/carrito"
        className="relative flex items-center rounded-md px-2 py-2 hover:bg-accent"
        aria-label={count === 1 ? 'Carrito: 1 producto' : `Carrito: ${count} productos`}
      >
        <ShoppingBag className="size-5" aria-hidden />
        {count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </Link>
    </div>
  );
}
