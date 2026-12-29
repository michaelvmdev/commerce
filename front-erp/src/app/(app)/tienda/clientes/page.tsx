import { notFound, redirect } from 'next/navigation';
import { customersTabs } from '@/features/store/customers/customers';
import { requirePermission } from '@/lib/server/guard';

/** Entrada de Clientes: la primera pestaña que la persona puede abrir. */
export default async function StoreCustomersPage() {
  const user = await requirePermission([
    'ecommerce:customers.data_requests',
    'ecommerce:customers.read',
    'ecommerce:loyalty.manage',
  ]);
  const [first] = customersTabs('requests', user.permissions);
  if (first === undefined) notFound();
  redirect(first.href);
}
