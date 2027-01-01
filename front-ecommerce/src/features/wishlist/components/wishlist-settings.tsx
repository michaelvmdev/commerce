'use client';

import { Copy } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { type WishlistDetailDto } from '@/generated/store/model';
import { deleteWishlist, renameWishlist, shareWishlist, unshareWishlist } from '../actions';
import { sharedPath } from '../schema';

/** Nombre, enlace para compartir y borrar (la principal no se borra). */
export function WishlistSettings({ list }: { readonly list: WishlistDetailDto }) {
  const router = useRouter();
  const [name, setName] = useState(list.name);
  const [pending, startTransition] = useTransition();
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const link = list.shareToken === null ? null : `${origin}${sharedPath(list.shareToken)}`;

  function run(action: () => Promise<{ ok: boolean; message?: string }>, success: string, then?: () => void) {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(result.message ?? 'Ocurrió un error. Intenta de nuevo.');
        return;
      }
      toast.success(success);
      if (then === undefined) router.refresh();
      else then();
    });
  }

  return (
    <section className="space-y-4 rounded-lg border p-4" aria-labelledby="ajustes-lista">
      <h2 id="ajustes-lista" className="font-medium">
        Ajustes de la lista
      </h2>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => renameWishlist(list.id, name), 'Nombre guardado');
        }}
      >
        <div className="min-w-48 flex-1">
          <label htmlFor="nombre-lista" className="mb-1 block text-sm">
            Nombre
          </label>
          <Input
            id="nombre-lista"
            value={name}
            maxLength={80}
            required
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <Button type="submit" variant="outline" disabled={pending || name.trim() === list.name}>
          Guardar nombre
        </Button>
      </form>

      <div className="space-y-2">
        <p className="text-sm">
          {link === null
            ? 'Solo tú ves esta lista. Con un enlace, cualquiera que lo tenga podrá verla (sin tus datos).'
            : 'Cualquiera con este enlace puede ver la lista, sin tus datos:'}
        </p>
        {link !== null && (
          <div className="flex flex-wrap gap-2">
            <Input readOnly value={link} aria-label="Enlace de la lista" className="min-w-0 flex-1" />
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                void navigator.clipboard.writeText(link).then(
                  () => toast.success('Enlace copiado'),
                  () => toast.error('No se pudo copiar el enlace.'),
                )
              }
            >
              <Copy className="size-4" aria-hidden /> Copiar
            </Button>
          </div>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() =>
            link === null
              ? run(() => shareWishlist(list.id), 'Enlace creado')
              : run(() => unshareWishlist(list.id), 'La lista ya no se comparte')
          }
        >
          {link === null ? 'Crear enlace para compartir' : 'Dejar de compartir'}
        </Button>
      </div>

      {!list.isDefault && (
        <Button
          type="button"
          variant="ghost"
          className="text-destructive"
          disabled={pending}
          onClick={() => {
            if (!window.confirm(`¿Borrar la lista «${list.name}» con sus productos?`)) return;
            run(
              () => deleteWishlist(list.id),
              'Lista borrada',
              () => router.push('/cuenta/listas'),
            );
          }}
        >
          Borrar lista
        </Button>
      )}
    </section>
  );
}
