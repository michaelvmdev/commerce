import type { Metadata } from 'next';
import { faqJsonLd, storePage } from '@/features/content/content';
import { PageBlocks } from '@/features/content/components/page-blocks';
import { jsonLdScript } from '@/features/catalog/json-ld';

type Props = { readonly params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await storePage((await params).slug);
  return {
    title: page.seo.title,
    description: page.seo.description ?? undefined,
    alternates: { canonical: `/paginas/${page.slug}` },
  };
}

export default async function ContentPage({ params }: Props) {
  const page = await storePage((await params).slug);
  const faq = faqJsonLd(page.blocks);
  return (
    <article className="mx-auto max-w-3xl">
      {faq !== null && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(faq) }} />
      )}
      <h1 className="mb-6 text-2xl font-semibold">{page.title}</h1>
      <PageBlocks blocks={page.blocks} />
    </article>
  );
}
