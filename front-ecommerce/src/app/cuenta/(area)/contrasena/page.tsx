import type { Metadata } from 'next';
import { ChangePasswordFormView } from '@/features/account/components/profile-forms';

export const metadata: Metadata = { title: 'Contraseña', robots: { index: false } };

export default function PasswordPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Contraseña</h1>
      <ChangePasswordFormView />
    </div>
  );
}
