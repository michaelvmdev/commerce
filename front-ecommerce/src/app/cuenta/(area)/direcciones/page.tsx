import type { Metadata } from 'next';
import { AddressBook } from '@/features/account/components/address-book';
import { shopFetch } from '@/lib/server/shop';
import { type AddressResponseDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Direcciones', robots: { index: false } };

export default async function AddressesPage() {
  const addresses = await shopFetch<AddressResponseDto[]>('/customers/me/addresses', { auth: 'required' });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Direcciones</h1>
      <AddressBook addresses={addresses} />
    </div>
  );
}
