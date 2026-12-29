'use client';

import { CreditCard, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@commerce/ui/components/button';
import { payOrder } from '@/features/orders/actions';
import { formatMoney } from '@/lib/format';
import { authenticate3DS, deviceFingerprint, loadScript, requestToken } from '../culqi';

type Step = 'idle' | 'opening' | 'charging' | 'authenticating';

const STEP_LABELS: Record<Exclude<Step, 'idle'>, string> = {
  opening: 'Abriendo el formulario de pago…',
  charging: 'Procesando el pago…',
  authenticating: 'Verificando tu tarjeta con tu banco…',
};

/**
 * Pago del pedido: Culqi Checkout tokeniza la tarjeta o Yape en el navegador, el BFF cobra con el
 * token y, si el banco pide 3DS, se autentica y se reintenta con una nueva `Idempotency-Key`.
 */
export function PayPanel({
  orderId,
  orderNumber,
  amountCents,
  email,
  customerName,
  storeName,
  publicKey,
  checkoutScript,
  threeDsScript,
}: {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly amountCents: number;
  readonly email: string;
  readonly customerName: string;
  readonly storeName: string;
  readonly publicKey: string;
  readonly checkoutScript: string;
  readonly threeDsScript: string;
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>('idle');
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  async function pay() {
    setMessage(null);
    setStep('opening');
    try {
      await loadScript(checkoutScript);
      const [firstName = '', ...rest] = customerName.split(' ');
      const token = await requestToken({
        publicKey,
        title: storeName,
        amountCents,
        orderNumber,
        email,
        firstName,
        lastName: rest.join(' '),
      });
      setStep('charging');
      const device = await deviceFingerprint(threeDsScript, publicKey);
      const base = { sourceId: token.id, ...(device === undefined ? {} : { deviceFingerprintId: device }) };
      let result = await payOrder(orderId, base, crypto.randomUUID());
      if (result.ok && result.data.status === 'requires_authentication') {
        setStep('authenticating');
        const parameters = await authenticate3DS(publicKey, token.id, { amountCents, email });
        setStep('charging');
        result = await payOrder(orderId, { ...base, authentication3DS: parameters }, crypto.randomUUID());
      }
      if (!result.ok) {
        setMessage({ kind: 'error', text: result.message });
      } else if (result.data.status === 'processing') {
        setMessage({
          kind: 'info',
          text: result.data.userMessage ?? 'Tu pago se está procesando. Te avisaremos por correo.',
        });
      } else if (result.data.status === 'requires_authentication') {
        setMessage({ kind: 'error', text: 'Tu banco no completó la verificación. Intenta de nuevo.' });
      }
      router.refresh();
    } catch (error) {
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'No se pudo completar el pago.',
      });
    } finally {
      setStep('idle');
    }
  }

  const busy = step !== 'idle';
  return (
    <div className="space-y-3">
      <Button className="h-11 w-full" onClick={pay} disabled={busy}>
        {busy ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <CreditCard className="size-4" aria-hidden />
        )}
        {busy ? STEP_LABELS[step] : `Pagar ${formatMoney(amountCents)}`}
      </Button>
      <p className="text-xs text-muted-foreground">
        Tarjeta de crédito o débito, o Yape. Los datos de tu tarjeta los recibe Culqi directamente; no pasan
        por nuestra tienda.
      </p>
      <div aria-live="polite">
        {message && (
          <p
            className={message.kind === 'error' ? 'text-sm text-destructive' : 'text-sm text-amber-800'}
            role={message.kind === 'error' ? 'alert' : undefined}
          >
            {message.text}
          </p>
        )}
      </div>
    </div>
  );
}
