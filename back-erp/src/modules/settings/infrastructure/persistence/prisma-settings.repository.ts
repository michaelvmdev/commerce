import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type Setting, type SettingKind } from '../../domain/setting';
import { type SettingsRepository } from '../../domain/settings.repository';

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

/** Adaptador Prisma: tax_parameters + business_policies → Setting. */
@Injectable()
export class PrismaSettingsRepository implements SettingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(filter: { kind?: SettingKind; key?: string } = {}): Promise<Setting[]> {
    const where = filter.key === undefined ? {} : { key: filter.key };
    const [taxParameters, policies] = await Promise.all([
      filter.kind === 'business_policy' ? [] : this.prisma.taxParameter.findMany({ where }),
      filter.kind === 'tax_parameter' ? [] : this.prisma.businessPolicy.findMany({ where }),
    ]);

    return [
      ...taxParameters.map((row): Setting => ({
        kind: 'tax_parameter',
        key: row.key,
        decimalValue: row.value === null ? null : row.value.toString(),
        jsonValue: row.valueJson ?? null,
        validFrom: isoDate(row.validFrom),
        validTo: row.validTo === null ? null : isoDate(row.validTo),
        notes: row.notes,
      })),
      ...policies.map((row): Setting => ({
        kind: 'business_policy',
        key: row.key,
        decimalValue: null,
        jsonValue: row.value,
        validFrom: isoDate(row.validFrom),
        validTo: row.validTo === null ? null : isoDate(row.validTo),
        notes: row.notes,
      })),
    ];
  }
}
