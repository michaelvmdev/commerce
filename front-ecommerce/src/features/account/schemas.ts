import { z } from 'zod';
import { DOCUMENT_LABELS, type DocumentType, isValidDocument, isValidPhone } from '@/lib/peru';

/** Formularios de la cuenta: el mismo esquema valida en el navegador y en la Server Action. */
const email = z.string().trim().toLowerCase().pipe(z.email('Escribe un correo válido.').max(254));
const newPassword = z.string().min(8, 'Usa al menos 8 caracteres.').max(128, 'Máximo 128 caracteres.');
const name = (label: string) =>
  z.string().trim().min(1, `Escribe tu ${label}.`).max(100, 'Máximo 100 caracteres.');
const optionalPhone = z
  .string()
  .trim()
  .refine((value) => value === '' || isValidPhone(value), 'Escribe un celular válido (9 dígitos).');

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Escribe tu contraseña.').max(128),
});

export const registerSchema = z.object({
  firstName: name('nombre'),
  lastName: name('apellido'),
  email,
  phone: optionalPhone,
  password: newPassword,
  acceptTerms: z.boolean().refine((value) => value, 'Debes aceptar los términos y condiciones.'),
  acceptPrivacy: z.boolean().refine((value) => value, 'Debes aceptar la política de privacidad.'),
  marketingEmail: z.boolean(),
});

export const forgotSchema = z.object({ email });

export const resetSchema = z
  .object({ password: newPassword, confirm: z.string() })
  .refine((value) => value.password === value.confirm, {
    path: ['confirm'],
    message: 'Las contraseñas no coinciden.',
  });

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Escribe tu contraseña actual.').max(128),
    password: newPassword,
    confirm: z.string(),
  })
  .refine((value) => value.password === value.confirm, {
    path: ['confirm'],
    message: 'Las contraseñas no coinciden.',
  });

const documentTypes = Object.keys(DOCUMENT_LABELS) as [DocumentType, ...DocumentType[]];

export const profileSchema = z
  .object({
    firstName: name('nombre'),
    lastName: name('apellido'),
    phone: optionalPhone,
    documentType: z.enum(documentTypes).or(z.literal('')),
    documentNumber: z.string().trim().toUpperCase(),
  })
  .superRefine((value, ctx) => {
    if (value.documentType === '') {
      if (value.documentNumber !== '')
        ctx.addIssue({ code: 'custom', path: ['documentType'], message: 'Elige el tipo de documento.' });
      return;
    }
    if (!isValidDocument(value.documentType, value.documentNumber)) {
      ctx.addIssue({
        code: 'custom',
        path: ['documentNumber'],
        message: `Revisa el número de ${DOCUMENT_LABELS[value.documentType]}.`,
      });
    }
  });

export const addressSchema = z.object({
  label: z.string().trim().max(60, 'Máximo 60 caracteres.'),
  recipientName: z.string().trim().min(2, 'Escribe quién recibe.').max(160),
  phone: z.string().trim().refine(isValidPhone, 'Escribe un celular válido (9 dígitos).'),
  ubigeoCode: z.string().regex(/^\d{6}$/, 'Elige el distrito.'),
  addressLine1: z.string().trim().min(5, 'Escribe la dirección (calle y número).').max(200),
  addressLine2: z.string().trim().max(200),
  reference: z.string().trim().max(250),
  makeDefaultShipping: z.boolean(),
});

export type LoginForm = z.input<typeof loginSchema>;
export type RegisterForm = z.input<typeof registerSchema>;
export type ResetForm = z.input<typeof resetSchema>;
export type ChangePasswordForm = z.input<typeof changePasswordSchema>;
export type ProfileForm = z.input<typeof profileSchema>;
export type AddressForm = z.input<typeof addressSchema>;

/** Vacío → sin enviar (el backend guarda null). */
export function blankToNull(value: string): string | null {
  return value === '' ? null : value;
}

/** Cuerpo de `POST/PUT /customers/me/addresses`. */
export function addressRequest(values: z.output<typeof addressSchema>) {
  return {
    label: blankToNull(values.label),
    recipientName: values.recipientName,
    phone: values.phone,
    ubigeoCode: values.ubigeoCode,
    addressLine1: values.addressLine1,
    addressLine2: blankToNull(values.addressLine2),
    reference: blankToNull(values.reference),
    makeDefaultShipping: values.makeDefaultShipping,
  };
}
