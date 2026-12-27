import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@commerce/ui/components/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@commerce/ui/components/card';
import { DecisionForm } from '@/features/approvals/decision-form';
import {
  STATUS_LABELS,
  STATUS_VARIANTS,
  SYSTEM_LABELS,
  documentTypeLabel,
} from '@/features/approvals/labels';
import { WithdrawButton } from '@/features/approvals/withdraw-button';
import type { RequestDetailResponseDto } from '@/generated/erp/model';
import { ApiError } from '@/lib/api/problem';
import { formatDateTime, formatMoney, formatPercent } from '@/lib/format';
import { apiFetch, currentUser } from '@/lib/server/backend';

export const metadata: Metadata = { title: 'Solicitud de aprobación' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function load(id: string): Promise<RequestDetailResponseDto> {
  if (!UUID.test(id)) notFound();
  try {
    return await apiFetch<RequestDetailResponseDto>('erp', `/approvals/requests/${id}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) notFound();
    throw error;
  }
}

export default async function ApprovalPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const { id } = await params;
  const [request, user] = await Promise.all([load(id), currentUser()]);
  const canWithdraw =
    request.status === 'pending' && request.system === 'erp' && request.requestedBy.userId === user.id;

  return (
    <div className="grid max-w-4xl gap-4">
      <Link href="/aprobaciones" className="text-sm text-muted-foreground hover:underline">
        ← Aprobaciones
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{request.title}</h1>
          <p className="text-muted-foreground">
            {documentTypeLabel(request.documentType)} · {SYSTEM_LABELS[request.system]}
          </p>
        </div>
        <Badge variant={STATUS_VARIANTS[request.status]} className="text-sm">
          {STATUS_LABELS[request.status]}
        </Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Resumen</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {request.amountCents !== null && (
              <div>
                <dt className="text-sm text-muted-foreground">Monto</dt>
                <dd className="font-medium tabular-nums">
                  {formatMoney(request.amountCents, request.currency ?? 'PEN')}
                </dd>
              </div>
            )}
            {request.discountPercent !== null && (
              <div>
                <dt className="text-sm text-muted-foreground">Descuento</dt>
                <dd className="font-medium">{formatPercent(request.discountPercent)}</dd>
              </div>
            )}
            <div>
              <dt className="text-sm text-muted-foreground">Pedida por</dt>
              <dd>
                {request.requestedBy.name} · {formatDateTime(request.requestedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Política</dt>
              <dd>{request.automatic ? 'Ninguna (aprobada sola)' : (request.policy?.name ?? '—')}</dd>
            </div>
            {request.summary.map((line) => (
              <div key={line.label}>
                <dt className="text-sm text-muted-foreground">{line.label}</dt>
                <dd>{line.value}</dd>
              </div>
            ))}
            {request.cancelReason !== null && (
              <div className="sm:col-span-2">
                <dt className="text-sm text-muted-foreground">Motivo del retiro</dt>
                <dd>{request.cancelReason}</dd>
              </div>
            )}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Niveles</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-3">
            {request.levels.map((level) => {
              const decision = request.decisions.find((item) => item.level === level.level);
              const current = request.status === 'pending' && level.level === request.currentLevel;
              return (
                <li key={level.level} className="grid gap-1 rounded-md border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      Nivel {level.level}: {level.roles.join(' o ')}
                    </span>
                    {decision !== undefined ? (
                      <Badge variant={decision.decision === 'approved' ? 'success' : 'destructive'}>
                        {decision.decision === 'approved' ? 'Aprobado' : 'Rechazado'}
                      </Badge>
                    ) : current ? (
                      <Badge variant="warning">Esperando</Badge>
                    ) : null}
                  </div>
                  {decision !== undefined && (
                    <p className="text-sm text-muted-foreground">
                      {decision.decidedBy.name} · {formatDateTime(decision.decidedAt)}
                      {decision.comment !== null && (
                        <span className="block text-foreground">«{decision.comment}»</span>
                      )}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>

      {request.canDecide && (
        <Card>
          <CardHeader>
            <CardTitle>Tu decisión (nivel {request.currentLevel})</CardTitle>
          </CardHeader>
          <CardContent>
            <DecisionForm
              requestId={request.id}
              version={request.version}
              requires2fa={request.requires2fa}
            />
          </CardContent>
        </Card>
      )}
      {canWithdraw && <WithdrawButton requestId={request.id} version={request.version} />}
    </div>
  );
}
