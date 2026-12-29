import type { Metadata } from 'next';
import { AlertList } from '@/features/account/components/alert-list';
import { shopFetch } from '@/lib/server/shop';
import { type AlertDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Avisos de productos', robots: { index: false } };

export default async function AlertsPage() {
  const alerts = await shopFetch<AlertDto[]>('/customers/me/product-alerts', { auth: 'required' });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Avisos de productos</h1>
      <AlertList alerts={alerts} />
    </div>
  );
}
