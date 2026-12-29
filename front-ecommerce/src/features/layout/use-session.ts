'use client';

import { useEffect, useState } from 'react';

export const CART_CHANGED_EVENT = 'shop:cart-changed';

/** Avisa al encabezado (y a quien use `useSession`) que el carrito o la sesión cambiaron. */
export function notifyCartChanged(): void {
  window.dispatchEvent(new Event(CART_CHANGED_EVENT));
}

export interface SessionSummary {
  readonly signedIn: boolean;
  readonly firstName: string | null;
  readonly cartCount: number;
}

let pending: Promise<SessionSummary | null> | null = null;

function load(): Promise<SessionSummary | null> {
  pending ??= fetch('/api/session', { cache: 'no-store' })
    .then((response) => (response.ok ? (response.json() as Promise<SessionSummary>) : null))
    .catch(() => null)
    .finally(() => {
      // Las llamadas simultáneas comparten la respuesta; la siguiente vuelve a preguntar.
      setTimeout(() => {
        pending = null;
      }, 0);
    });
  return pending;
}

/**
 * Resumen de la sesión leído desde el navegador: las páginas del catálogo no leen cookies (así
 * quedan en caché) y lo que depende del cliente se completa aquí.
 */
export function useSession(): SessionSummary | null {
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void load().then((value) => {
        if (active && value !== null) setSummary(value);
      });
    };
    refresh();
    window.addEventListener(CART_CHANGED_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener(CART_CHANGED_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return summary;
}
