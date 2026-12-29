import { z } from 'zod';
import { solesToCents } from '@/features/catalog/query';
import { DOCUMENT_LABELS, type DocumentType, isValidDocument, isValidPhone } from '@/lib/peru';

const text = (max: number, message: string) =>
  z.string().trim().min(1, message).max(max, `Máximo ${max} caracteres.`);

/**
 * Hoja de reclamación (doc 06 §6.2): sin cuenta ni número de pedido obligatorio. El monto se escribe
 * en soles; el menor de edad la presenta con el nombre de su padre, madre o apoderado.
 */
export const complaintSchema = z
  .object({
    kind: z.enum(['claim', 'grievance']),
    name: text(400, 'Escribe tu nombre completo.'),
    documentType: z.enum(Object.keys(DOCUMENT_LABELS) as [DocumentType, ...DocumentType[]]),
    documentNumber: z.string().trim().max(20),
    address: text(500, 'Escribe tu domicilio.'),
    phone: z.string().trim().max(30),
    email: z.email('Escribe un correo válido.').max(254),
    isMinor: z.boolean(),
    guardianName: z.string().trim().max(400),
    goodType: z.enum(['product', 'service']),
    goodDescription: text(1000, 'Describe el producto o servicio.'),
    amount: z.string().trim(),
    orderNumber: z.string().trim().max(40),
    detail: text(10_000, 'Cuéntanos qué pasó.'),
    consumerRequest: text(10_000, 'Cuéntanos qué solicitas.'),
    responseChannel: z.enum(['email', 'address']),
    confirm: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (!isValidDocument(values.documentType, values.documentNumber)) {
      ctx.addIssue({ code: 'custom', path: ['documentNumber'], message: 'Revisa el número de documento.' });
    }
    if (values.phone !== '' && !isValidPhone(values.phone)) {
      ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Revisa el número de teléfono.' });
    }
    if (values.isMinor && values.guardianName === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['guardianName'],
        message: 'Escribe el nombre de tu padre, madre o apoderado.',
      });
    }
    if (values.amount !== '' && solesToCents(values.amount) === undefined) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Escribe un monto como 49.90.' });
    }
    if (!values.confirm) {
      ctx.addIssue({ code: 'custom', path: ['confirm'], message: 'Confirma que los datos son correctos.' });
    }
  });

export type ComplaintForm = z.infer<typeof complaintSchema>;

export const EMPTY_COMPLAINT: ComplaintForm = {
  kind: 'claim',
  name: '',
  documentType: 'dni',
  documentNumber: '',
  address: '',
  phone: '',
  email: '',
  isMinor: false,
  guardianName: '',
  goodType: 'product',
  goodDescription: '',
  amount: '',
  orderNumber: '',
  detail: '',
  consumerRequest: '',
  responseChannel: 'email',
  confirm: false,
};

/**
 * Cuerpo de `POST /store/complaints`. Se escribe aquí porque orval genera mal los opcionales
 * anulables de este DTO (`phone`, `guardianName`, `amountClaimedCents`, `orderNumber`).
 */
export function complaintRequest(values: ComplaintForm) {
  return {
    kind: values.kind,
    consumer: {
      name: values.name,
      documentType: values.documentType,
      documentNumber: values.documentNumber.toUpperCase(),
      address: values.address,
      phone: values.phone === '' ? null : values.phone,
      email: values.email.toLowerCase(),
      isMinor: values.isMinor,
      guardianName: values.isMinor ? values.guardianName : null,
    },
    good: {
      type: values.goodType,
      description: values.goodDescription,
      amountClaimedCents: values.amount === '' ? null : (solesToCents(values.amount) ?? null),
      orderNumber: values.orderNumber === '' ? null : values.orderNumber,
    },
    detail: values.detail,
    consumerRequest: values.consumerRequest,
    responseChannel: values.responseChannel,
  };
}

export const lookupSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{1,10}$/, 'El número tiene la forma 2026-000123.'),
  email: z.email('Escribe un correo válido.'),
});
export type LookupForm = z.infer<typeof lookupSchema>;

export const COMPLAINT_STATUS_LABELS = {
  filed: 'Registrada',
  in_review: 'En revisión',
  answered: 'Respondida',
  closed: 'Cerrada',
} as const;

export const COMPLAINT_KIND_LABELS = { claim: 'Reclamo', grievance: 'Queja' } as const;
