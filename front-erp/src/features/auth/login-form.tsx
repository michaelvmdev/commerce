'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Label } from '@commerce/ui/components/label';
import { loginAction } from './actions';
import { type LoginValues, loginSchema } from './schemas';

/**
 * Correo y contraseña; si la cuenta tiene 2FA, un segundo paso con el código. Los valores se
 * quedan en el formulario (estado de React Hook Form) y se reenvían juntos con el código.
 */
export function LoginForm({ next }: { readonly next?: string }) {
  const [needsTotp, setNeedsTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '', totpCode: '' },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit((values) => {
    setError(null);
    if (needsTotp && !values.totpCode) {
      form.setError('totpCode', { message: 'Ingresa el código de 6 dígitos' });
      return;
    }
    startTransition(async () => {
      const result = await loginAction(values, next);
      // Con éxito la acción redirige y no vuelve.
      if (result.ok) return;
      if (result.code === 'iam.totp_required') {
        // El campo aparece con `autoFocus`.
        setNeedsTotp(true);
        return;
      }
      if (result.code === 'iam.invalid_totp') {
        form.setValue('totpCode', '');
        form.setFocus('totpCode');
      }
      setError(result.message);
    });
  });

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {error !== null && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className={needsTotp ? 'hidden' : 'grid gap-4'}>
        <div className="grid gap-2">
          <Label htmlFor="email">Correo</Label>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            autoFocus
            aria-invalid={errors.email !== undefined}
            {...form.register('email')}
          />
          {errors.email && <p className="text-sm text-destructive">{errors.email.message}</p>}
        </div>
        <div className="grid gap-2">
          <Label htmlFor="password">Contraseña</Label>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            aria-invalid={errors.password !== undefined}
            {...form.register('password')}
          />
          {errors.password && <p className="text-sm text-destructive">{errors.password.message}</p>}
        </div>
      </div>
      {needsTotp && (
        <div className="grid gap-2">
          <Label htmlFor="totpCode">Código de verificación</Label>
          <Input
            id="totpCode"
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="123456"
            aria-invalid={errors.totpCode !== undefined}
            {...form.register('totpCode')}
          />
          <p className="text-sm text-muted-foreground">
            Ábrelo en tu app de autenticación (Google Authenticator, Authy…).
          </p>
          {errors.totpCode && <p className="text-sm text-destructive">{errors.totpCode.message}</p>}
        </div>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? 'Ingresando…' : needsTotp ? 'Verificar' : 'Ingresar'}
      </Button>
      {needsTotp && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setNeedsTotp(false);
            setError(null);
            form.setValue('totpCode', '');
          }}
        >
          Usar otra cuenta
        </Button>
      )}
    </form>
  );
}
