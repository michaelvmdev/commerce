import type { Metadata } from 'next';
import { PromotionDetail } from '@/features/promotions/components/promotion-summary';
import { promotionHref, storePromotion } from '@/features/promotions/promotions';

type Props = { readonly params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const promotion = await storePromotion((await params).id);
  return {
    title: promotion.name,
    description: `${promotion.benefit}. ${promotion.description ?? 'Condiciones, vigencia y términos.'}`,
    alternates: { canonical: promotionHref(promotion.id) },
    // Una por cupón o ya terminada se consulta desde el carrito o un pedido, no se busca.
    robots: promotion.status === 'active' && promotion.trigger === 'automatic' ? undefined : { index: false },
  };
}

export default async function PromotionPage({ params }: Props) {
  return <PromotionDetail promotion={await storePromotion((await params).id)} />;
}
