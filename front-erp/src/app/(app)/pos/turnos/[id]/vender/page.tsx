import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import type { Session } from '@/features/pos/pos';
import { SaleTerminal } from '@/features/pos/sale-terminal';
import { formatMoney } from '@/lib/format';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOr, loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Vender' };

export default async function SellPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:pos.sell');
  const { id } = await params;
  const session = await loadOrNotFound(() => apiFetch<Session>('erp', `/pos/sessions/${id}`));
  if (session === null) notFound();
  const policy = await loadOr(
    () => apiFetch<{ value: unknown }>('erp', '/settings/business_policy/pos_max_discount_percent'),
    null,
  );
  const maxDiscount = typeof policy?.value === 'number' ? policy.value : null;
  const usable = session.status === 'open' && session.cashierUserId === user.id;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Caja ${session.registerCode}`}
        description={`Turno ${session.number} · ${session.sales.count} ventas por ${formatMoney(session.sales.totalCents)}`}
        back={{ href: `/pos/turnos/${session.id}`, label: `Turno ${session.number}` }}
      />
      {usable ? (
        <SaleTerminal
          registerId={session.registerId}
          sessionId={session.id}
          maxDiscountPercent={maxDiscount}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {session.status === 'open'
            ? `Solo ${session.cashierName}, que abrió el turno, puede vender en él.`
            : 'El turno está cerrado.'}{' '}
          <Link href="/pos" className="underline-offset-4 hover:underline">
            Ver las cajas
          </Link>
        </p>
      )}
    </div>
  );
}
