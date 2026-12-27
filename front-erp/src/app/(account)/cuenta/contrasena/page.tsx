import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@commerce/ui/components/card';
import { PasswordForm } from '@/features/auth/password-form';
import { currentUser } from '@/lib/server/backend';

export const metadata: Metadata = { title: 'Cambiar contraseña' };

export default async function ChangePasswordPage() {
  const user = await currentUser();
  const required = user.pending.includes('password_change');
  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>Cambiar contraseña</CardTitle>
        <CardDescription>{user.fullName}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {required && (
          <Alert variant="warning">
            <AlertDescription>
              Tu contraseña es temporal: cámbiala para empezar a usar el backoffice.
            </AlertDescription>
          </Alert>
        )}
        <PasswordForm />
        {!required && (
          <Link href="/" className="text-center text-sm text-muted-foreground hover:underline">
            Volver al inicio
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
