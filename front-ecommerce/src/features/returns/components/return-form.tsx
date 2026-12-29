'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Textarea } from '@commerce/ui/components/textarea';
import { FormError } from '@/components/form-field';
import { formatDate } from '@/lib/format';
import { type ReturnOptionsDto } from '@/generated/store/model';
import { requestReturn } from '../actions';
import { NOT_RETURNABLE_LABELS } from '../labels';

export function ReturnForm({
  options,
  idempotencyKey,
}: {
  readonly options: ReturnOptionsDto;
  readonly idempotencyKey: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const chosenReason = options.reasons.find((item) => item.code === reason);
  const returnable = options.lines.filter((line) => line.returnableQuantity > 0);

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        const items = Object.entries(quantities)
          .filter(([, quantity]) => quantity > 0)
          .map(([orderLineId, quantity]) => ({ orderLineId, quantity }));
        startTransition(async () => {
          setError(null);
          const result = await requestReturn(
            options.orderId,
            { reasonCode: reason, items, comment },
            idempotencyKey,
          );
          if (!result.ok) {
            setError(result.message);
            return;
          }
          toast.success(result.data.status === 'approved' ? 'Devolución aprobada' : 'Solicitud enviada');
          router.push(`/cuenta/pedidos/${options.orderId}`);
          router.refresh();
        });
      }}
    >
      <FormError message={error} />
      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold">¿Qué quieres devolver?</legend>
        {options.lines.map((line) => (
          <div
            key={line.orderLineId}
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm"
          >
            <div>
              <p className="font-medium">{line.productTitle}</p>
              {line.variantTitle && <p className="text-xs text-muted-foreground">{line.variantTitle}</p>}
              {line.returnableQuantity > 0 && line.deadline && (
                <p className="text-xs text-muted-foreground">Hasta el {formatDate(line.deadline)}</p>
              )}
              {line.notReturnableReason && (
                <p className="text-xs text-muted-foreground">
                  {NOT_RETURNABLE_LABELS[line.notReturnableReason]}
                </p>
              )}
            </div>
            {line.returnableQuantity > 0 && (
              <label className="flex items-center gap-2">
                <span className="text-xs">Cantidad</span>
                <select
                  className="h-9 rounded-md border bg-background px-2"
                  aria-label={`Cantidad a devolver de ${line.productTitle}`}
                  value={quantities[line.orderLineId] ?? 0}
                  onChange={(event) =>
                    setQuantities((current) => ({
                      ...current,
                      [line.orderLineId]: Number(event.target.value),
                    }))
                  }
                >
                  {Array.from({ length: line.returnableQuantity + 1 }, (_, quantity) => (
                    <option key={quantity} value={quantity}>
                      {quantity}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        ))}
      </fieldset>
      {returnable.length > 0 && (
        <>
          <div className="space-y-1">
            <label htmlFor="motivo" className="font-semibold">
              Motivo
            </label>
            <select
              id="motivo"
              className="h-10 w-full rounded-md border bg-background px-2 text-sm"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            >
              <option value="">Elige</option>
              {options.reasons.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.name}
                </option>
              ))}
            </select>
            {chosenReason && (
              <p className="text-xs text-muted-foreground">
                {chosenReason.storePaysShipping
                  ? 'Nosotros pagamos el envío de vuelta.'
                  : 'El envío de vuelta corre por tu cuenta.'}{' '}
                {chosenReason.restockable
                  ? 'Se aprueba al momento.'
                  : 'La revisamos y te respondemos por correo.'}
              </p>
            )}
          </div>
          <div className="space-y-1">
            <label htmlFor="comentario" className="font-semibold">
              Comentario (opcional)
            </label>
            <Textarea
              id="comentario"
              maxLength={1000}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={pending}>
            Solicitar devolución
          </Button>
        </>
      )}
    </form>
  );
}
