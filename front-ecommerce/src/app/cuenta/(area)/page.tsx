import type { Metadata } from 'next';
import { EmailVerificationBanner, ProfileFormView } from '@/features/account/components/profile-forms';
import { requireCustomer } from '@/lib/server/shop';

export const metadata: Metadata = { title: 'Mis datos', robots: { index: false } };

export default async function ProfilePage() {
  const profile = await requireCustomer('/cuenta');
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Mis datos</h1>
      {!profile.emailVerified && <EmailVerificationBanner />}
      <p className="text-sm">
        Correo: <strong>{profile.email}</strong>
      </p>
      <ProfileFormView profile={profile} />
    </div>
  );
}
