import type { Metadata } from 'next';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { notFound } from 'next/navigation';
import { ReturnForm } from '@/features/returns/components/return-form';
import { ApiError } from '@/lib/api/problem';
import { shopFetch } from '@/lib/server/shop';
import { type ReturnOptionsDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Devolver productos', robots: { index: false } };

export default async function ReturnPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  let options: ReturnOptionsDto;
  try {
    options = await shopFetch<ReturnOptionsDto>(`/store/orders/${id}/returns/options`, { auth: 'required' });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
  return (
    <div className="space-y-6">
      <div>
        <Link href={`/cuenta/pedidos/${id}`} className="text-sm underline">
          Volver al pedido
        </Link>
        <h1 className="text-2xl font-semibold">Devolver productos del pedido N.º {options.orderNumber}</h1>
        <p className="text-sm text-muted-foreground">
          Tienes {options.windowDays} días desde la entrega. Revisa nuestra{' '}
          <Link href="/legal/returns_policy" className="underline">
            política de cambios y devoluciones
          </Link>
          .
        </p>
      </div>
      <ReturnForm options={options} idempotencyKey={randomUUID()} />
    </div>
  );
}
