'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@commerce/ui/components/button';
import { Textarea } from '@commerce/ui/components/textarea';
import { Field, FormError } from '@/components/form-field';
import { type FiledComplaintResponseDto } from '@/generated/store/model';
import { formatDate, formatDateTime } from '@/lib/format';
import { DOCUMENT_LABELS } from '@/lib/peru';
import { fileComplaint } from '../actions';
import { COMPLAINT_KIND_LABELS, type ComplaintForm, complaintSchema, EMPTY_COMPLAINT } from '../schema';

const SELECT = 'h-9 w-full rounded-md border bg-background px-2 text-sm';

/** Hoja de reclamación virtual (Indecopi). Al registrarla muestra el número y el plazo de respuesta. */
export function ComplaintFormView({ idempotencyKey }: { readonly idempotencyKey: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [filed, setFiled] = useState<FiledComplaintResponseDto | null>(null);
  const form = useForm<ComplaintForm>({
    resolver: zodResolver(complaintSchema),
    defaultValues: EMPTY_COMPLAINT,
  });
  const errors = form.formState.errors;
  const isMinor = form.watch('isMinor');

  if (filed !== null) {
    return (
      <section aria-live="polite" className="rounded-md border p-6">
        <h2 className="text-xl font-semibold">
          {COMPLAINT_KIND_LABELS[filed.kind]} N.º {filed.code} registrado
        </h2>
        <p className="mt-2">Lo registramos el {formatDateTime(filed.filedAt)}.</p>
        <p className="mt-1">
          Te responderemos a más tardar el <strong>{formatDate(filed.dueOn)}</strong> (15 días hábiles).
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {filed.acknowledgmentSent
            ? 'Te enviamos una copia de la hoja a tu correo.'
            : 'No pudimos enviar la copia a tu correo todavía; la reenviaremos en unos minutos.'}{' '}
          Guarda el número para consultar su estado.
        </p>
      </section>
    );
  }

  return (
    <form
      noValidate
      className="space-y-8"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = await fileComplaint(values, idempotencyKey);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          setFiled(result.data);
          window.scrollTo({ top: 0 });
        }),
      )}
    >
      <FormError message={error} />

      <fieldset className="space-y-3">
        <legend className="text-lg font-semibold">1. Identificación del consumidor</legend>
        <Field
          label="Nombre completo"
          id="nombre"
          autoComplete="name"
          registration={form.register('name')}
          error={errors.name}
        />
        <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
          <div className="space-y-1">
            <label htmlFor="tipo-documento" className="text-sm font-medium">
              Documento
            </label>
            <select id="tipo-documento" className={SELECT} {...form.register('documentType')}>
              {Object.entries(DOCUMENT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <Field
            label="Número de documento"
            id="numero-documento"
            registration={form.register('documentNumber')}
            error={errors.documentNumber}
          />
        </div>
        <Field
          label="Domicilio"
          id="domicilio"
          autoComplete="street-address"
          registration={form.register('address')}
          error={errors.address}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Teléfono (opcional)"
            id="telefono"
            type="tel"
            autoComplete="tel"
            registration={form.register('phone')}
            error={errors.phone}
          />
          <Field
            label="Correo electrónico"
            id="correo"
            type="email"
            autoComplete="email"
            hint="Allí te enviamos la copia de la hoja."
            registration={form.register('email')}
            error={errors.email}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" {...form.register('isMinor')} />
          Soy menor de edad
        </label>
        {isMinor && (
          <Field
            label="Nombre del padre, madre o apoderado"
            id="apoderado"
            registration={form.register('guardianName')}
            error={errors.guardianName}
          />
        )}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-lg font-semibold">2. Identificación del bien contratado</legend>
        <div className="flex gap-6 text-sm" role="radiogroup" aria-label="Tipo de bien">
          <label className="flex items-center gap-2">
            <input type="radio" value="product" {...form.register('goodType')} /> Producto
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" value="service" {...form.register('goodType')} /> Servicio
          </label>
        </div>
        <Field
          label="Descripción"
          id="descripcion-bien"
          registration={form.register('goodDescription')}
          error={errors.goodDescription}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Monto reclamado en S/ (opcional)"
            id="monto"
            inputMode="decimal"
            registration={form.register('amount')}
            error={errors.amount}
          />
          <Field
            label="N.º de pedido (opcional)"
            id="pedido"
            registration={form.register('orderNumber')}
            error={errors.orderNumber}
          />
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-lg font-semibold">
          3. Detalle de la reclamación y pedido del consumidor
        </legend>
        <div className="space-y-2 text-sm">
          <label className="flex items-start gap-2">
            <input type="radio" value="claim" className="mt-1" {...form.register('kind')} />
            <span>
              <strong>Reclamo:</strong> disconformidad con los productos o servicios.
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" value="grievance" className="mt-1" {...form.register('kind')} />
            <span>
              <strong>Queja:</strong> malestar con la atención al público, no relacionado con el producto o
              servicio.
            </span>
          </label>
        </div>
        <TextArea id="detalle" label="Detalle" form={form} name="detail" error={errors.detail?.message} />
        <TextArea
          id="pedido-consumidor"
          label="Pedido"
          form={form}
          name="consumerRequest"
          error={errors.consumerRequest?.message}
        />
        <div className="space-y-1">
          <label htmlFor="canal" className="text-sm font-medium">
            ¿Dónde quieres recibir la respuesta?
          </label>
          <select id="canal" className={SELECT} {...form.register('responseChannel')}>
            <option value="email">En mi correo electrónico</option>
            <option value="address">En mi domicilio</option>
          </select>
        </div>
      </fieldset>

      <div className="space-y-1">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            aria-invalid={errors.confirm !== undefined}
            {...form.register('confirm')}
          />
          Declaro que los datos consignados son correctos.
        </label>
        {errors.confirm && <p className="text-xs text-destructive">{errors.confirm.message}</p>}
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? 'Enviando…' : 'Enviar hoja de reclamación'}
      </Button>
    </form>
  );
}

function TextArea({
  id,
  label,
  form,
  name,
  error,
}: {
  readonly id: string;
  readonly label: string;
  readonly form: ReturnType<typeof useForm<ComplaintForm>>;
  readonly name: 'detail' | 'consumerRequest';
  readonly error: string | undefined;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Textarea
        id={id}
        rows={5}
        aria-invalid={error !== undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        {...form.register(name)}
      />
      {error && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
