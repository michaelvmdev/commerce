import type { Metadata } from 'next';
import Link from 'next/link';
import { cn } from '@commerce/ui/lib/utils';
import { Pagination } from '@/components/pagination';
import { STATUS_LABELS, type ApprovalStatus } from '@/features/approvals/labels';
import { RequestsTable } from '@/features/approvals/requests-table';
import type { RequestPageResponseDto } from '@/generated/erp/model';
import { hasPermission } from '@/lib/permissions';
import { type SearchParams, hrefWith, oneOf, pageParam, param } from '@/lib/search-params';
import { apiFetch, currentUser, withQuery } from '@/lib/server/backend';

export const metadata: Metadata = { title: 'Aprobaciones' };

const PAGE_SIZE = 20;
const SCOPES = ['to_decide', 'all', 'mine'] as const;
type Scope = (typeof SCOPES)[number];
const STATUSES = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
] as const satisfies readonly ApprovalStatus[];

const SCOPE_LABELS: Record<Scope, string> = {
  to_decide: 'Por decidir',
  all: 'Todas',
  mine: 'Mis solicitudes',
};
const EMPTY: Record<Scope, string> = {
  to_decide: 'No tienes solicitudes por decidir.',
  all: 'No hay solicitudes con estos filtros.',
  mine: 'No has pedido aprobaciones.',
};

export default async function ApprovalsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const user = await currentUser();
  const canDecide = hasPermission(user.permissions, 'erp:approvals.decide');
  const scopes = SCOPES.filter((scope) => canDecide || scope === 'mine');
  const scope = oneOf(param(params, 'scope'), scopes) ?? scopes[0] ?? 'mine';
  const status = scope === 'to_decide' ? undefined : oneOf(param(params, 'status'), STATUSES);
  const page = pageParam(params);

  const result = await apiFetch<RequestPageResponseDto>(
    'erp',
    withQuery(scope === 'mine' ? '/approvals/mine' : '/approvals/requests', {
      ...(scope === 'mine' ? {} : { scope }),
      status,
      page,
      pageSize: PAGE_SIZE,
    }),
  );
  const href = (next: Partial<{ scope: Scope; status: string; page: number }>) =>
    hrefWith('/aprobaciones', { scope, status, ...next });

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Aprobaciones</h1>
        <p className="text-muted-foreground">Nadie decide lo que pidió; cada nivel lo decide otra persona.</p>
      </div>
      <nav className="flex flex-wrap gap-2 border-b" aria-label="Bandejas">
        {scopes.map((item) => (
          <Link
            key={item}
            href={hrefWith('/aprobaciones', { scope: item })}
            aria-current={item === scope ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm',
              item === scope ? 'border-primary font-medium' : 'border-transparent text-muted-foreground',
            )}
          >
            {SCOPE_LABELS[item]}
          </Link>
        ))}
      </nav>
      {scope !== 'to_decide' && (
        <div className="flex flex-wrap gap-2 text-sm">
          <Link
            href={href({ status: undefined, page: undefined })}
            className={cn('rounded-full border px-3 py-1', status === undefined && 'bg-accent font-medium')}
          >
            Todos los estados
          </Link>
          {STATUSES.map((item) => (
            <Link
              key={item}
              href={href({ status: item, page: undefined })}
              className={cn('rounded-full border px-3 py-1', status === item && 'bg-accent font-medium')}
            >
              {STATUS_LABELS[item]}
            </Link>
          ))}
        </div>
      )}
      <RequestsTable items={result.items} empty={EMPTY[scope]} />
      <Pagination
        page={result.page}
        pageSize={result.pageSize}
        total={result.total}
        href={(next) => href({ page: next })}
      />
    </div>
  );
}
