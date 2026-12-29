import type { Metadata } from 'next';
import { Pagination } from '@/components/pagination';
import { LoyaltyCoupons, RedeemOptions } from '@/features/loyalty/components/loyalty-panel';
import { ApiError } from '@/lib/api/problem';
import { formatDate } from '@/lib/format';
import { pageParam } from '@/lib/search-params';
import { shopFetch } from '@/lib/server/shop';
import { type MyLoyaltyDto, type TransactionListDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Mis puntos', robots: { index: false } };

const TYPE_LABELS: Record<string, string> = {
  earn: 'Compra',
  bonus: 'Bono',
  redeem: 'Canje',
  refund: 'Devolución de puntos',
  revert: 'Reversión por reembolso',
  expire: 'Vencimiento',
  adjust: 'Ajuste',
};

export default async function LoyaltyPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const page = pageParam(await searchParams);
  let loyalty: MyLoyaltyDto;
  try {
    loyalty = await shopFetch<MyLoyaltyDto>('/customers/me/loyalty', { auth: 'required' });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return <p className="text-sm text-muted-foreground">El programa de puntos aún no está disponible.</p>;
    }
    throw error;
  }
  const history = await shopFetch<TransactionListDto>(
    `/customers/me/loyalty/transactions?page=${page}&pageSize=20`,
    { auth: 'required' },
  );
  const program = loyalty.program;
  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{program.name}</h1>
        <p className="text-3xl font-semibold">
          {loyalty.spendable.toLocaleString('es-PE')}{' '}
          <span className="text-base font-normal">puntos para canjear</span>
        </p>
        {loyalty.pending.points > 0 && (
          <p className="text-sm text-muted-foreground">
            {loyalty.pending.points.toLocaleString('es-PE')} puntos más llegan cuando se cierren tus pedidos
            (pasado el plazo de devolución).
          </p>
        )}
        {loyalty.expiringSoon.map((item) => (
          <p key={item.expiresAt} className="text-sm text-amber-800">
            {item.points.toLocaleString('es-PE')} puntos vencen el {formatDate(item.expiresAt)}.
          </p>
        ))}
        <p className="text-sm text-muted-foreground">
          Ganas {program.pointsPerSol} punto(s) por cada S/ 1 pagado en productos.
          {program.expirationMonths !== null &&
            ` Los puntos vencen a los ${program.expirationMonths} meses.`}{' '}
          Los cupones valen {program.couponValidDays} días.
        </p>
      </header>
      {program.active && (
        <section className="space-y-3">
          <h2 className="font-semibold">Canjear</h2>
          <RedeemOptions options={program.options} />
        </section>
      )}
      <section className="space-y-3">
        <h2 className="font-semibold">Mis cupones</h2>
        <LoyaltyCoupons coupons={loyalty.coupons} />
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Movimientos</h2>
        {history.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin movimientos todavía.</p>
        ) : (
          <ul className="divide-y rounded-lg border text-sm">
            {history.items.map((item) => (
              <li key={item.id} className="flex justify-between gap-2 p-3">
                <span>
                  {TYPE_LABELS[item.type] ?? item.type}
                  {item.orderNumber && ` · pedido ${item.orderNumber}`}
                  {item.couponCode && ` · ${item.couponCode}`}
                  <span className="block text-xs text-muted-foreground">{formatDate(item.createdAt)}</span>
                </span>
                <span className={item.points < 0 ? 'text-destructive' : 'text-emerald-700'}>
                  {item.points > 0 ? '+' : ''}
                  {item.points.toLocaleString('es-PE')}
                </span>
              </li>
            ))}
          </ul>
        )}
        <Pagination
          page={history.page}
          pageSize={history.pageSize}
          total={history.total}
          hrefFor={(target) => `/cuenta/puntos?pagina=${target}`}
        />
      </section>
    </div>
  );
}
