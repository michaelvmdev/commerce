import { z } from 'zod';

/**
 * Contrato de la ÚNICA llamada síncrona entre sistemas (doc 17 §3.4):
 * `POST /api/v1/stock-reservations` del e-commerce al ERP ANTES de cobrar.
 * Idempotente por `orderId` (cabecera Idempotency-Key = orderId).
 */
export const reserveStockRequestSchema = z
  .object({
    orderId: z.uuid(),
    channel: z.literal('ecommerce'),
    lines: z
      .array(
        z.object({
          orderLineId: z.uuid(),
          variantId: z.uuid(),
          quantity: z.int().positive(),
        }),
      )
      .min(1)
      .max(100),
  })
  .strict();

export const reserveStockResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('reserved'),
    expiresAt: z.iso.datetime({ offset: true }),
    reservations: z.array(z.object({ orderLineId: z.uuid(), reservationId: z.uuid() })).min(1),
  }),
  z.object({
    status: z.literal('insufficient_stock'),
    lines: z
      .array(
        z.object({ variantId: z.uuid(), requested: z.int().positive(), available: z.int().nonnegative() }),
      )
      .min(1),
  }),
]);

export type ReserveStockRequest = z.infer<typeof reserveStockRequestSchema>;
export type ReserveStockResponse = z.infer<typeof reserveStockResponseSchema>;
