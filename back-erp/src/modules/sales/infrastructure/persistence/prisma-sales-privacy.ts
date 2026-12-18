import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type SalesAnonymizationResult, type SalesPrivacy } from '../../application/customer-privacy';
import {
  ANONYMIZED_BUYER_FIELDS,
  ANONYMIZED_DELIVERY_NOTE,
  ANONYMIZED_DELIVERY_PROOF_FIELDS,
  ANONYMIZED_NAME,
  ANONYMIZED_SHIP_TO_FIELDS,
} from '../../domain/anonymization';

const CONSUMER = 'sales.customer_privacy';

/**
 * Una transacción por evento: pedidos de venta (dirección de entrega y contacto del comprobante,
 * fusionados en la BD con `jsonb ||`, que deja intacto lo nulo), quién recibió cada despacho,
 * recepciones de devolución, correo de los comprobantes (no es un dato fiscal: el trigger de
 * inmutabilidad lo permite) y los clientes B2C de esos pedidos.
 */
@Injectable()
export class PrismaSalesPrivacy implements SalesPrivacy {
  constructor(private readonly prisma: PrismaService) {}

  anonymize(input: {
    readonly eventId: string;
    readonly externalOrderIds: readonly string[];
    readonly at: Date;
  }): Promise<SalesAnonymizationResult> {
    return this.prisma.$transaction(async (tx): Promise<SalesAnonymizationResult> => {
      const seen = await tx.processedEvent.findUnique({
        where: { eventId_consumer: { eventId: input.eventId, consumer: CONSUMER } },
      });
      if (seen !== null) return { outcome: 'duplicate' };

      const orders = await tx.salesOrder.findMany({
        where: { channel: 'ecommerce', externalReference: { in: [...input.externalOrderIds] } },
        select: { id: true, externalReference: true },
      });
      const received = new Set(orders.map((o) => o.externalReference));
      const missing = input.externalOrderIds.filter((id) => !received.has(id));
      if (missing.length > 0) return { outcome: 'missing', missing };

      const orderIds = orders.map((o) => o.id);
      await tx.$executeRaw`
        UPDATE sales_orders
        SET ship_to_address = ship_to_address || ${JSON.stringify(ANONYMIZED_SHIP_TO_FIELDS)}::jsonb,
            invoice_data = invoice_data || ${JSON.stringify(ANONYMIZED_BUYER_FIELDS)}::jsonb,
            notes = NULL
        WHERE id = ANY(${orderIds}::uuid[])`;
      await tx.$executeRaw`
        UPDATE shipments
        SET delivery_proof = delivery_proof || ${JSON.stringify(ANONYMIZED_DELIVERY_PROOF_FIELDS)}::jsonb
        WHERE sales_order_id = ANY(${orderIds}::uuid[])`;
      await tx.shipmentEvent.updateMany({
        where: { shipment: { salesOrderId: { in: orderIds } }, description: { startsWith: 'Recibió ' } },
        data: { description: ANONYMIZED_DELIVERY_NOTE },
      });
      await tx.returnReceipt.updateMany({
        where: { salesOrderId: { in: orderIds } },
        data: { customerName: ANONYMIZED_NAME, customerEmail: '', customerComment: null },
      });
      await tx.invoice.updateMany({
        where: { salesOrderId: { in: orderIds } },
        data: { customerEmail: null },
      });

      const b2c = { kind: 'b2c' as const, salesOrders: { some: { id: { in: orderIds } } } };
      await tx.customerContact.deleteMany({ where: { customer: b2c } });
      await tx.customer.updateMany({
        where: b2c,
        data: {
          email: null,
          phone: null,
          ecommerceCustomerId: null,
          status: 'anonymized',
          anonymizedAt: input.at,
          version: { increment: 1 },
        },
      });

      await tx.processedEvent.create({
        data: { eventId: input.eventId, consumer: CONSUMER, eventType: 'CustomerAnonymized' },
      });
      return { outcome: 'applied' };
    });
  }
}
