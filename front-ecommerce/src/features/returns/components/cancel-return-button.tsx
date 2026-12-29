'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { cancelReturn } from '../actions';

export function CancelReturnButton({
  orderId,
  returnId,
  version,
}: {
  readonly orderId: string;
  readonly returnId: string;
  readonly version: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await cancelReturn(orderId, returnId, version);
          if (!result.ok) {
            toast.error(result.message);
            return;
          }
          toast.success('Devolución cancelada');
          router.refresh();
        })
      }
    >
      Cancelar solicitud
    </Button>
  );
}
