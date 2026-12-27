'use client';

import { Menu } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@commerce/ui/components/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@commerce/ui/components/sheet';
import { type NavGroup } from '@/lib/navigation';
import { SidebarNav } from './sidebar-nav';

export function MobileNav({ groups }: { readonly groups: readonly NavGroup[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="md:hidden" aria-label="Abrir el menú">
          <Menu />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 p-4">
        <SheetHeader className="p-0 pb-4">
          <SheetTitle>Backoffice</SheetTitle>
        </SheetHeader>
        <SidebarNav groups={groups} onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
