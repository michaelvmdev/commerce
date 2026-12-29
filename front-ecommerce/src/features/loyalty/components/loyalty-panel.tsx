'use client';

import { Copy } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { formatDate, formatMoney } from '@/lib/format';
import { type CouponDto, type StoreRedemptionOptionDto } from '@/generated/store/model';
import { cancelLoyaltyCoupon, redeemPoints } from '../actions';

const COUPON_STATUS: Record<string, string> = {
  available: 'Disponible',
  reserved: 'En un pedido sin pagar',
  used: 'Usado',
  expired: 'Vencido',
  cancelled: 'Anulado',
};

export function RedeemOptions({ options }: { readonly options: readonly StoreRedemptionOptionDto[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <ul className="grid gap-3 sm:grid-cols-3">
      {options.map((option) => (
        <li key={option.points} className="space-y-2 rounded-lg border p-4 text-sm">
          <p className="text-lg font-semibold">{formatMoney(option.valueCents)}</p>
          <p className="text-muted-foreground">
            {option.points.toLocaleString('es-PE')} puntos
            {option.minimumSubtotalCents > 0 &&
              ` · compra mínima ${formatMoney(option.minimumSubtotalCents)}`}
          </p>
          <Button
            size="sm"
            className="w-full"
            disabled={pending || !option.affordable}
            onClick={() =>
              startTransition(async () => {
                const result = await redeemPoints(option.points);
                if (!result.ok) {
                  toast.error(result.message);
                  return;
                }
                toast.success(`Tu cupón ${result.data.code} está listo. Úsalo en el carrito.`);
                router.refresh();
              })
            }
          >
            {option.affordable ? 'Canjear' : 'Te faltan puntos'}
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function LoyaltyCoupons({ coupons }: { readonly coupons: readonly CouponDto[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (coupons.length === 0) return <p className="text-sm text-muted-foreground">Aún no canjeaste puntos.</p>;
  return (
    <ul className="divide-y rounded-lg border text-sm">
      {coupons.map((coupon) => (
        <li key={coupon.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
          <span>
            <span className="font-mono font-medium">{coupon.code}</span> · {formatMoney(coupon.valueCents)}
            <span className="block text-xs text-muted-foreground">
              {COUPON_STATUS[coupon.status] ?? coupon.status}
              {coupon.status === 'available' && ` · vence el ${formatDate(coupon.expiresAt)}`}
            </span>
          </span>
          {coupon.status === 'available' && (
            <span className="flex gap-1">
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Copiar el código ${coupon.code}`}
                onClick={() =>
                  void navigator.clipboard?.writeText(coupon.code).then(() => toast.success('Código copiado'))
                }
              >
                <Copy className="size-3.5" aria-hidden />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const result = await cancelLoyaltyCoupon(coupon.id);
                    if (!result.ok) {
                      toast.error(result.message);
                      return;
                    }
                    toast.success('Cupón anulado: tus puntos volvieron');
                    router.refresh();
                  })
                }
              >
                Anular
              </Button>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
