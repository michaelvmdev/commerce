import Image from 'next/image';
import Link from 'next/link';
import { type PageBlock } from '@/features/content/types';
import { Markdown, safeHref } from '@/lib/markdown';
import { mediaUrl } from '@/lib/media';

/** Bloques de una página del backoffice: texto, imagen (con enlace opcional) y preguntas frecuentes. */
export function PageBlocks({ blocks }: { readonly blocks: readonly PageBlock[] }) {
  return (
    <div className="space-y-6">
      {blocks.map((block, index) => (
        <PageBlockView key={index} block={block} />
      ))}
    </div>
  );
}

function PageBlockView({ block }: { readonly block: PageBlock }) {
  switch (block.type) {
    case 'text':
      return <Markdown source={block.markdown} />;
    case 'image': {
      const src = mediaUrl(block.url);
      if (src === null) return null;
      const image = (
        <Image
          src={src}
          alt={block.alt}
          width={1200}
          height={675}
          sizes="(min-width: 768px) 768px, 100vw"
          className="h-auto w-full rounded-md"
        />
      );
      const href = block.linkUrl === null ? null : safeHref(block.linkUrl);
      return (
        <figure>
          {href === null ? image : <Link href={href}>{image}</Link>}
          {block.caption !== null && (
            <figcaption className="mt-2 text-sm text-muted-foreground">{block.caption}</figcaption>
          )}
        </figure>
      );
    }
    case 'faq':
      return (
        <div className="divide-y rounded-md border">
          {block.items.map((item) => (
            <details key={item.question} className="group p-4">
              <summary className="cursor-pointer font-medium">{item.question}</summary>
              <Markdown source={item.answer} className="mt-2 space-y-2 text-sm" />
            </details>
          ))}
        </div>
      );
  }
}
