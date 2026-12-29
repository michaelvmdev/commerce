'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { cn } from '@commerce/ui/lib/utils';
import { mediaUrl } from '@/lib/media';
import { type MediaView } from '../types';

export function ProductGallery({
  media,
  title,
}: {
  readonly media: readonly MediaView[];
  readonly title: string;
}) {
  const images = media.flatMap((item) => {
    const src = mediaUrl(item.url);
    return src === null ? [] : [{ ...item, src }];
  });
  const [index, setIndex] = useState(0);
  const first = images[0]?.id;
  // Otra variante: vuelve a su primera imagen.
  useEffect(() => setIndex(0), [first]);
  const current = images[Math.min(index, images.length - 1)];
  if (current === undefined) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-lg bg-muted text-muted-foreground">
        Sin imagen
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="relative aspect-square overflow-hidden rounded-lg bg-muted">
        <Image
          src={current.src}
          alt={current.altText || title}
          fill
          priority
          sizes="(min-width: 1024px) 50vw, 100vw"
          className="object-contain"
        />
      </div>
      {images.length > 1 && (
        <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Imágenes del producto">
          {images.map((image, position) => (
            <li key={image.id}>
              <button
                type="button"
                onClick={() => setIndex(position)}
                aria-label={`Ver imagen ${position + 1}: ${image.altText}`}
                aria-current={position === index}
                className={cn(
                  'relative block size-16 overflow-hidden rounded-md border-2 bg-muted',
                  position === index ? 'border-primary' : 'border-transparent',
                )}
              >
                <Image src={image.src} alt="" fill sizes="64px" className="object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
