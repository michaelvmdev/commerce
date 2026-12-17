import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type CompanyProfile, type CompanyRepository } from '../../domain/company';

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

  async save(profile: CompanyProfile): Promise<void> {
    await this.prisma.company.upsert({ where: { id: 1 }, create: { id: 1, ...profile }, update: profile });
  }
}
