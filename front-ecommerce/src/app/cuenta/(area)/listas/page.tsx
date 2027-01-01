import type { Metadata } from 'next';
import { WishlistOverview } from '@/features/wishlist/components/wishlist-overview';
import { myWishlists } from '@/features/wishlist/wishlist';

export const metadata: Metadata = { title: 'Listas de deseos', robots: { index: false } };

export default async function WishlistsPage() {
  const lists = await myWishlists();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Listas de deseos</h1>
        <p className="text-sm text-muted-foreground">
          Guarda productos para después, ordénalos en listas y compártelas con un enlace.
        </p>
      </div>
      <WishlistOverview lists={lists} />
    </div>
  );
}
