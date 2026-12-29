'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { Button } from '@commerce/ui/components/button';
import { Field, FormError } from '@/components/form-field';
import { DOCUMENT_LABELS } from '@/lib/peru';
import { type ProfileResponseDto } from '@/generated/store/model';
import { changePassword, resendVerification, updateProfile } from '../account-actions';
import { type ChangePasswordForm, changePasswordSchema, type ProfileForm, profileSchema } from '../schemas';

export function ProfileFormView({ profile }: { readonly profile: ProfileResponseDto }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(profile.version);
  const form = useForm<ProfileForm>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      firstName: profile.firstName,
      lastName: profile.lastName,
      phone: profile.phone ?? '',
      documentType: profile.document?.type ?? '',
      documentNumber: profile.document?.number ?? '',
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
          const result = await updateProfile(values, version);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          setVersion(result.data.version);
          toast.success('Datos guardados');
          router.refresh();
        }),
      )}
    >
      <FormError message={error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Nombre"
          id="nombre"
          autoComplete="given-name"
          registration={form.register('firstName')}
          error={errors.firstName}
        />
        <Field
          label="Apellido"
          id="apellido"
          autoComplete="family-name"
          registration={form.register('lastName')}
          error={errors.lastName}
        />
        <Field
          label="Celular"
          id="celular"
          type="tel"
          autoComplete="tel"
          registration={form.register('phone')}
          error={errors.phone}
        />
        <div className="space-y-1">
          <label htmlFor="tipo-documento" className="text-sm font-medium">
            Documento
          </label>
          <div className="flex gap-2">
            <select
              id="tipo-documento"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              aria-invalid={errors.documentType !== undefined}
              {...form.register('documentType')}
            >
              <option value="">Sin documento</option>
              {Object.entries(DOCUMENT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <label htmlFor="numero-documento" className="sr-only">
              Número de documento
            </label>
            <input
              id="numero-documento"
              className="h-9 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm"
              aria-invalid={errors.documentNumber !== undefined}
              {...form.register('documentNumber')}
            />
          </div>
          {(errors.documentType ?? errors.documentNumber) && (
            <p className="text-xs text-destructive">
              {(errors.documentType ?? errors.documentNumber)?.message}
            </p>
          )}
          <p className="text-xs text-muted-foreground">Lo usamos para tus boletas y facturas.</p>
        </div>
      </div>
      <Button type="submit" disabled={pending}>
        Guardar
      </Button>
    </form>
  );
}

export function EmailVerificationBanner() {
  const [pending, startTransition] = useTransition();
  const [sent, setSent] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p>
        {sent
          ? 'Te enviamos el enlace. Revisa tu correo.'
          : 'Verifica tu correo para recibir avisos de tus pedidos y vincular tus compras como invitado.'}
      </p>
      {!sent && (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await resendVerification();
              if (result.ok) setSent(true);
              else toast.error(result.message);
            })
          }
        >
          Enviar enlace
        </Button>
      )}
    </div>
  );
}

export function ChangePasswordFormView() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ChangePasswordForm>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', password: '', confirm: '' },
  });
  const errors = form.formState.errors;
  return (
    <form
      noValidate
      className="max-w-sm space-y-4"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = await changePassword(values);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          form.reset();
          toast.success('Contraseña cambiada. Cerramos tus otras sesiones.');
        }),
      )}
    >
      <FormError message={error} />
      <Field
        label="Contraseña actual"
        id="actual"
        type="password"
        autoComplete="current-password"
        registration={form.register('currentPassword')}
        error={errors.currentPassword}
      />
      <Field
        label="Nueva contraseña"
        id="nueva"
        type="password"
        autoComplete="new-password"
        hint="Al menos 8 caracteres."
        registration={form.register('password')}
        error={errors.password}
      />
      <Field
        label="Repite la nueva contraseña"
        id="confirmacion"
        type="password"
        autoComplete="new-password"
        registration={form.register('confirm')}
        error={errors.confirm}
      />
      <Button type="submit" disabled={pending}>
        Cambiar contraseña
      </Button>
    </form>
  );
}
