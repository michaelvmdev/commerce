import type { Metadata } from 'next';
import Link from 'next/link';
import { WishlistItems } from '@/features/wishlist/components/wishlist-items';
import { WishlistSettings } from '@/features/wishlist/components/wishlist-settings';
import { itemCountLabel } from '@/features/wishlist/schema';
import { myWishlist, myWishlists } from '@/features/wishlist/wishlist';

export const metadata: Metadata = { title: 'Lista de deseos', robots: { index: false } };

export default async function WishlistPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [list, lists] = await Promise.all([myWishlist(id), myWishlists()]);
  const otherLists = lists
    .filter((other) => other.id !== list.id)
    .map(({ id: listId, name }) => ({ id: listId, name }));
  return (
    <div className="space-y-6">
      <Link href="/cuenta/listas" className="text-sm underline">
        ← Mis listas
      </Link>
      <div>
        <h1 className="text-2xl font-semibold">{list.name}</h1>
        <p className="text-sm text-muted-foreground">
          {itemCountLabel(list.itemCount)}. Los precios incluyen IGV.
        </p>
      </div>
      <WishlistItems items={list.items} owner={{ wishlistId: list.id, otherLists }} />
      <WishlistSettings key={`${list.id}-${list.name}-${list.shareToken ?? ''}`} list={list} />
    </div>
  );
}
