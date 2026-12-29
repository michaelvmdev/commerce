'use client';

import { Download } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button } from '@commerce/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@commerce/ui/components/dialog';
import { Input } from '@commerce/ui/components/input';
import { Textarea } from '@commerce/ui/components/textarea';
import { FormError } from '@/components/form-field';
import { notifyCartChanged } from '@/features/layout/use-session';
import { deleteAccount } from '../account-actions';

/** Derechos ARCO desde la cuenta: acceso (descarga) y cancelación (eliminar la cuenta). */
export function PrivacyPanel() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h2 className="font-semibold">Descargar mis datos</h2>
        <p className="text-sm text-muted-foreground">
          Un archivo JSON con tu perfil, direcciones, consentimientos, pedidos, devoluciones y reclamos.
        </p>
        <a
          href="/cuenta/privacidad/descarga"
          className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm font-medium"
          download
        >
          <Download className="size-4" aria-hidden /> Descargar
        </a>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">Eliminar mi cuenta</h2>
        <p className="text-sm text-muted-foreground">
          Borramos tus datos personales y cerramos tus sesiones. Por ley conservamos tus comprobantes, tus
          reclamos y el registro de tus consentimientos. No se puede si tienes pedidos o devoluciones en
          curso.
        </p>
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="destructive">Eliminar mi cuenta</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>¿Eliminar tu cuenta?</DialogTitle>
              <DialogDescription>No se puede deshacer. Perderás tus puntos y cupones.</DialogDescription>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                startTransition(async () => {
                  setError(null);
                  const result = await deleteAccount(password, reason);
                  if (!result.ok) {
                    setError(result.message);
                    return;
                  }
                  notifyCartChanged();
                  router.replace('/?cuenta=eliminada');
                  router.refresh();
                });
              }}
            >
              <FormError message={error} />
              <label htmlFor="contrasena-eliminar" className="block text-sm font-medium">
                Tu contraseña
              </label>
              <Input
                id="contrasena-eliminar"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <label htmlFor="motivo-eliminar" className="block text-sm font-medium">
                ¿Por qué te vas? (opcional)
              </label>
              <Textarea
                id="motivo-eliminar"
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
              <Button
                type="submit"
                variant="destructive"
                className="w-full"
                disabled={pending || password === ''}
              >
                Eliminar definitivamente
              </Button>
            </form>
          </DialogContent>
        </Dialog>
      </section>
    </div>
  );
}
