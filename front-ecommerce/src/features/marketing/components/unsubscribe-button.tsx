'use client';

import { useState, useTransition } from 'react';
import { Button } from '@commerce/ui/components/button';
import { FormError } from '@/components/form-field';
import { unsubscribe } from '../actions';

export function UnsubscribeButton({ token, email }: { readonly token: string; readonly email: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <p aria-live="polite">
        Listo: ya no enviaremos ofertas ni novedades a {email}. Seguirás recibiendo los correos de tus
        pedidos.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <FormError message={error} />
      <Button
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await unsubscribe(token);
            if (result.ok) setDone(true);
            else setError(result.message);
          })
        }
      >
        {pending ? 'Procesando…' : 'Darme de baja'}
      </Button>
    </div>
  );
}
