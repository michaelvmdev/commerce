'use client';

import { MapPin, Truck } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@commerce/ui/components/button';
import { UbigeoPicker } from '@/components/ubigeo-picker';
import { type ActionResult } from '@/lib/action-result';
import { formatMoney } from '@/lib/format';
import { type CartResponseDto } from '@/generated/store/model';
import { chooseShipping } from '../actions';
import { deliveryLabel } from '../presentation';

const title = (name: string) =>
  name.toLocaleLowerCase('es-PE').replace(/(^|\s)\p{L}/gu, (letter) => letter.toLocaleUpperCase('es-PE'));

/** Distrito de entrega y método de envío con precio y fecha estimada. */
export function ShippingSelector({
  cart,
  disabled,
  onChange,
}: {
  readonly cart: CartResponseDto;
  readonly disabled: boolean;
  readonly onChange: (action: () => Promise<ActionResult<CartResponseDto>>) => void;
}) {
  const shipping = cart.shipping;
  const [editing, setEditing] = useState(shipping === null);
  const [district, setDistrict] = useState<string | null>(null);
  if (cart.lines.length === 0) return null;

  return (
    <section aria-labelledby="envio" className="rounded-lg border p-4">
      <h2 id="envio" className="mb-3 flex items-center gap-2 font-semibold">
        <Truck className="size-4" aria-hidden /> Envío
      </h2>
      {shipping !== null && !editing ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <p className="flex items-center gap-1">
            <MapPin className="size-4" aria-hidden />
            {title(shipping.ubigeo.district)}, {title(shipping.ubigeo.province)},{' '}
            {title(shipping.ubigeo.department)}
          </p>
          <Button variant="link" size="sm" onClick={() => setEditing(true)}>
            Cambiar distrito
          </Button>
        </div>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (district === null) return;
            onChange(() => chooseShipping(district));
            setEditing(false);
          }}
        >
          <UbigeoPicker
            value={shipping?.ubigeo.code ?? null}
            onChange={(code) => setDistrict(code)}
            idPrefix="envio"
            disabled={disabled}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={disabled || district === null}>
              Calcular envío
            </Button>
            {shipping !== null && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancelar
              </Button>
            )}
          </div>
        </form>
      )}

      {shipping !== null && !editing && !shipping.covered && (
        <p className="text-sm text-destructive">
          Todavía no hacemos envíos a este distrito. Prueba con otro.
        </p>
      )}
      {shipping !== null && !editing && shipping.covered && (
        <fieldset className="space-y-2">
          <legend className="sr-only">Método de envío</legend>
          {shipping.options.map((option) => (
            <label
              key={option.methodId}
              className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm has-[:checked]:border-primary"
            >
              <input
                type="radio"
                name="metodo-envio"
                className="mt-1"
                checked={shipping.selectedMethodId === option.methodId}
                disabled={disabled}
                onChange={() => onChange(() => chooseShipping(shipping.ubigeo.code, option.methodCode))}
              />
              <span className="flex-1">
                <span className="block font-medium">{option.name}</span>
                {option.description && (
                  <span className="block text-xs text-muted-foreground">{option.description}</span>
                )}
                <span className="block text-xs text-muted-foreground">{deliveryLabel(option.delivery)}</span>
              </span>
              <span className="text-right">
                <span className="block font-medium">
                  {option.finalPriceCents === 0 ? 'Gratis' : formatMoney(option.finalPriceCents)}
                </span>
                {option.discountCents > 0 && (
                  <s className="text-xs text-muted-foreground">{formatMoney(option.priceCents)}</s>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}
