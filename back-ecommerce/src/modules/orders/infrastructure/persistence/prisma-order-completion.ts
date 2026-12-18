import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type CompletionCandidate, type OrderCompletionCandidates } from '../../application/ports';

/** Devoluciones que todavía pueden mover dinero o stock: el pedido espera a que terminen. */
const OPEN_RETURN_STATUSES = [
  'requested',
  'approved',
  'awaiting_shipment',
  'in_transit',
  'received',
  'inspected',
];

@Injectable()
export class PrismaOrderCompletionCandidates implements OrderCompletionCandidates {
  constructor(private readonly prisma: PrismaService) {}

  async delivered(limit: number): Promise<CompletionCandidate[]> {
    return this.prisma.$queryRaw<CompletionCandidate[]>`
      SELECT o.id, o.placed_at AS "placedAt", max(s.delivered_at) AS "lastDeliveredAt"
      FROM orders o
      JOIN order_shipments s ON s.order_id = o.id
      WHERE o.status = 'confirmed'
        AND o.fulfillment_status = 'delivered'
        AND o.payment_status <> 'disputed'
        AND NOT EXISTS (
          SELECT 1 FROM return_requests r
          WHERE r.order_id = o.id AND r.status::text = ANY(${OPEN_RETURN_STATUSES})
        )
      GROUP BY o.id
      HAVING max(s.delivered_at) IS NOT NULL
      ORDER BY max(s.delivered_at) ASC, o.id ASC
      LIMIT ${limit}`;
  }
}
