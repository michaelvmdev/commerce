'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { type WishlistSummaryDto } from '@/generated/store/model';
import { mediaUrl } from '@/lib/media';
import { createWishlist } from '../actions';
import { itemCountLabel } from '../schema';

/** Las listas del cliente como tarjetas y el formulario para crear otra (hasta 10). */
export function WishlistOverview({ lists }: { readonly lists: readonly WishlistSummaryDto[] }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [pending, startTransition] = useTransition();

  return (
    <div className="space-y-6">
      {lists.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Aún no guardas productos. Toca el corazón en la ficha de un producto para guardarlo en «Mi lista».
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {lists.map((list) => (
            <li key={list.id}>
              <Link
                href={`/cuenta/listas/${list.id}`}
                className="block rounded-lg border p-4 transition hover:bg-muted/50"
              >
                <div className="mb-3 grid grid-cols-4 gap-1">
                  {Array.from({ length: 4 }, (_, index) => {
                    const src = mediaUrl(list.previewImageUrls[index]);
                    return (
                      <div key={index} className="relative aspect-square overflow-hidden rounded bg-muted">
                        {src !== null && (
                          <Image src={src} alt="" fill sizes="80px" className="object-cover" />
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="font-medium">{list.name}</p>
                <p className="text-sm text-muted-foreground">
                  {itemCountLabel(list.itemCount)}
                  {list.isDefault ? ' · principal' : ''}
                  {list.shareToken !== null ? ' · compartida' : ''}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex max-w-md flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          startTransition(async () => {
            const result = await createWishlist(name);
            if (!result.ok) {
              toast.error(result.message);
              return;
            }
            setName('');
            toast.success('Lista creada');
            router.push(`/cuenta/listas/${result.data.wishlistId}`);
          });
        }}
      >
        <div className="min-w-48 flex-1">
          <label htmlFor="nueva-lista" className="mb-1 block text-sm font-medium">
            Nueva lista
          </label>
          <Input
            id="nueva-lista"
            value={name}
            maxLength={80}
            placeholder="Ej.: Regalos de Navidad"
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? 'Creando…' : 'Crear lista'}
        </Button>
      </form>
    </div>
  );
}
