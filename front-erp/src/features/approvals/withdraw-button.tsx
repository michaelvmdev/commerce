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
  AlertDialogTrigger,
} from '@commerce/ui/components/alert-dialog';
import { Button } from '@commerce/ui/components/button';
import { useApprovalRequestsControllerCancel } from '@/generated/erp/approvals/approvals';
import { decisionError } from './decision-form';

/** Quien pidió una aprobación del ERP la puede retirar mientras está pendiente. */
export function WithdrawButton({
  requestId,
  version,
}: {
  readonly requestId: string;
  readonly version: number;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const cancel = useApprovalRequestsControllerCancel();

  const withdraw = async () => {
    setError(null);
    try {
      await cancel.mutateAsync({ id: requestId, data: { version } });
      toast.success('Solicitud retirada');
      router.refresh();
    } catch (failure) {
      setError(decisionError(failure));
    }
  };

  return (
    <div className="grid gap-2">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" disabled={cancel.isPending}>
            Retirar solicitud
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Retirar la solicitud?</AlertDialogTitle>
            <AlertDialogDescription>
              El documento vuelve a borrador y habrá que pedir la aprobación de nuevo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => void withdraw()}>Retirar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error !== null && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
