import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type GuestOrderLinker } from '../../application/ports';

/**
 * Vincula los pedidos de invitado (y sus devoluciones) a la cuenta en una transacción y lo anota
 * en el historial del pedido (solo para el personal). No sube la `version` del pedido: el
 * agregado nunca reescribe `customer_id`, así que no pisa ni choca con otro cambio en curso.
 */
@Injectable()
export class PrismaGuestOrderLinker implements GuestOrderLinker {
  constructor(private readonly prisma: PrismaService) {}

  async link(customerId: string, email: string, at: Date): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const orders = await tx.order.findMany({
        where: { customerId: null, email: email.toLowerCase() },
        select: { id: true },
      });
      if (orders.length === 0) return 0;
      const ids = orders.map((order) => order.id);
      const linked = await tx.order.updateMany({
        where: { id: { in: ids }, customerId: null },
        data: { customerId },
      });
      await tx.returnRequest.updateMany({
        where: { orderId: { in: ids }, customerId: null },
        data: { customerId },
      });
      await tx.orderEvent.createMany({
        data: ids.map((orderId) => ({
          orderId,
          type: 'order.linked_to_account',
          actorType: 'customer' as const,
          actorId: customerId,
          note: 'Pedido de invitado vinculado a la cuenta con el correo verificado',
          visibleToCustomer: false,
          occurredAt: at,
        })),
      });
      return linked.count;
    });
  }
}
