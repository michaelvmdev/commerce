import type { Metadata } from 'next';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@commerce/ui/components/card';
import { LoginForm } from '@/features/auth/login-form';
import { safeNextPath } from '@/lib/server/session';

export const metadata: Metadata = { title: 'Ingresar' };

interface Props {
  readonly searchParams: Promise<{ readonly next?: string | string[] }>;
}

export default async function LoginPage({ searchParams }: Props) {
  const { next } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">Backoffice</CardTitle>
          <CardDescription>Ingresa con tu cuenta del personal.</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm next={safeNextPath(typeof next === 'string' ? next : undefined)} />
        </CardContent>
      </Card>
    </main>
  );
}
