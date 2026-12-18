import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type CompanyProfile, type CompanyRepository } from '../../domain/company';
import { type OutboxMessage, type SettingsAudit } from '../../domain/settings.repository';

/** Fila única `company` (id = 1). */
@Injectable()
export class PrismaCompanyRepository implements CompanyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<CompanyProfile | null> {
    const row = await this.prisma.company.findUnique({ where: { id: 1 } });
    return row === null
      ? null
      : {
          ruc: row.ruc,
          legalName: row.legalName,
          tradeName: row.tradeName,
          fiscalAddress: row.fiscalAddress,
          email: row.email,
          phone: row.phone,
          website: row.website,
        };
  }

  async save(profile: CompanyProfile, audit: SettingsAudit, outbox: readonly OutboxMessage[]): Promise<void> {
    const before = await this.get();
    await this.prisma.$transaction(async (tx) => {
      await tx.company.upsert({ where: { id: 1 }, create: { id: 1, ...profile }, update: profile });
      await tx.auditLog.create({
        data: {
          actorType: 'user',
          actorId: audit.actorId,
          action: 'settings.company_updated',
          entityType: 'company',
          entityId: '1',
          before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
          after: profile as unknown as Prisma.InputJsonValue,
          occurredAt: audit.at,
        },
      });
      await writeOutbox(tx, outbox);
    });
  }
}
