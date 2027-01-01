'use client';

import { BellRing } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { useSession } from '@/features/layout/use-session';
import { subscribeProductAlert } from '../alerts';

/** «Avísame cuando vuelva» (agotado) o «avísame si baja de precio» (a la venta). */
export function ProductAlertForm({
  kind,
  variantId,
  collapsed = false,
}: {
  readonly kind: 'back-in-stock' | 'price-drop';
  readonly variantId: string;
  /** Empieza como enlace aunque sea «avísame cuando vuelva» (listas de deseos). */
  readonly collapsed?: boolean;
}) {
  const session = useSession();
  const [email, setEmail] = useState('');
  const [open, setOpen] = useState(kind === 'back-in-stock' && !collapsed);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const signedIn = session?.signedIn === true;
  const label = kind === 'back-in-stock' ? 'Avísame cuando vuelva' : 'Avísame si baja de precio';

  if (done !== null)
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {done}
      </p>
    );
  if (!open) {
    return (
      <button
        type="button"
        className="inline-flex items-center gap-1 text-sm underline"
        onClick={() => setOpen(true)}
      >
        <BellRing className="size-4" aria-hidden /> {label}
      </button>
    );
  }
  return (
    <form
      className="space-y-2 rounded-md border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await subscribeProductAlert({
            kind,
            variantId,
            email: signedIn ? undefined : email,
          });
          if (!result.ok) {
            toast.error(result.message);
            return;
          }
          setDone(
            result.data.status === 'exists'
              ? 'Ya tenías este aviso activo.'
              : kind === 'back-in-stock'
                ? 'Listo: te escribiremos cuando vuelva a estar disponible.'
                : 'Listo: te escribiremos si baja de precio.',
          );
        });
      }}
    >
      <p className="text-sm font-medium">{label}</p>
      {!signedIn && (
        <div>
          <label htmlFor={`alerta-${kind}`} className="sr-only">
            Correo electrónico
          </label>
          <Input
            id={`alerta-${kind}`}
            type="email"
            required
            autoComplete="email"
            placeholder="tu@correo.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Te avisamos una sola vez. No es una suscripción a publicidad.
      </p>
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Guardando…' : 'Avisarme'}
      </Button>
    </form>
  );
}
