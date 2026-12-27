import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@commerce/ui/components/card';
import { TotpEnrollment } from '@/features/auth/totp-enrollment';
import { currentUser } from '@/lib/server/backend';

export const metadata: Metadata = { title: 'Verificación en dos pasos' };

export default async function TotpPage() {
  const user = await currentUser();
  // Los pasos pendientes van en orden: primero la contraseña temporal.
  if (user.pending.includes('password_change')) redirect('/cuenta/contrasena');
  const required = user.pending.includes('totp_enrollment');
  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>Verificación en dos pasos (2FA)</CardTitle>
        <CardDescription>
          Además de la contraseña, se pedirá un código de tu celular al ingresar.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {user.totpEnabled ? (
          <Alert variant="success">
            <AlertDescription>El 2FA ya está activo en tu cuenta.</AlertDescription>
          </Alert>
        ) : (
          <>
            {required && (
              <Alert variant="warning">
                <AlertDescription>Tu rol exige el 2FA: actívalo para continuar.</AlertDescription>
              </Alert>
            )}
            <TotpEnrollment />
          </>
        )}
        {!required && (
          <Link href="/" className="text-center text-sm text-muted-foreground hover:underline">
            Volver al inicio
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
