import { z } from 'zod';
import { DOCUMENT_LABELS, type DocumentType, isValidDocument, isValidPhone } from '@/lib/peru';

/** Formulario del checkout (el mismo esquema valida en el navegador y en la Server Action). */
const phone = z.string().trim().refine(isValidPhone, 'Escribe un celular válido (9 dígitos).');
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Máximo ${max} caracteres.`)
    .optional()
    .transform((value) => (value === '' ? undefined : value));

export const checkoutSchema = z
  .object({
    guest: z.boolean(),
    contact: z.object({
      email: z.string().trim(),
      name: z.string().trim(),
      phone: z.string().trim(),
    }),
    addressMode: z.enum(['saved', 'new']),
    addressId: z.string(),
    address: z.object({
      recipientName: z.string().trim(),
      phone: z.string().trim(),
      addressLine1: z.string().trim(),
      addressLine2: optionalText(120),
      reference: optionalText(200),
    }),
    invoice: z.object({
      kind: z.enum(['boleta', 'factura']),
      documentType: z.enum(Object.keys(DOCUMENT_LABELS) as [DocumentType, ...DocumentType[]]),
      documentNumber: z.string().trim().toUpperCase(),
      name: z.string().trim(),
      fiscalAddress: optionalText(250),
    }),
    customerNote: optionalText(500),
    acceptTerms: z
      .boolean()
      .refine((value) => value, 'Debes aceptar los términos y la política de privacidad.'),
  })
  .superRefine((value, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (value.guest) {
      if (!z.email().safeParse(value.contact.email).success)
        issue(['contact', 'email'], 'Escribe un correo válido.');
      if (value.contact.name.length < 2) issue(['contact', 'name'], 'Escribe tu nombre.');
    }
    if (value.contact.phone !== '' && !isValidPhone(value.contact.phone))
      issue(['contact', 'phone'], 'Escribe un celular válido.');
    if (value.addressMode === 'saved') {
      if (value.addressId === '') issue(['addressId'], 'Elige una dirección.');
    } else {
      if (value.address.recipientName.length < 2)
        issue(['address', 'recipientName'], 'Escribe quién recibe.');
      if (!phone.safeParse(value.address.phone).success)
        issue(['address', 'phone'], 'Escribe un celular válido (9 dígitos).');
      if (value.address.addressLine1.length < 5)
        issue(['address', 'addressLine1'], 'Escribe la dirección (calle y número).');
    }
    const invoice = value.invoice;
    if (invoice.kind === 'factura' && invoice.documentType !== 'ruc')
      issue(['invoice', 'documentType'], 'La factura se emite con RUC.');
    if (invoice.kind === 'boleta' && invoice.documentType === 'ruc')
      issue(['invoice', 'documentType'], 'Para RUC elige factura.');
    if (!isValidDocument(invoice.documentType, invoice.documentNumber)) {
      issue(['invoice', 'documentNumber'], `Revisa el número de ${DOCUMENT_LABELS[invoice.documentType]}.`);
    }
    if (invoice.name.length < 2)
      issue(
        ['invoice', 'name'],
        invoice.kind === 'factura' ? 'Escribe la razón social.' : 'Escribe el nombre.',
      );
    if (invoice.kind === 'factura' && (invoice.fiscalAddress ?? '').length < 5)
      issue(['invoice', 'fiscalAddress'], 'Escribe el domicilio fiscal.');
  });

export type CheckoutForm = z.input<typeof checkoutSchema>;
export type CheckoutValues = z.output<typeof checkoutSchema>;

/** Cuerpo de `POST /store/checkout` (la dirección nueva va en el distrito elegido en el carrito). */
export function checkoutRequest(values: CheckoutValues, ubigeoCode: string, expectedTotalCents: number) {
  const contact = {
    ...(values.guest ? { email: values.contact.email, name: values.contact.name } : {}),
    ...(values.contact.phone === '' ? {} : { phone: values.contact.phone }),
  };
  return {
    contact,
    ...(values.addressMode === 'saved'
      ? { shippingAddressId: values.addressId }
      : {
          shippingAddress: {
            recipientName: values.address.recipientName,
            phone: values.address.phone,
            ubigeoCode,
            addressLine1: values.address.addressLine1,
            ...(values.address.addressLine2 === undefined
              ? {}
              : { addressLine2: values.address.addressLine2 }),
            ...(values.address.reference === undefined ? {} : { reference: values.address.reference }),
          },
        }),
    invoice: {
      kind: values.invoice.kind,
      documentType: values.invoice.documentType,
      documentNumber: values.invoice.documentNumber,
      name: values.invoice.name,
      ...(values.invoice.kind === 'factura' ? { fiscalAddress: values.invoice.fiscalAddress } : {}),
    },
    acceptTerms: values.acceptTerms,
    expectedTotalCents,
    ...(values.customerNote === undefined ? {} : { customerNote: values.customerNote }),
  };
}
