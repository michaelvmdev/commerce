'use client';

import { ShoppingBag, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useSession } from './use-session';

export function SessionBadge() {
  const summary = useSession();
  const count = summary?.cartCount ?? 0;
  const signedIn = summary?.signedIn === true;
  return (
    <div className="flex items-center gap-1">
      <Link
        href={signedIn ? '/cuenta' : '/ingresar'}
        className="flex items-center gap-1 rounded-md px-2 py-2 text-sm hover:bg-accent"
      >
        <UserRound className="size-5" aria-hidden />
        <span className={signedIn ? 'hidden sm:inline' : 'sr-only sm:not-sr-only'}>
          {signedIn ? `Hola, ${summary.firstName ?? ''}` : 'Ingresar'}
        </span>
        {signedIn && <span className="sr-only sm:hidden">Mi cuenta</span>}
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
