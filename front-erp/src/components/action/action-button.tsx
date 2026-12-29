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
import { Button } from '@commerce/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@commerce/ui/components/dialog';
import { cn } from '@commerce/ui/lib/utils';
import { ActionForm, type ActionFormProps, actionError, sendAction } from './action-form';
import { redirectTarget, revealedValue } from './fields';
import { type Revealed, RevealDialog } from './reveal-dialog';

export type ActionButtonProps = Omit<
  ActionFormProps,
  'onDone' | 'onCancel' | 'onRevealed' | 'submitLabel'
> & {
  /** Texto del botón (y del envío, salvo `submitLabel`). */
  readonly label: string;
  readonly submitLabel?: string;
  readonly title?: string;
  readonly description?: string;
  readonly variant?: 'default' | 'secondary' | 'outline' | 'destructive' | 'ghost';
  readonly size?: 'default' | 'sm';
  readonly disabled?: boolean;
};

/**
 * Acción en un botón: con campos abre un diálogo con el formulario; sin campos, pide confirmar
 * (si se indica `confirm`) y envía. Al terminar recarga la página o va a `redirect`.
 */
export function ActionButton({
  label,
  submitLabel,
  title,
  description,
  variant = 'default',
  size = 'sm',
  disabled,
  ...form
}: ActionButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const destructive = form.destructive ?? variant === 'destructive';
  const revealDialog = form.reveal && (
    <RevealDialog reveal={form.reveal} revealed={revealed} onClose={() => setRevealed(null)} />
  );

  const runDirect = async () => {
    setBusy(true);
    try {
      const response = await sendAction(form.request, { ...form.request.body }, false, key);
      toast.success(form.success);
      const target = redirectTarget(form.redirect, response);
      const go = () => {
        if (target !== null) router.push(target);
        else router.refresh();
      };
      const value = revealedValue(form.reveal, response);
      if (value !== null) setRevealed({ value, go });
      else go();
    } catch (failure) {
      toast.error(actionError(failure));
    } finally {
      setBusy(false);
    }
  };

  if (!form.fields || form.fields.length === 0) {
    if (!form.confirm) {
      return (
        <>
          <Button variant={variant} size={size} disabled={disabled || busy} onClick={() => void runDirect()}>
            {label}
          </Button>
          {revealDialog}
        </>
      );
    }
    return (
      <>
        <Button variant={variant} size={size} disabled={disabled || busy} onClick={() => setOpen(true)}>
          {label}
        </Button>
        <AlertDialog open={open} onOpenChange={setOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{form.confirm.title}</AlertDialogTitle>
              <AlertDialogDescription>{form.confirm.description}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                className={cn(destructive && 'bg-destructive text-white hover:bg-destructive/90')}
                onClick={() => void runDirect()}
              >
                {submitLabel ?? label}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {revealDialog}
      </>
    );
  }

  return (
    <>
      <Button variant={variant} size={size} disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{title ?? label}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {open && (
            <ActionForm
              {...form}
              destructive={destructive}
              submitLabel={submitLabel ?? label}
              onDone={() => setOpen(false)}
              onCancel={() => setOpen(false)}
              onRevealed={setRevealed}
            />
          )}
        </DialogContent>
      </Dialog>
      {revealDialog}
    </>
  );
}
