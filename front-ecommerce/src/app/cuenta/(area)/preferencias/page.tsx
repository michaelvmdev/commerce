import type { Metadata } from 'next';
import { PreferencesForm } from '@/features/account/components/preferences-form';
import { shopFetch } from '@/lib/server/shop';
import { type ConsentResponseDto, type PreferencesDto } from '@/generated/store/model';

export const metadata: Metadata = { title: 'Preferencias', robots: { index: false } };

export default async function PreferencesPage() {
  const [consents, preferences] = await Promise.all([
    shopFetch<ConsentResponseDto[]>('/customers/me/consents', { auth: 'required' }),
    shopFetch<PreferencesDto>('/customers/me/notification-preferences', { auth: 'required' }),
  ]);
  const topics = Object.fromEntries(
    Object.entries(preferences.topics).map(([topic, value]) => [topic, value === true]),
  );
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Preferencias</h1>
      <PreferencesForm consents={consents} topics={topics} />
    </div>
  );
}
