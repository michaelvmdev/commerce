'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { formatDate, formatMoney } from '@/lib/format';
import { type AlertDto } from '@/generated/store/model';
import { deleteProductAlert } from '../account-actions';

const ROUTE_KIND: Record<string, string> = { back_in_stock: 'back-in-stock', price_drop: 'price-drop' };

export function AlertList({ alerts }: { readonly alerts: readonly AlertDto[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (alerts.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        No tienes avisos. Pídelos desde la ficha de un producto.
      </p>
    );
  return (
    <ul className="divide-y rounded-lg border">
      {alerts.map((alert) => (
        <li key={alert.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <div>
            <Link
              href={`/productos/${alert.slug}?variante=${alert.variantId}`}
              className="font-medium hover:underline"
            >
              {alert.productTitle}
            </Link>
            {alert.details && <span className="text-muted-foreground"> · {alert.details}</span>}
            <p className="text-xs text-muted-foreground">
              {alert.kind === 'back_in_stock'
                ? 'Cuando vuelva a haber stock'
                : alert.thresholdCents !== null
                  ? `Cuando baje de ${formatMoney(alert.thresholdCents)}`
                  : 'Cuando baje de precio'}
              {alert.notifiedAt ? ` · avisado el ${formatDate(alert.notifiedAt)}` : ''}
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await deleteProductAlert(ROUTE_KIND[alert.kind] ?? alert.kind, alert.id);
                if (!result.ok) {
                  toast.error(result.message);
                  return;
                }
                toast.success('Aviso quitado');
                router.refresh();
              })
            }
          >
            Quitar
          </Button>
        </li>
      ))}
    </ul>
  );
}
