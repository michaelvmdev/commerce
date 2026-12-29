import Image from 'next/image';
import Link from 'next/link';
import { latestProducts, storeCategories } from '@/features/catalog/catalog';
import { ProductGrid } from '@/features/catalog/components/product-card';
import { categoryTree } from '@/features/catalog/presentation';
import { storeBanners, storeName, storeSettings } from '@/features/content/content';
import { type StoreBanner } from '@/features/content/types';
import { ApiError } from '@/lib/api/problem';
import { mediaUrl } from '@/lib/media';

function Banner({ banner, priority }: { readonly banner: StoreBanner; readonly priority: boolean }) {
  const src = mediaUrl(banner.imageUrl);
  if (src === null) return null;
  const image = (
    <span className="relative block aspect-[21/9] overflow-hidden rounded-lg bg-muted sm:aspect-[3/1]">
      <Image src={src} alt={banner.altText} fill priority={priority} sizes="100vw" className="object-cover" />
    </span>
  );
  return banner.linkUrl === null ? image : <Link href={banner.linkUrl}>{image}</Link>;
}

export default async function HomePage() {
  const [settings, banners, categories, latest] = await Promise.all([
    storeSettings(),
    storeBanners('home_hero'),
    storeCategories(),
    latestProducts(8).catch((error: unknown) => {
      if (error instanceof ApiError) return null;
      throw error;
    }),
  ]);
  const roots = categoryTree(categories);
  return (
    <div className="space-y-12">
      <h1 className="sr-only">{storeName(settings)}</h1>
      {banners.length > 0 ? (
        <section aria-label="Destacados" className="grid gap-4">
          {banners.slice(0, 3).map((banner, index) => (
            <Banner key={banner.id} banner={banner} priority={index === 0} />
          ))}
        </section>
      ) : (
        <section className="rounded-lg bg-muted px-6 py-12 text-center">
          <p className="text-3xl font-semibold">{storeName(settings)}</p>
          {settings.store_profile?.tagline && (
            <p className="mt-2 text-muted-foreground">{settings.store_profile.tagline}</p>
          )}
          <Link
            href="/productos"
            className="mt-6 inline-block rounded-md bg-primary px-5 py-2.5 font-medium text-primary-foreground"
          >
            Ver productos
          </Link>
        </section>
      )}

      {roots.length > 0 && (
        <section aria-labelledby="categorias">
          <h2 id="categorias" className="mb-4 text-xl font-semibold">
            Categorías
          </h2>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {roots.map((category) => (
              <li key={category.id}>
                <Link
                  href={`/categorias/${category.slug}`}
                  className="flex h-20 items-center justify-center rounded-lg border p-3 text-center font-medium hover:bg-accent"
                >
                  {category.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {latest !== null && latest.items.length > 0 && (
        <section aria-labelledby="novedades">
          <div className="mb-4 flex items-baseline justify-between">
            <h2 id="novedades" className="text-xl font-semibold">
              Novedades
            </h2>
            <Link href="/productos?orden=newest" className="text-sm underline">
              Ver todo
            </Link>
          </div>
          <ProductGrid products={latest.items} />
        </section>
      )}
    </div>
  );
}
