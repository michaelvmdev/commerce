'use client';

import { Heart } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { cn } from '@commerce/ui/lib/utils';
import { useSession } from '@/features/layout/use-session';
import { addToWishlist, removeFromWishlist, wishlistState } from '../actions';
import { savedIn } from '../schema';

/** Corazón de la ficha: guarda la variante en «Mi lista» o la quita de la lista donde está. */
export function WishlistButton({ variantId }: { readonly variantId: string }) {
  const router = useRouter();
  const session = useSession();
  const signedIn = session?.signedIn === true;
  const [listId, setListId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    void wishlistState([variantId]).then((result) => {
      if (active && result.ok) setListId(savedIn(result.data, variantId));
    });
    return () => {
      active = false;
    };
  }, [signedIn, variantId]);

  const saved = listId !== null;

  function toggle() {
    if (!signedIn) {
      const next = `${window.location.pathname}${window.location.search}`;
      router.push(`/ingresar?next=${encodeURIComponent(next)}`);
      return;
    }
    startTransition(async () => {
      if (listId !== null) {
        const removed = await removeFromWishlist(listId, variantId);
        if (!removed.ok) {
          toast.error(removed.message);
          return;
        }
        setListId(null);
        toast.success('Quitado de tu lista');
        return;
      }
      const added = await addToWishlist(variantId);
      if (!added.ok) {
        toast.error(added.message);
        return;
      }
      setListId(added.data.wishlistId);
      toast.success('Guardado en tu lista de deseos', {
        action: {
          label: 'Ver lista',
          onClick: () => router.push(`/cuenta/listas/${added.data.wishlistId}`),
        },
      });
    });
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      onClick={toggle}
      disabled={pending}
      aria-pressed={saved}
      aria-label={saved ? 'Quitar de mi lista de deseos' : 'Guardar en mi lista de deseos'}
    >
      <Heart className={cn('size-5', saved && 'fill-current text-destructive')} aria-hidden />
      <span className="sm:not-sr-only sr-only">{saved ? 'Guardado' : 'Guardar'}</span>
    </Button>
  );
}
