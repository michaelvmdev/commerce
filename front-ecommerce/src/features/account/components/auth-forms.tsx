'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@commerce/ui/components/button';
import { Field, FormError } from '@/components/form-field';
import { notifyCartChanged } from '@/features/layout/use-session';
import { requestPasswordReset, resetPassword, signIn, signUp, verifyEmail } from '../auth-actions';
import {
  forgotSchema,
  type LoginForm,
  loginSchema,
  type RegisterForm,
  registerSchema,
  type ResetForm,
  resetSchema,
} from '../schemas';

function useAfterSignIn() {
  const router = useRouter();
  return (next: string) => {
    notifyCartChanged();
    router.replace(next);
    router.refresh();
  };
}

export function LoginFormView({ next }: { readonly next?: string }) {
  const done = useAfterSignIn();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });
  const errors = form.formState.errors;
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = await signIn(values, next);
          if (result.ok) done(result.data.next);
          else setError(result.message);
        }),
      )}
    >
      <FormError message={error} />
      <Field
        label="Correo electrónico"
        id="correo"
        type="email"
        autoComplete="email"
        registration={form.register('email')}
        error={errors.email}
      />
      <Field
        label="Contraseña"
        id="contrasena"
        type="password"
        autoComplete="current-password"
        registration={form.register('password')}
        error={errors.password}
      />
      <Button type="submit" className="h-11 w-full" disabled={pending}>
        {pending ? 'Ingresando…' : 'Ingresar'}
      </Button>
      <p className="text-center text-sm">
        <Link href="/recuperar-contrasena" className="underline">
          ¿Olvidaste tu contraseña?
        </Link>
      </p>
    </form>
  );
}

export function RegisterFormView({ next }: { readonly next?: string }) {
  const done = useAfterSignIn();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<RegisterForm>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      firstName: '',
      lastName: '',
      email: '',
      phone: '',
      password: '',
      acceptTerms: false,
      acceptPrivacy: false,
      marketingEmail: false,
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
          const result = await signUp(values, next);
          if (result.ok) done(result.data.next);
          else setError(result.message);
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
      </div>
      <Field
        label="Correo electrónico"
        id="correo"
        type="email"
        autoComplete="email"
        registration={form.register('email')}
        error={errors.email}
      />
      <Field
        label="Celular (opcional)"
        id="celular"
        type="tel"
        autoComplete="tel"
        registration={form.register('phone')}
        error={errors.phone}
      />
      <Field
        label="Contraseña"
        id="contrasena"
        type="password"
        autoComplete="new-password"
        hint="Al menos 8 caracteres. Una frase fácil de recordar funciona bien."
        registration={form.register('password')}
        error={errors.password}
      />
      <fieldset className="space-y-2 text-sm">
        <legend className="sr-only">Consentimientos</legend>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 size-4" {...form.register('acceptTerms')} />
          <span>
            Acepto los{' '}
            <Link href="/legal/terms" target="_blank" className="underline">
              términos y condiciones
            </Link>
            .
          </span>
        </label>
        {errors.acceptTerms && <p className="text-xs text-destructive">{errors.acceptTerms.message}</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 size-4" {...form.register('acceptPrivacy')} />
          <span>
            Acepto la{' '}
            <Link href="/legal/privacy" target="_blank" className="underline">
              política de privacidad
            </Link>{' '}
            y el tratamiento de mis datos para gestionar mi cuenta y mis compras.
          </span>
        </label>
        {errors.acceptPrivacy && <p className="text-xs text-destructive">{errors.acceptPrivacy.message}</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 size-4" {...form.register('marketingEmail')} />
          <span>
            Quiero recibir ofertas y novedades por correo (opcional; puedes retirarlo cuando quieras).
          </span>
        </label>
      </fieldset>
      <Button type="submit" className="h-11 w-full" disabled={pending}>
        {pending ? 'Creando tu cuenta…' : 'Crear cuenta'}
      </Button>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [pending, startTransition] = useTransition();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<{ email: string }>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: '' },
  });
  if (sent) {
    return (
      <p role="status" className="rounded-md bg-muted p-4 text-sm">
        Si hay una cuenta con ese correo, te enviamos un enlace para crear una nueva contraseña. Revisa
        también la carpeta de spam.
      </p>
    );
  }
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = await requestPasswordReset(values.email);
          if (result.ok) setSent(true);
          else setError(result.message);
        }),
      )}
    >
      <FormError message={error} />
      <Field
        label="Correo electrónico"
        id="correo"
        type="email"
        autoComplete="email"
        registration={form.register('email')}
        error={form.formState.errors.email}
      />
      <Button type="submit" className="h-11 w-full" disabled={pending}>
        Enviar enlace
      </Button>
    </form>
  );
}

export function ResetPasswordForm({ token }: { readonly token: string }) {
  const [pending, startTransition] = useTransition();
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ResetForm>({
    resolver: zodResolver(resetSchema),
    defaultValues: { password: '', confirm: '' },
  });
  if (done) {
    return (
      <div role="status" className="space-y-3 rounded-md bg-muted p-4 text-sm">
        <p>Listo, tu contraseña cambió. Por seguridad cerramos las sesiones abiertas.</p>
        <Link href="/ingresar" className="font-medium underline">
          Ingresar
        </Link>
      </div>
    );
  }
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit((values) =>
        startTransition(async () => {
          setError(null);
          const result = await resetPassword(token, values);
          if (result.ok) setDone(true);
          else setError(result.message);
        }),
      )}
    >
      <FormError message={error} />
      <Field
        label="Nueva contraseña"
        id="contrasena"
        type="password"
        autoComplete="new-password"
        registration={form.register('password')}
        error={form.formState.errors.password}
      />
      <Field
        label="Repite la contraseña"
        id="confirmacion"
        type="password"
        autoComplete="new-password"
        registration={form.register('confirm')}
        error={form.formState.errors.confirm}
      />
      <Button type="submit" className="h-11 w-full" disabled={pending}>
        Guardar contraseña
      </Button>
    </form>
  );
}

/** Verifica al abrir la página (no en el GET del servidor, que los escáneres de correo siguen). */
export function VerifyEmail({ token }: { readonly token: string }) {
  const [state, setState] = useState<{ status: 'working' | 'done' | 'failed'; message?: string }>({
    status: 'working',
  });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void verifyEmail(token).then((result) =>
      setState(result.ok ? { status: 'done' } : { status: 'failed', message: result.message }),
    );
  }, [token]);
  return (
    <div role="status" className="space-y-3 rounded-md bg-muted p-4 text-sm">
      {state.status === 'working' && <p>Verificando tu correo…</p>}
      {state.status === 'done' && (
        <>
          <p>
            ¡Tu correo quedó verificado! Los pedidos que hiciste como invitado con este correo ya están en tu
            cuenta.
          </p>
          <Link href="/cuenta" className="font-medium underline">
            Ir a mi cuenta
          </Link>
        </>
      )}
      {state.status === 'failed' && (
        <>
          <p>{state.message}</p>
          <p>Si el enlace venció, pide uno nuevo desde tu cuenta.</p>
        </>
      )}
    </div>
  );
}
