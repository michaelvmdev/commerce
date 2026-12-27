'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { QRCodeSVG } from 'qrcode.react';
import { useState, useTransition } from 'react';
import { useForm } from 'react-hook-form';
import { Alert, AlertDescription } from '@commerce/ui/components/alert';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Label } from '@commerce/ui/components/label';
import { confirmTotpAction, startTotpAction } from './actions';
import { type TotpCodeValues, totpCodeSchema } from './schemas';

interface Enrollment {
  readonly secret: string;
  readonly otpauthUri: string;
}

/** Activa el 2FA: genera el secreto, muestra el QR y confirma con un código de la app. */
export function TotpEnrollment() {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const form = useForm<TotpCodeValues>({
    resolver: zodResolver(totpCodeSchema),
    defaultValues: { code: '' },
  });

  const start = () => {
    setError(null);
    startTransition(async () => {
      const result = await startTotpAction();
      if (result.ok) setEnrollment(result.value);
      else setError(result.message);
    });
  };

  const confirm = form.handleSubmit((values) => {
    setError(null);
    startTransition(async () => {
      const result = await confirmTotpAction(values);
      if (!result.ok) {
        setError(result.message);
        form.setValue('code', '');
        form.setFocus('code');
      }
    });
  });

  return (
    <div className="grid gap-4">
      {error !== null && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {enrollment === null ? (
        <>
          <p className="text-sm text-muted-foreground">
            Necesitas una app de autenticación en tu celular (Google Authenticator, Microsoft Authenticator,
            Authy…).
          </p>
          <Button onClick={start} disabled={pending}>
            {pending ? 'Generando…' : 'Generar código QR'}
          </Button>
        </>
      ) : (
        <form onSubmit={confirm} className="grid gap-4" noValidate>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Escanea el código con tu app.</li>
            <li>Escribe el código de 6 dígitos que muestra.</li>
          </ol>
          <div className="flex justify-center rounded-lg border bg-white p-4">
            <QRCodeSVG
              value={enrollment.otpauthUri}
              size={192}
              marginSize={1}
              title="Código QR para el 2FA"
            />
          </div>
          <div className="grid gap-1 text-sm">
            <span className="text-muted-foreground">¿No puedes escanearlo? Ingresa esta clave:</span>
            <code className="rounded bg-muted px-2 py-1 font-mono text-xs break-all select-all">
              {enrollment.secret}
            </code>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="code">Código de verificación</Label>
            <Input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="123456"
              aria-invalid={form.formState.errors.code !== undefined}
              {...form.register('code')}
            />
            {form.formState.errors.code && (
              <p className="text-sm text-destructive">{form.formState.errors.code.message}</p>
            )}
          </div>
          <Button type="submit" disabled={pending}>
            {pending ? 'Verificando…' : 'Activar 2FA'}
          </Button>
        </form>
      )}
    </div>
  );
}
