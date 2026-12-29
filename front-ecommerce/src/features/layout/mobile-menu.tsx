'use client';

import { Menu } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@commerce/ui/components/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@commerce/ui/components/sheet';
import { type NavItem } from './nav';

export function MobileMenu({ items, title }: { readonly items: readonly NavItem[]; readonly title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="md:hidden" aria-label="Abrir el menú">
          <Menu className="size-5" aria-hidden />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <nav className="flex flex-col gap-1 px-4 pb-6">
          <Link
            href="/productos"
            className="rounded-md px-2 py-2 font-medium hover:bg-accent"
            onClick={() => setOpen(false)}
          >
            Todos los productos
          </Link>
          {items.map((item) => (
            <div key={item.label} className="flex flex-col">
              {item.href === null ? (
                <span className="px-2 py-2 font-medium">{item.label}</span>
              ) : (
                <Link
                  href={item.href}
                  className="rounded-md px-2 py-2 font-medium hover:bg-accent"
                  onClick={() => setOpen(false)}
                >
                  {item.label}
                </Link>
              )}
              {item.children.map((child) =>
                child.href === null ? null : (
                  <Link
                    key={child.label}
                    href={child.href}
                    className="rounded-md py-1.5 pr-2 pl-6 text-sm text-muted-foreground hover:bg-accent"
                    onClick={() => setOpen(false)}
                  >
                    {child.label}
                  </Link>
                ),
              )}
            </div>
          ))}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
