import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { searchProducts, storeCategories } from '@/features/catalog/catalog';
import { Breadcrumbs } from '@/features/catalog/components/breadcrumbs';
import { CatalogListing } from '@/features/catalog/components/catalog-listing';
import { breadcrumbJsonLd, jsonLdScript } from '@/features/catalog/json-ld';
import { categoryTrail } from '@/features/catalog/presentation';
import { parseCatalogFilters } from '@/features/catalog/query';
import { type CategoryView } from '@/features/catalog/types';
import { ApiError } from '@/lib/api/problem';
import { Markdown, plainText } from '@/lib/markdown';
import { type SearchParams } from '@/lib/search-params';
import { serverEnv } from '@/lib/server/env';

type Props = { readonly params: Promise<{ slug: string }>; readonly searchParams: Promise<SearchParams> };

async function categoryOf(slug: string): Promise<{ category: CategoryView; all: readonly CategoryView[] }> {
  const all = await storeCategories();
  const category = all.find((item) => item.slug === slug);
  if (category === undefined) notFound();
  return { category, all };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category } = await categoryOf((await params).slug);
  return {
    title: category.seoTitle ?? category.name,
    description:
      category.seoDescription ??
      (category.description === null ? undefined : plainText(category.description)),
    alternates: { canonical: `/categorias/${category.slug}` },
  };
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const { category, all } = await categoryOf(slug);
  const filters = parseCatalogFilters(await searchParams);
  const result = await searchProducts(filters, slug).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });
  const trail = categoryTrail(all, category);
  const children = all
    .filter((item) => item.parentId === category.id)
    .toSorted((a, b) => a.sortOrder - b.sortOrder);
  const path = `/categorias/${slug}`;
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdScript(
            breadcrumbJsonLd(
              trail.map((item) => ({ name: item.name, path: `/categorias/${item.slug}` })),
              serverEnv().SITE_URL,
            ),
          ),
        }}
      />
      <Breadcrumbs items={trail.map((item) => ({ name: item.name, href: `/categorias/${item.slug}` }))} />
      <h1 className="mb-2 text-2xl font-semibold">{category.name}</h1>
      {category.description !== null && (
        <Markdown source={category.description} className="mb-4 max-w-3xl text-muted-foreground" />
      )}
      {children.length > 0 && (
        <nav aria-label="Subcategorías" className="mb-6 flex flex-wrap gap-2">
          {children.map((child) => (
            <Link
              key={child.id}
              href={`/categorias/${child.slug}`}
              className="rounded-full border px-3 py-1 text-sm hover:bg-accent"
            >
              {child.name}
            </Link>
          ))}
        </nav>
      )}
      <CatalogListing path={path} filters={filters} result={result} />
    </>
  );
}
