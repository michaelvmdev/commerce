import { Injectable } from '@nestjs/common';
import { StoredFile, type FileRepository } from '@commerce/files';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';

/**
 * Adaptador Prisma de los metadatos de archivos (tabla `files`).
 * En el ERP solo suben archivos usuarios del personal o el sistema.
 */
@Injectable()
export class PrismaFileRepository implements FileRepository {
  constructor(private readonly prisma: PrismaService) {}

  async save(file: StoredFile): Promise<void> {
    const s = file.toSnapshot();
    const data = {
      storageKey: s.storageKey,
      url: s.url,
      originalName: s.originalName,
      contentType: s.contentType,
      sizeBytes: BigInt(s.sizeBytes),
      sha256: s.sha256,
      classification: s.classification,
      ownerType: s.owner?.type ?? null,
      ownerId: s.owner?.id ?? null,
      uploadedById: s.uploadedBy.type === 'user' ? s.uploadedBy.id : null,
      retentionUntil: s.retentionUntil,
      deletedAt: s.deletedAt,
    };
    await this.prisma.fileObject.upsert({
      where: { id: s.id },
      create: { id: s.id, createdAt: s.createdAt, ...data },
      update: data,
    });
  }

  async findById(id: string): Promise<StoredFile | null> {
    const row = await this.prisma.fileObject.findUnique({ where: { id } });
    if (row === null) return null;
    return StoredFile.restore({
      id: row.id,
      storageKey: row.storageKey,
      url: row.url,
      originalName: row.originalName,
      contentType: row.contentType,
      sizeBytes: Number(row.sizeBytes),
      sha256: row.sha256,
      classification: row.classification,
      owner: row.ownerType !== null && row.ownerId !== null ? { type: row.ownerType, id: row.ownerId } : null,
      uploadedBy:
        row.uploadedById !== null ? { type: 'user', id: row.uploadedById } : { type: 'system', id: null },
      retentionUntil: row.retentionUntil,
      createdAt: row.createdAt,
      deletedAt: row.deletedAt,
    });
  }
}
