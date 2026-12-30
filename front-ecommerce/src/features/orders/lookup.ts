import { z } from 'zod';

/** Seguimiento de pedido de invitado: número (con o sin «N.º» o #) y el correo del pedido. */
export const orderLookupSchema = z.object({
  number: z
    .string()
    .trim()
    .regex(/^(?:N\.?º\s*)?#?\s*\d{1,12}$/i, 'Escribe el número del pedido (por ejemplo, 10023).'),
  email: z.string().trim().toLowerCase().pipe(z.email('Escribe el correo con que hiciste el pedido.')),
});

export type OrderLookupForm = z.input<typeof orderLookupSchema>;

/** Solo los dígitos del número, como los guarda la tienda. */
export function orderNumberOf(value: string): string {
  return /\d{1,12}/.exec(value)?.[0] ?? '';
}
