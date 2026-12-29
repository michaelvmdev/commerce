'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@commerce/ui/components/button';
import { Textarea } from '@commerce/ui/components/textarea';
import { Field, FormError } from '@/components/form-field';
import { openTicket } from '../actions';
import { TICKET_CATEGORY_LABELS, type TicketCategory, type TicketForm, ticketSchema } from '../schema';

export function TicketFormView({
  signedIn,
  order,
  idempotencyKey,
}: {
  readonly signedIn: boolean;
  readonly order: { readonly id: string; readonly number: number } | null;
  readonly idempotencyKey: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<TicketForm>({
    resolver: zodResolver(ticketSchema),
    defaultValues: {
      guest: !signedIn,
      name: '',
      email: '',
      category: (order === null ? 'other' : 'order_status') satisfies TicketCategory,
      subject: order === null ? '' : `Pedido N.º ${order.number}`,
      body: '',
    },
  });
  const errors = form.formState.errors;
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = await openTicket(values, order?.id ?? null, idempotencyKey);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          router.push(
            result.data.accessToken === null
              ? `/cuenta/consultas/${result.data.id}`
              : `/ayuda/consultas/${result.data.accessToken}`,
          );
        }),
      )}
    >
      <FormError message={error} />
      {!signedIn && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Nombre"
            id="nombre"
            autoComplete="name"
            registration={form.register('name')}
            error={errors.name}
          />
          <Field
            label="Correo electrónico"
            id="correo"
            type="email"
            autoComplete="email"
            hint="Te respondemos a este correo."
            registration={form.register('email')}
            error={errors.email}
          />
        </div>
      )}
      {order !== null && <p className="text-sm">Sobre el pedido N.º {order.number}.</p>}
      <div className="space-y-1">
        <label htmlFor="tema" className="text-sm font-medium">
          Tema
        </label>
        <select
          id="tema"
          className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          {...form.register('category')}
        >
          {Object.entries(TICKET_CATEGORY_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <Field label="Asunto" id="asunto" registration={form.register('subject')} error={errors.subject} />
      <div className="space-y-1">
        <label htmlFor="mensaje" className="text-sm font-medium">
          Mensaje
        </label>
        <Textarea
          id="mensaje"
          rows={6}
          aria-invalid={errors.body !== undefined}
          aria-describedby={errors.body ? 'mensaje-error' : undefined}
          {...form.register('body')}
        />
        {errors.body && (
          <p id="mensaje-error" className="text-xs text-destructive">
            {errors.body.message}
          </p>
        )}
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? 'Enviando…' : 'Enviar consulta'}
      </Button>
    </form>
  );
}
