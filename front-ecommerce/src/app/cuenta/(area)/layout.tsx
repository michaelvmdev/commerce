import { LogOut } from 'lucide-react';
import { Button } from '@commerce/ui/components/button';
import { signOut } from '@/features/account/auth-actions';
import { AccountNav } from '@/features/account/components/account-nav';
import { requireCustomer } from '@/lib/server/shop';

export default async function AccountLayout({ children }: { readonly children: React.ReactNode }) {
  const customer = await requireCustomer('/cuenta');
  return (
    <div className="grid gap-6 md:grid-cols-[14rem_1fr]">
      <aside className="min-w-0 space-y-4">
        <div>
          <p className="text-sm text-muted-foreground">Hola,</p>
          <p className="font-semibold">{customer.firstName}</p>
        </div>
        <AccountNav />
        <form action={signOut}>
          <Button type="submit" variant="ghost" size="sm">
            <LogOut className="size-4" aria-hidden /> Cerrar sesión
          </Button>
        </form>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
