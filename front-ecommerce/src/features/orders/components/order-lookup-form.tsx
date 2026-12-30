'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@commerce/ui/components/button';
import { Field, FormError } from '@/components/form-field';
import { lookupOrder } from '../actions';
import { type OrderLookupForm, orderLookupSchema } from '../lookup';

export function OrderLookupFormView({ defaultNumber }: { readonly defaultNumber: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<{ message: string; login: boolean } | null>(null);
  const form = useForm<OrderLookupForm>({
    resolver: zodResolver(orderLookupSchema),
    defaultValues: { number: defaultNumber, email: '' },
  });
  const errors = form.formState.errors;
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = await lookupOrder(values);
          if (!result.ok) {
            setError({ message: result.message, login: result.loginRequired === true });
            return;
          }
          router.push(`/pedido/${result.data.orderId}`);
        }),
      )}
    >
      <FormError message={error?.message ?? null} />
      {error?.login && (
        <p className="text-sm">
          <Link href="/ingresar?next=%2Fcuenta%2Fpedidos" className="font-medium underline">
            Iniciar sesión para ver mis pedidos
          </Link>
        </p>
      )}
      <Field
        label="Número de pedido"
        id="numero-pedido"
        inputMode="numeric"
        placeholder="10023"
        registration={form.register('number')}
        error={errors.number}
      />
      <Field
        label="Correo con que hiciste el pedido"
        id="correo-pedido"
        type="email"
        autoComplete="email"
        registration={form.register('email')}
        error={errors.email}
      />
      <Button type="submit" disabled={pending}>
        {pending ? 'Buscando…' : 'Ver mi pedido'}
      </Button>
    </form>
  );
}
