import type { Metadata } from 'next';
import Link from 'next/link';
import { Pagination } from '@/components/pagination';
import { FULFILLMENT_LABELS, ORDER_STATUS_LABELS } from '@/features/orders/orders';
import { formatDate, formatMoney } from '@/lib/format';
import { pageParam } from '@/lib/search-params';
import { shopFetch } from '@/lib/server/shop';
import { type OrderListResponseDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Mis pedidos', robots: { index: false } };

export default async function OrdersPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const page = pageParam(await searchParams);
  const list = await shopFetch<OrderListResponseDto>(`/store/orders?page=${page}&pageSize=10`, {
    auth: 'required',
  });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Mis pedidos</h1>
      {list.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Aún no tienes pedidos.{' '}
          <Link href="/productos" className="underline">
            Ver productos
          </Link>
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {list.items.map((order) => (
            <li key={order.id}>
              <Link
                href={`/cuenta/pedidos/${order.id}`}
                className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm hover:bg-muted/50"
              >
                <span>
                  <span className="block font-medium">Pedido N.º {order.number}</span>
                  <span className="text-muted-foreground">
                    {formatDate(order.placedAt)} · {order.itemCount}{' '}
                    {order.itemCount === 1 ? 'producto' : 'productos'}
                  </span>
                </span>
                <span className="text-right">
                  <span className="block font-medium">{formatMoney(order.totalCents)}</span>
                  <span className="text-xs text-muted-foreground">
                    {order.status === 'confirmed'
                      ? (FULFILLMENT_LABELS[order.fulfillmentStatus] ?? order.fulfillmentStatus)
                      : ORDER_STATUS_LABELS[order.status]}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={list.page}
        pageSize={list.pageSize}
        total={list.total}
        hrefFor={(target) => `/cuenta/pedidos?pagina=${target}`}
      />
    </div>
  );
}
