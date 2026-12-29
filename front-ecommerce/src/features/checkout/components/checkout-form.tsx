'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { type FieldError, type UseFormRegisterReturn, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Textarea } from '@commerce/ui/components/textarea';
import { notifyCartChanged } from '@/features/layout/use-session';
import { formatMoney } from '@/lib/format';
import { DOCUMENT_LABELS } from '@/lib/peru';
import {
  type AddressResponseDto,
  type CartResponseDto,
  type ProfileResponseDto,
} from '@/generated/store/model';
import { placeOrder } from '../actions';
import { type CheckoutForm, checkoutSchema } from '../schema';

const title = (name: string) =>
  name.toLocaleLowerCase('es-PE').replace(/(^|\s)\p{L}/gu, (letter) => letter.toLocaleUpperCase('es-PE'));

function Field({
  label,
  id,
  error,
  hint,
  registration,
  ...props
}: {
  readonly label: string;
  readonly id: string;
  readonly error?: FieldError;
  readonly hint?: string;
  readonly registration: UseFormRegisterReturn;
} & Omit<React.ComponentProps<'input'>, 'id'>) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        aria-invalid={error !== undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        {...registration}
        {...props}
      />
      {hint && !error && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error.message}
        </p>
      )}
    </div>
  );
}

export function CheckoutFormView({
  cart,
  customer,
  addresses,
  idempotencyKey,
}: {
  readonly cart: CartResponseDto;
  readonly customer: ProfileResponseDto | null;
  readonly addresses: readonly AddressResponseDto[];
  readonly idempotencyKey: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [expectedTotal, setExpectedTotal] = useState(cart.totals.totalCents);
  const shipping = cart.shipping;
  const ubigeo = shipping?.ubigeo;
  const inDistrict = addresses.filter((address) => address.ubigeo.code === ubigeo?.code);
  const document = customer?.document ?? null;
  const fullName = customer === null ? '' : `${customer.firstName} ${customer.lastName}`;

  const form = useForm<CheckoutForm>({
    resolver: zodResolver(checkoutSchema),
    defaultValues: {
      guest: customer === null,
      contact: { email: '', name: '', phone: customer?.phone ?? '' },
      addressMode: inDistrict.length > 0 ? 'saved' : 'new',
      addressId: inDistrict.find((address) => address.isDefaultShipping)?.id ?? inDistrict[0]?.id ?? '',
      address: {
        recipientName: fullName,
        phone: customer?.phone ?? '',
        addressLine1: '',
        addressLine2: '',
        reference: '',
      },
      invoice: {
        kind: document?.type === 'ruc' ? 'factura' : 'boleta',
        documentType: document?.type ?? 'dni',
        documentNumber: document?.number ?? '',
        name: document?.type === 'ruc' ? '' : fullName,
        fiscalAddress: '',
      },
      customerNote: '',
      acceptTerms: false,
    },
  });
  const { register, watch, setValue, formState } = form;
  const errors = formState.errors;
  const addressMode = watch('addressMode');
  const kind = watch('invoice.kind');

  const submit = form.handleSubmit((values) => {
    startTransition(async () => {
      const result = await placeOrder(values, expectedTotal, idempotencyKey);
      if (!result.ok) {
        if (result.code === 'checkout.total_changed' && typeof result.details?.totalCents === 'number') {
          setExpectedTotal(result.details.totalCents);
          toast.warning(
            `El total cambió a ${formatMoney(result.details.totalCents)}. Revisa el resumen y confirma de nuevo.`,
          );
          router.refresh();
          return;
        }
        toast.error(result.message);
        if (result.code === 'checkout.cart_changed' || result.code === 'checkout.cart_not_ready')
          router.push('/carrito');
        return;
      }
      notifyCartChanged();
      router.push(`/pedido/${result.data.orderId}`);
    });
  });

  return (
    <form onSubmit={submit} noValidate className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-8">
        <section aria-labelledby="contacto" className="space-y-4">
          <h2 id="contacto" className="text-lg font-semibold">
            1. Contacto
          </h2>
          {customer === null ? (
            <>
              <p className="text-sm text-muted-foreground">
                ¿Ya tienes cuenta?{' '}
                <Link href="/ingresar?next=%2Fcheckout" className="underline">
                  Ingresa
                </Link>{' '}
                para usar tus direcciones.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Correo electrónico"
                  id="correo"
                  type="email"
                  autoComplete="email"
                  registration={register('contact.email')}
                  error={errors.contact?.email}
                  hint="Te enviaremos la confirmación del pedido."
                />
                <Field
                  label="Nombre y apellido"
                  id="nombre"
                  autoComplete="name"
                  registration={register('contact.name')}
                  error={errors.contact?.name}
                />
              </div>
            </>
          ) : (
            <p className="text-sm">
              Compras como <strong>{fullName}</strong> ({customer.email}).
            </p>
          )}
          <Field
            label="Celular (opcional)"
            id="celular"
            type="tel"
            autoComplete="tel"
            registration={register('contact.phone')}
            error={errors.contact?.phone}
          />
        </section>

        <section aria-labelledby="entrega" className="space-y-4">
          <h2 id="entrega" className="text-lg font-semibold">
            2. Entrega
          </h2>
          {ubigeo && (
            <p className="text-sm">
              Distrito:{' '}
              <strong>
                {title(ubigeo.district)}, {title(ubigeo.province)}, {title(ubigeo.department)}
              </strong>{' '}
              <Link href="/carrito" className="underline">
                Cambiar
              </Link>
            </p>
          )}
          {inDistrict.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="sr-only">Dirección</legend>
              {inDistrict.map((address) => (
                <label
                  key={address.id}
                  className="flex cursor-pointer gap-3 rounded-md border p-3 text-sm has-[:checked]:border-primary"
                >
                  <input
                    type="radio"
                    value={address.id}
                    checked={addressMode === 'saved' && watch('addressId') === address.id}
                    onChange={() => {
                      setValue('addressMode', 'saved');
                      setValue('addressId', address.id);
                    }}
                  />
                  <span>
                    <span className="block font-medium">{address.label ?? address.recipientName}</span>
                    {address.addressLine1}
                    {address.addressLine2 ? `, ${address.addressLine2}` : ''} · {address.recipientName} ·{' '}
                    {address.phone}
                  </span>
                </label>
              ))}
              <label className="flex cursor-pointer gap-3 rounded-md border p-3 text-sm has-[:checked]:border-primary">
                <input
                  type="radio"
                  checked={addressMode === 'new'}
                  onChange={() => setValue('addressMode', 'new')}
                />
                Otra dirección
              </label>
            </fieldset>
          )}
          {addressMode === 'new' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Quién recibe"
                id="recibe"
                autoComplete="name"
                registration={register('address.recipientName')}
                error={errors.address?.recipientName}
              />
              <Field
                label="Celular de quien recibe"
                id="celular-recibe"
                type="tel"
                autoComplete="tel"
                registration={register('address.phone')}
                error={errors.address?.phone}
              />
              <div className="sm:col-span-2">
                <Field
                  label="Dirección"
                  id="direccion"
                  autoComplete="address-line1"
                  placeholder="Av. Larco 123"
                  registration={register('address.addressLine1')}
                  error={errors.address?.addressLine1}
                />
              </div>
              <Field
                label="Dpto., piso, interior (opcional)"
                id="direccion2"
                autoComplete="address-line2"
                registration={register('address.addressLine2')}
                error={errors.address?.addressLine2}
              />
              <Field
                label="Referencia (opcional)"
                id="referencia"
                registration={register('address.reference')}
                error={errors.address?.reference}
              />
            </div>
          )}
          {errors.addressId && <p className="text-xs text-destructive">{errors.addressId.message}</p>}
        </section>

        <section aria-labelledby="comprobante" className="space-y-4">
          <h2 id="comprobante" className="text-lg font-semibold">
            3. Comprobante
          </h2>
          <fieldset className="flex gap-3">
            <legend className="sr-only">Tipo de comprobante</legend>
            {(['boleta', 'factura'] as const).map((option) => (
              <label
                key={option}
                className="flex flex-1 cursor-pointer items-center gap-2 rounded-md border p-3 text-sm has-[:checked]:border-primary"
              >
                <input
                  type="radio"
                  value={option}
                  checked={kind === option}
                  onChange={() => {
                    setValue('invoice.kind', option);
                    setValue('invoice.documentType', option === 'factura' ? 'ruc' : 'dni');
                  }}
                />
                {option === 'boleta' ? 'Boleta' : 'Factura (con RUC)'}
              </label>
            ))}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            {kind === 'boleta' && (
              <div className="space-y-1">
                <label htmlFor="tipo-documento" className="text-sm font-medium">
                  Documento
                </label>
                <select
                  id="tipo-documento"
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                  {...register('invoice.documentType')}
                >
                  {(['dni', 'ce', 'passport'] as const).map((type) => (
                    <option key={type} value={type}>
                      {DOCUMENT_LABELS[type]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <Field
              label={kind === 'factura' ? 'RUC' : 'Número de documento'}
              id="numero-documento"
              inputMode={kind === 'factura' || watch('invoice.documentType') === 'dni' ? 'numeric' : 'text'}
              registration={register('invoice.documentNumber')}
              error={errors.invoice?.documentNumber ?? errors.invoice?.documentType}
            />
            <Field
              label={kind === 'factura' ? 'Razón social' : 'Nombre completo'}
              id="nombre-comprobante"
              registration={register('invoice.name')}
              error={errors.invoice?.name}
            />
            {kind === 'factura' && (
              <Field
                label="Domicilio fiscal"
                id="domicilio-fiscal"
                registration={register('invoice.fiscalAddress')}
                error={errors.invoice?.fiscalAddress}
              />
            )}
          </div>
        </section>

        <section className="space-y-2">
          <label htmlFor="nota" className="text-sm font-medium">
            Nota para la tienda (opcional)
          </label>
          <Textarea id="nota" maxLength={500} {...register('customerNote')} />
        </section>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        <section className="space-y-2 rounded-lg border p-4 text-sm" aria-labelledby="resumen-pedido">
          <h2 id="resumen-pedido" className="mb-2 font-semibold">
            Tu pedido
          </h2>
          <ul className="space-y-1">
            {cart.lines.map((line) => (
              <li key={line.id} className="flex justify-between gap-2">
                <span className="min-w-0 truncate">
                  {line.quantity} × {line.title ?? line.sku}
                  {line.options.length > 0 && (
                    <span className="text-muted-foreground">
                      {' '}
                      ({line.options.map((option) => option.value).join(' / ')})
                    </span>
                  )}
                </span>
                <span className="tabular-nums">{formatMoney(line.netTotalCents)}</span>
              </li>
            ))}
          </ul>
          <div className="space-y-1 border-t pt-2">
            <div className="flex justify-between">
              <span>Productos</span>
              <span>{formatMoney(cart.totals.subtotalCents)}</span>
            </div>
            {cart.totals.discountCents > 0 && (
              <div className="flex justify-between text-emerald-700">
                <span>Descuentos</span>
                <span>-{formatMoney(cart.totals.discountCents)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>Envío</span>
              <span>
                {cart.totals.shippingCents === 0 ? 'Gratis' : formatMoney(cart.totals.shippingCents)}
              </span>
            </div>
            <div className="flex justify-between border-t pt-2 text-base font-semibold">
              <span>Total</span>
              <span>{formatMoney(expectedTotal)}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              Incluye IGV de {formatMoney(cart.totals.igvCents)}.
            </p>
          </div>
          <label className="flex items-start gap-2 pt-2 text-xs">
            <input type="checkbox" className="mt-0.5 size-4" {...register('acceptTerms')} />
            <span>
              Acepto los{' '}
              <Link href="/legal/terms" target="_blank" className="underline">
                términos y condiciones
              </Link>{' '}
              y la{' '}
              <Link href="/legal/privacy" target="_blank" className="underline">
                política de privacidad
              </Link>
              .
            </span>
          </label>
          {errors.acceptTerms && <p className="text-xs text-destructive">{errors.acceptTerms.message}</p>}
          <Button type="submit" className="h-11 w-full" disabled={pending}>
            {pending ? 'Creando tu pedido…' : 'Ir a pagar'}
          </Button>
          <p className="text-xs text-muted-foreground">
            En el siguiente paso pagas con tarjeta o Yape. Tienes 30 minutos para pagar.
          </p>
        </section>
      </aside>
    </form>
  );
}
