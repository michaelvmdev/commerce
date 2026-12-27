'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Label } from '@commerce/ui/components/label';
import { changePasswordAction } from './actions';
import { type ChangePasswordValues, changePasswordSchema } from './schemas';

const FIELDS = [
  { name: 'currentPassword', label: 'Contraseña actual', autoComplete: 'current-password' },
  { name: 'newPassword', label: 'Nueva contraseña', autoComplete: 'new-password' },
  { name: 'confirmPassword', label: 'Repite la nueva contraseña', autoComplete: 'new-password' },
] as const;

export function PasswordForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const form = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit((values) => {
    setError(null);
    startTransition(async () => {
      const result = await changePasswordAction(values);
      if (!result.ok) setError(result.message);
    });
  });

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {error !== null && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {FIELDS.map((field) => (
        <div key={field.name} className="grid gap-2">
          <Label htmlFor={field.name}>{field.label}</Label>
          <Input
            id={field.name}
            type="password"
            autoComplete={field.autoComplete}
            aria-invalid={errors[field.name] !== undefined}
            {...form.register(field.name)}
          />
          {errors[field.name] && <p className="text-sm text-destructive">{errors[field.name]?.message}</p>}
        </div>
      ))}
      <p className="text-sm text-muted-foreground">
        Al menos 12 caracteres, sin tu nombre ni tu correo. Se cerrarán tus otras sesiones.
      </p>
      <Button type="submit" disabled={pending}>
        {pending ? 'Guardando…' : 'Cambiar contraseña'}
      </Button>
    </form>
  );
}
