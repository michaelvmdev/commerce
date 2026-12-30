import type { Metadata } from 'next';
import Link from 'next/link';
import { PromotionCard } from '@/features/promotions/components/promotion-summary';
import { storePromotions } from '@/features/promotions/promotions';

export const metadata: Metadata = {
  title: 'Promociones',
  description: 'Promociones vigentes de la tienda con su duración, stock y términos y condiciones.',
  alternates: { canonical: '/promociones' },
};

export default async function PromotionsPage() {
  const promotions = await storePromotions();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Promociones</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Se aplican solas en el carrito cuando tu compra cumple las condiciones. Los precios incluyen IGV.
        </p>
      </div>
      {promotions.length === 0 ? (
        <p className="rounded-lg border p-6 text-sm">
          Hoy no tenemos promociones vigentes.{' '}
          <Link href="/productos" className="underline">
            Ver productos
          </Link>
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {promotions.map((promotion) => (
            <li key={promotion.id}>
              <PromotionCard promotion={promotion} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
