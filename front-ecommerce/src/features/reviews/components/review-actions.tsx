'use client';

import { Flag, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@commerce/ui/components/dialog';
import { Textarea } from '@commerce/ui/components/textarea';
import { useLoginRedirect } from '@/lib/use-login-redirect';
import { reportReview, voteReview } from '../actions';
import { REPORT_REASONS, type ReportReason } from '../labels';

/** «¿Te fue útil?» y reportar; ambos piden cuenta. */
export function ReviewActions({
  reviewId,
  helpfulYes,
  helpfulNo,
}: {
  readonly reviewId: string;
  readonly helpfulYes: number;
  readonly helpfulNo: number;
}) {
  const toLogin = useLoginRedirect('#resenas');
  const [counts, setCounts] = useState({ helpfulYes, helpfulNo });
  const [vote, setVote] = useState<boolean | null>(null);
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState(false);
  const [reason, setReason] = useState<ReportReason>('offensive');
  const [details, setDetails] = useState('');
  const [pending, startTransition] = useTransition();

  function cast(helpful: boolean) {
    const next = vote === helpful ? null : helpful;
    startTransition(async () => {
      const result = await voteReview(reviewId, next);
      if (!result.ok) {
        if (result.loginRequired) toLogin();
        else toast.error(result.message);
        return;
      }
      setVote(next);
      setCounts(result.data);
    });
  }

  function send() {
    startTransition(async () => {
      const result = await reportReview(reviewId, { reason, details });
      if (!result.ok) {
        if (result.loginRequired) toLogin();
        else toast.error(result.message);
        return;
      }
      setReporting(false);
      setReported(true);
      toast.success('Gracias, revisaremos la reseña.');
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <span>¿Te fue útil?</span>
      <Button
        variant={vote === true ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={vote === true}
        disabled={pending}
        onClick={() => cast(true)}
      >
        <ThumbsUp className="size-4" aria-hidden /> Sí ({counts.helpfulYes})
      </Button>
      <Button
        variant={vote === false ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={vote === false}
        disabled={pending}
        onClick={() => cast(false)}
      >
        <ThumbsDown className="size-4" aria-hidden /> No ({counts.helpfulNo})
      </Button>
      {!reported && (
        <Button variant="ghost" size="sm" onClick={() => setReporting(true)}>
          <Flag className="size-4" aria-hidden /> Reportar
        </Button>
      )}
      <Dialog open={reporting} onOpenChange={setReporting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reportar reseña</DialogTitle>
            <DialogDescription>La reseña sigue visible hasta que la revisemos.</DialogDescription>
          </DialogHeader>
          <fieldset className="space-y-2 text-sm">
            <legend className="sr-only">Motivo</legend>
            {(Object.keys(REPORT_REASONS) as ReportReason[]).map((code) => (
              <label key={code} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="motivo"
                  value={code}
                  checked={reason === code}
                  onChange={() => setReason(code)}
                />
                {REPORT_REASONS[code]}
              </label>
            ))}
          </fieldset>
          <label className="text-sm">
            <span className="mb-1 block">Detalle {reason === 'other' ? '(obligatorio)' : '(opcional)'}</span>
            <Textarea value={details} maxLength={500} onChange={(event) => setDetails(event.target.value)} />
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReporting(false)}>
              Cancelar
            </Button>
            <Button onClick={send} disabled={pending}>
              Enviar reporte
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
