import { z } from 'zod';

export const TICKET_CATEGORY_LABELS = {
  order_status: 'Estado de mi pedido',
  shipping: 'Envío y entrega',
  returns: 'Cambios y devoluciones',
  payments: 'Pagos y reembolsos',
  product: 'Consulta sobre un producto',
  invoice: 'Boleta o factura',
  account: 'Mi cuenta',
  other: 'Otro tema',
} as const;
export type TicketCategory = keyof typeof TICKET_CATEGORY_LABELS;

export const TICKET_STATUS_LABELS = {
  open: 'Abierta',
  pending: 'Esperamos tu respuesta',
  solved: 'Resuelta',
  closed: 'Cerrada',
} as const;

const BODY_MAX = 10_000;
const body = z.string().trim().min(1, 'Escribe tu mensaje.').max(BODY_MAX, `Máximo ${BODY_MAX} caracteres.`);

/** Formulario de contacto (doc 21): con sesión se usan el nombre y el correo de la cuenta. */
export const ticketSchema = z
  .object({
    guest: z.boolean(),
    name: z.string().trim().max(200),
    email: z.string().trim().max(254),
    category: z.enum(Object.keys(TICKET_CATEGORY_LABELS) as [TicketCategory, ...TicketCategory[]]),
    subject: z
      .string()
      .trim()
      .min(3, 'Escribe un asunto (mínimo 3 caracteres).')
      .max(150, 'Máximo 150 caracteres.'),
    body,
  })
  .superRefine((values, ctx) => {
    if (!values.guest) return;
    if (values.name === '') ctx.addIssue({ code: 'custom', path: ['name'], message: 'Escribe tu nombre.' });
    if (!z.email().safeParse(values.email).success) {
      ctx.addIssue({ code: 'custom', path: ['email'], message: 'Escribe un correo válido.' });
    }
  });
export type TicketForm = z.infer<typeof ticketSchema>;

export function ticketRequest(values: TicketForm, orderId: string | null) {
  return {
    subject: values.subject,
    category: values.category,
    body: values.body,
    ...(orderId === null ? {} : { orderId }),
    ...(values.guest ? { name: values.name, email: values.email.toLowerCase() } : {}),
  };
}

export const replySchema = z.object({ body });

/** Token del enlace del invitado (`<id>.<hex32>`, como lo valida el backend). */
export const GUEST_TICKET_TOKEN = /^\d{1,12}\.[0-9a-f]{32}$/;
