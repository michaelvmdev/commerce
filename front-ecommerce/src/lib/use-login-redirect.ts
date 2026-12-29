'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';

/** Lleva al login y vuelve a la página actual (para acciones que exigen cuenta). */
export function useLoginRedirect(hash = ''): () => void {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  return useCallback(() => {
    const next = `${pathname}${search === '' ? '' : `?${search}`}${hash}`;
    router.push(`/ingresar?next=${encodeURIComponent(next)}`);
  }, [router, pathname, search, hash]);
}
