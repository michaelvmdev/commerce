'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@commerce/ui/components/alert-dialog';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Button } from '@commerce/ui/components/button';
import { Label } from '@commerce/ui/components/label';
import { Textarea } from '@commerce/ui/components/textarea';
import {
  useApprovalRequestsControllerApprove,
  useApprovalRequestsControllerReject,
} from '@/generated/erp/approvals/approvals';
import { ApiError, messageOf } from '@/lib/api/problem';

type Decision = 'approve' | 'reject';

const COMMENT_MAX = 1000;

export function decisionError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'approvals.version_mismatch') {
    return 'Alguien cambió la solicitud mientras la revisabas. Recarga la página para ver lo último.';
  }
  return messageOf(error);
}

/**
 * Aprobar o rechazar el nivel pendiente, con la versión que se vio (concurrencia optimista).
 * Rechazar exige un comentario; ambas decisiones piden confirmación: no se deshacen.
 */
export function DecisionForm({
  requestId,
  version,
  requires2fa,
}: {
  readonly requestId: string;
  readonly version: number;
  readonly requires2fa: boolean;
}) {
  const router = useRouter();
  const [comment, setComment] = useState('');
  const [confirming, setConfirming] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const approve = useApprovalRequestsControllerApprove();
  const reject = useApprovalRequestsControllerReject();
  const busy = approve.isPending || reject.isPending;
  const trimmed = comment.trim();

  const ask = (decision: Decision) => {
    setError(null);
    if (decision === 'reject' && trimmed === '') {
      setError('Para rechazar, explica el motivo en el comentario.');
      return;
    }
    setConfirming(decision);
  };

  const decide = async (decision: Decision) => {
    setConfirming(null);
    try {
      if (decision === 'approve') {
        await approve.mutateAsync({
          id: requestId,
          data: { version, ...(trimmed ? { comment: trimmed } : {}) },
        });
        toast.success('Solicitud aprobada');
      } else {
        await reject.mutateAsync({ id: requestId, data: { version, comment: trimmed } });
        toast.success('Solicitud rechazada');
      }
      router.refresh();
    } catch (failure) {
      setError(decisionError(failure));
    }
  };

  return (
    <div className="grid gap-3">
      {requires2fa && (
        <Alert variant="warning">
          <AlertDescription>
            Esta política exige haber ingresado con 2FA. Si no lo tienes activo, actívalo y vuelve a iniciar
            sesión.
          </AlertDescription>
        </Alert>
      )}
      {error !== null && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-2">
        <Label htmlFor="comment">Comentario</Label>
        <Textarea
          id="comment"
          value={comment}
          maxLength={COMMENT_MAX}
          onChange={(event) => setComment(event.target.value)}
          placeholder="Opcional al aprobar; obligatorio al rechazar"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => ask('approve')} disabled={busy}>
          Aprobar
        </Button>
        <Button variant="destructive" onClick={() => ask('reject')} disabled={busy}>
          Rechazar
        </Button>
      </div>
      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming === 'approve' ? '¿Aprobar la solicitud?' : '¿Rechazar la solicitud?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              La decisión queda registrada con tu nombre y no se puede cambiar.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirming !== null && void decide(confirming)}>
              {confirming === 'approve' ? 'Aprobar' : 'Rechazar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
