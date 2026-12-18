import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type OrderDocument, type OrderDocumentStore } from '../../application/order-documents';

type Row = {
  id: string;
  orderId: string;
  docType: string;
  series: string;
  number: number;
  issuedAt: Date;
  totalCents: bigint;
  sunatStatus: string;
  pdfUrl: string | null;
  xmlUrl: string | null;
};

function toDocument(row: Row): OrderDocument {
  return {
    id: row.id,
    orderId: row.orderId,
    docType: row.docType as OrderDocument['docType'],
    series: row.series,
    number: row.number,
    issuedAt: row.issuedAt,
    totalCents: Number(row.totalCents),
    sunatStatus: row.sunatStatus as OrderDocument['sunatStatus'],
    pdfUrl: row.pdfUrl,
    xmlUrl: row.xmlUrl,
  };
}

@Injectable()
export class PrismaOrderDocumentStore implements OrderDocumentStore {
  constructor(private readonly prisma: PrismaService) {}

  async record(document: OrderDocument): Promise<'applied' | 'duplicate' | 'unknown_order'> {
    const order = await this.prisma.order.findUnique({
      where: { id: document.orderId },
      select: { id: true },
    });
    if (order === null) return 'unknown_order';
    const current = await this.prisma.orderDocument.findUnique({ where: { id: document.id } });
    if (
      current !== null &&
      current.sunatStatus === document.sunatStatus &&
      current.pdfUrl === document.pdfUrl &&
      current.xmlUrl === document.xmlUrl
    ) {
      return 'duplicate';
    }
    const data = {
      sunatStatus: document.sunatStatus,
      pdfUrl: document.pdfUrl,
      xmlUrl: document.xmlUrl,
    };
    await this.prisma.orderDocument.upsert({
      where: { id: document.id },
      create: {
        id: document.id,
        orderId: document.orderId,
        docType: document.docType,
        series: document.series,
        number: document.number,
        issuedAt: document.issuedAt,
        totalCents: BigInt(document.totalCents),
        ...data,
      },
      update: data,
    });
    return 'applied';
  }

  async markEmailed(documentId: string, at: Date): Promise<void> {
    await this.prisma.orderDocument.updateMany({
      where: { id: documentId, emailedAt: null },
      data: { emailedAt: at },
    });
  }

  async forOrder(orderId: string): Promise<OrderDocument[]> {
    const rows = await this.prisma.orderDocument.findMany({
      where: { orderId },
      orderBy: [{ issuedAt: 'asc' }, { series: 'asc' }, { number: 'asc' }],
    });
    return rows.map(toDocument);
  }
}
