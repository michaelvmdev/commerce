import { Injectable } from '@nestjs/common';
import { type StoredFileProps } from '@commerce/files';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type AttachmentDirectory,
  type AttachmentView,
  MAX_ATTACHMENTS_PER_OWNER,
} from '../../application/attachments';
import { type AttachmentOwnerType, supplierInvoiceFileKind } from '../../domain/attachment-owners';

type FileRow = Prisma.FileObjectGetPayload<object>;

/** Adjuntos sobre la tabla `files` (dueño en `owner_type`/`owner_id`) y la auditoría. */
@Injectable()
export class PrismaAttachmentDirectory implements AttachmentDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async ownerExists(type: AttachmentOwnerType, id: string): Promise<boolean> {
    const where = { where: { id }, select: { id: true } } as const;
    const lookups: Record<AttachmentOwnerType, () => Promise<{ id: string } | null>> = {
      supplier: () => this.prisma.supplier.findUnique(where),
      purchase_order: () => this.prisma.purchaseOrder.findUnique(where),
      goods_receipt: () => this.prisma.goodsReceipt.findUnique(where),
      supplier_invoice: () => this.prisma.supplierInvoice.findUnique(where),
      inventory_document: () => this.prisma.inventoryDocument.findUnique(where),
      return_receipt: () => this.prisma.returnReceipt.findUnique(where),
      bank_statement: () => this.prisma.bankStatement.findUnique(where),
      manual_journal_entry: () => this.prisma.manualJournalEntry.findUnique(where),
      import_file: () => this.prisma.importFile.findUnique(where),
      import_job: () => this.prisma.importJob.findUnique(where),
    };
    return (await lookups[type]()) !== null;
  }

  async linkUploaded(type: AttachmentOwnerType, ownerId: string, file: StoredFileProps): Promise<void> {
    // La ficha de la factura lista sus archivos por `supplier_invoice_files` (XML, PDF, CDR).
    if (type !== 'supplier_invoice') return;
    await this.prisma.supplierInvoiceFile.createMany({
      data: [
        {
          invoiceId: ownerId,
          fileId: file.id,
          kind: supplierInvoiceFileKind(file.contentType, file.originalName),
        },
      ],
      skipDuplicates: true,
    });
  }

  async list(type: AttachmentOwnerType, ownerId: string): Promise<AttachmentView[]> {
    const rows = await this.prisma.fileObject.findMany({
      where: { ownerType: type, ownerId, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_ATTACHMENTS_PER_OWNER,
    });
    return this.views(rows);
  }

  async find(fileId: string): Promise<AttachmentView | null> {
    const row = await this.prisma.fileObject.findFirst({ where: { id: fileId, deletedAt: null } });
    return row === null ? null : ((await this.views([row]))[0] ?? null);
  }

  async recordDeletion(file: AttachmentView, actorId: string, at: Date): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorType: 'user',
        actorId,
        action: 'files.deleted',
        entityType: 'file',
        entityId: file.id,
        before: {
          originalName: file.originalName,
          contentType: file.contentType,
          sizeBytes: file.sizeBytes,
          sha256: file.sha256,
          classification: file.classification,
          ownerType: file.ownerType,
          ownerId: file.ownerId,
        },
        occurredAt: at,
      },
    });
  }

  private async views(rows: readonly FileRow[]): Promise<AttachmentView[]> {
    const userIds = [
      ...new Set(rows.flatMap((row) => (row.uploadedById === null ? [] : [row.uploadedById]))),
    ];
    const users =
      userIds.length === 0
        ? []
        : await this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, fullName: true },
          });
    const names = new Map(users.map((user) => [user.id, user.fullName]));
    return rows.map((row) => ({
      id: row.id,
      originalName: row.originalName,
      contentType: row.contentType,
      sizeBytes: Number(row.sizeBytes),
      sha256: row.sha256,
      classification: row.classification,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      uploadedBy:
        row.uploadedById === null
          ? null
          : { id: row.uploadedById, name: names.get(row.uploadedById) ?? 'Usuario eliminado' },
      retentionUntil: row.retentionUntil,
      createdAt: row.createdAt,
    }));
  }
}
