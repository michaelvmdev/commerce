import type { Metadata } from 'next';
import { WishlistItems } from '@/features/wishlist/components/wishlist-items';
import { sharedWishlist } from '@/features/wishlist/wishlist';

// El enlace es privado de quien lo comparte: no se indexa ni se guarda en caché.
export const metadata: Metadata = {
  title: 'Lista de deseos compartida',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

export default async function SharedWishlistPage({
  params,
}: {
  readonly params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const list = await sharedWishlist(token);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <p className="text-sm text-muted-foreground">Lista de deseos compartida</p>
        <h1 className="text-2xl font-semibold">{list.name}</h1>
        <p className="text-sm text-muted-foreground">Los precios incluyen IGV.</p>
      </div>
      <WishlistItems items={list.items} owner={null} />
    </div>
  );
}
