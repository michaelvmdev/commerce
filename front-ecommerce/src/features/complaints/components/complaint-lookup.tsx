'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@commerce/ui/components/button';
import { Field, FormError } from '@/components/form-field';
import { type PublicComplaintResponseDto } from '@/generated/store/model';
import { formatDate, formatDateTime } from '@/lib/format';
import { lookupComplaint } from '../actions';
import { COMPLAINT_KIND_LABELS, COMPLAINT_STATUS_LABELS, type LookupForm, lookupSchema } from '../schema';

export function ComplaintLookup() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<PublicComplaintResponseDto | null>(null);
  const form = useForm<LookupForm>({
    resolver: zodResolver(lookupSchema),
    defaultValues: { code: '', email: '' },
  });
  const errors = form.formState.errors;
  return (
    <div className="space-y-6">
      <form
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit((values) =>
          startTransition(async () => {
            setError(null);
            setFound(null);
            const result = await lookupComplaint(values);
            if (!result.ok) {
              setError(result.message);
              return;
            }
            setFound(result.data);
          }),
        )}
      >
        <FormError message={error} />
        <Field
          label="Número de la hoja"
          id="numero-hoja"
          placeholder="2026-000123"
          registration={form.register('code')}
          error={errors.code}
        />
        <Field
          label="Correo con que la registraste"
          id="correo-hoja"
          type="email"
          autoComplete="email"
          registration={form.register('email')}
          error={errors.email}
        />
        <Button type="submit" disabled={pending}>
          {pending ? 'Buscando…' : 'Consultar'}
        </Button>
      </form>
      {found !== null && (
        <section aria-live="polite" className="rounded-md border p-4">
          <h2 className="text-lg font-semibold">
            {COMPLAINT_KIND_LABELS[found.kind]} N.º {found.code}
          </h2>
          <dl className="mt-2 grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
            <dt className="text-muted-foreground">Estado</dt>
            <dd>{COMPLAINT_STATUS_LABELS[found.status]}</dd>
            <dt className="text-muted-foreground">Registrada</dt>
            <dd>{formatDateTime(found.filedAt)}</dd>
            <dt className="text-muted-foreground">Plazo de respuesta</dt>
            <dd>{formatDate(found.dueOn)}</dd>
          </dl>
          {found.response !== null && (
            <div className="mt-4">
              <h3 className="font-medium">
                Respuesta{found.respondedAt === null ? '' : ` del ${formatDateTime(found.respondedAt)}`}
              </h3>
              <p className="mt-1 whitespace-pre-line text-sm">{found.response}</p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
