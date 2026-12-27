import { redirect } from 'next/navigation';
import { type ReactNode } from 'react';
import { MobileNav } from '@/features/shell/mobile-nav';
import { SidebarNav } from '@/features/shell/sidebar-nav';
import { UserMenu } from '@/features/shell/user-menu';
import { currentUser } from '@/lib/server/backend';
import { navigationFor } from '@/lib/navigation';
import { pendingStepPath } from '@/lib/server/session';

export default async function AppLayout({ children }: { readonly children: ReactNode }) {
  const user = await currentUser();
  const pendingPath = pendingStepPath(user.pending);
  if (pendingPath !== null) redirect(pendingPath);
  const groups = navigationFor(user.permissions);

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-60 shrink-0 border-r bg-sidebar p-4 md:block">
        <p className="mb-6 px-3 text-lg font-semibold">Backoffice</p>
        <SidebarNav groups={groups} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between gap-2 border-b px-4">
          <MobileNav groups={groups} />
          <div className="ml-auto">
            <UserMenu
              fullName={user.fullName}
              email={user.email}
              roles={user.roles}
              totpEnabled={user.totpEnabled}
            />
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}
