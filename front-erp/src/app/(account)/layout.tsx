import { type ReactNode } from 'react';
import { Button } from '@commerce/ui/components/button';
import { logoutAction } from '@/features/auth/actions';
import { currentUser } from '@/lib/server/backend';

/** Cuenta propia: también para quien aún tiene pasos pendientes (sin el menú del backoffice). */
export default async function AccountLayout({ children }: { readonly children: ReactNode }) {
  const user = await currentUser();
  return (
    <div className="min-h-screen bg-muted/40">
      <header className="flex items-center justify-between border-b bg-background px-6 py-3">
        <span className="font-semibold">Backoffice</span>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-muted-foreground">{user.email}</span>
          <form action={logoutAction}>
            <Button type="submit" variant="ghost" size="sm">
              Cerrar sesión
            </Button>
          </form>
        </div>
      </header>
      <main className="flex justify-center p-4 pt-10">{children}</main>
    </div>
  );
}
