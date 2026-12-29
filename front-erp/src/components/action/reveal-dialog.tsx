'use client';

import { Copy } from 'lucide-react';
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
import { type RevealSpec } from './fields';

/** Valor que se muestra una sola vez y lo que se hace al cerrarlo (ir a `redirect` o recargar). */
export interface Revealed {
  readonly value: string;
  readonly go: () => void;
}

/** Muestra un secreto de la respuesta (p. ej. una contraseña temporal) para copiarlo una vez. */
export function RevealDialog({
  reveal,
  revealed,
  onClose,
}: {
  readonly reveal: RevealSpec;
  readonly revealed: Revealed | null;
  readonly onClose: () => void;
}) {
  const close = () => {
    revealed?.go();
    onClose();
  };
  const copy = async () => {
    if (revealed === null) return;
    try {
      await navigator.clipboard.writeText(revealed.value);
      toast.success('Copiado');
    } catch {
      toast.error('No se pudo copiar: selecciónalo y cópialo a mano');
    }
  };
  return (
    <Dialog open={revealed !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{reveal.title}</DialogTitle>
          <DialogDescription>{reveal.description}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <code className="flex-1 select-all rounded-md border bg-muted px-3 py-2 font-mono text-sm break-all">
            {revealed?.value}
          </code>
          <Button type="button" variant="outline" size="icon" aria-label="Copiar" onClick={() => void copy()}>
            <Copy className="size-4" aria-hidden />
          </Button>
        </div>
        <DialogFooter>
          <Button type="button" onClick={close}>
            Listo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
