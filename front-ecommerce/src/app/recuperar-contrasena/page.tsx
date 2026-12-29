import type { Metadata } from 'next';
import { ForgotPasswordForm } from '@/features/account/components/auth-forms';

export const metadata: Metadata = { title: 'Recuperar contraseña', robots: { index: false } };

export default function ForgotPasswordPage() {
  return (
    <div className="mx-auto max-w-sm space-y-6 py-6">
      <h1 className="text-2xl font-semibold">Recuperar contraseña</h1>
      <p className="text-sm text-muted-foreground">
        Escribe el correo de tu cuenta y te enviaremos un enlace para crear una contraseña nueva.
      </p>
      <ForgotPasswordForm />
    </div>
  );
}
