import { z } from 'zod';

const totpCode = z.string().regex(/^\d{6}$/, 'El código tiene 6 dígitos');

export const loginSchema = z.object({
  email: z.string().trim().min(1, 'Ingresa tu correo').pipe(z.email('Correo inválido')),
  password: z.string().min(1, 'Ingresa tu contraseña').max(128),
  totpCode: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value === '' ? undefined : value))
    .pipe(totpCode.optional()),
});

export type LoginValues = z.input<typeof loginSchema>;

/** Mismo mínimo que el `iam` del ERP (12 a 128 caracteres). */
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Ingresa tu contraseña actual').max(128),
    newPassword: z.string().min(12, 'Usa al menos 12 caracteres').max(128, 'Usa como máximo 128 caracteres'),
    confirmPassword: z.string(),
  })
  .refine((values) => values.newPassword === values.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Las contraseñas no coinciden',
  })
  .refine((values) => values.newPassword !== values.currentPassword, {
    path: ['newPassword'],
    message: 'La nueva contraseña debe ser distinta de la actual',
  });

export type ChangePasswordValues = z.input<typeof changePasswordSchema>;

export const totpCodeSchema = z.object({ code: z.string().trim().pipe(totpCode) });

export type TotpCodeValues = z.input<typeof totpCodeSchema>;
