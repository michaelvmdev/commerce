'use client';

import {
  BadgePercent,
  Bell,
  BookOpen,
  Building2,
  ChartColumn,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  FileInput,
  FileText,
  Gift,
  Globe,
  HandCoins,
  House,
  Landmark,
  LifeBuoy,
  type LucideIcon,
  Mail,
  MessageSquareWarning,
  Package,
  Receipt,
  Settings,
  Ship,
  ShoppingBag,
  ShoppingCart,
  Star,
  Store,
  Truck,
  Undo2,
  Upload,
  UserRound,
  Users,
  Wallet,
  Warehouse,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@commerce/ui/lib/utils';
import { type NavGroup, type NavIcon, activeHref } from '@/lib/navigation';

const ICONS: Record<NavIcon, LucideIcon> = {
  home: House,
  approvals: CheckCircle2,
  products: Package,
  complaints: MessageSquareWarning,
  store: Store,
  orders: ShoppingCart,
  shipping: Truck,
  billing: Receipt,
  returns: Undo2,
  inventory: Warehouse,
  purchasing: ShoppingBag,
  payables: FileInput,
  treasury: Landmark,
  receivables: HandCoins,
  accounting: BookOpen,
  reports: ChartColumn,
  settings: Settings,
  users: Users,
  promotions: BadgePercent,
  content: FileText,
  customers: UserRound,
  reviews: Star,
  marketing: Mail,
  support: LifeBuoy,
  marketplaces: Globe,
  pos: CreditCard,
  customs: Ship,
  imports: Upload,
  payments: Wallet,
  loyalty: Gift,
  notifications: Bell,
  surveys: ClipboardList,
  b2b: Building2,
};

export function SidebarNav({
  groups,
  onNavigate,
}: {
  readonly groups: readonly NavGroup[];
  readonly onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const current = activeHref(groups, pathname);
  return (
    <nav aria-label="Secciones" className="grid gap-6">
      {groups.map((group) => (
        <div key={group.label} className="grid gap-1">
          <p className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {group.label}
          </p>
          {group.items.map((item) => {
            const Icon = ICONS[item.icon];
            const active = item.href === current;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors hover:bg-sidebar-accent',
                  active && 'bg-sidebar-accent font-medium',
                )}
              >
                <Icon className="size-4" aria-hidden />
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
