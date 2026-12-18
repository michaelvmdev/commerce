import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../generated/prisma/client';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type Setting, type SettingKind, valueOf } from '../../domain/setting';
import {
  type OutboxMessage,
  type SettingsAudit,
  type SettingsRepository,
} from '../../domain/settings.repository';

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);
const toDate = (value: string): Date => new Date(`${value}T00:00:00Z`);
const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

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

  async addVersion(
    setting: Setting,
    audit: SettingsAudit,
    outbox: readonly OutboxMessage[],
  ): Promise<boolean> {
    const common = {
      key: setting.key,
      validFrom: toDate(setting.validFrom),
      validTo: setting.validTo === null ? null : toDate(setting.validTo),
      notes: setting.notes,
      createdByUserId: audit.actorId,
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        const { id } =
          setting.kind === 'tax_parameter'
            ? await tx.taxParameter.create({
                data: {
                  ...common,
                  value: setting.decimalValue === null ? null : new Prisma.Decimal(setting.decimalValue),
                  valueJson:
                    setting.decimalValue === null
                      ? (setting.jsonValue as Prisma.InputJsonValue)
                      : Prisma.DbNull,
                },
              })
            : await tx.businessPolicy.create({
                data: { ...common, value: setting.jsonValue as Prisma.InputJsonValue },
              });
        await tx.auditLog.create({
          data: {
            actorType: 'user',
            actorId: audit.actorId,
            action: 'settings.version_created',
            entityType: setting.kind,
            entityId: id,
            after: {
              key: setting.key,
              value: valueOf(setting),
              validFrom: setting.validFrom,
              validTo: setting.validTo,
              notes: setting.notes,
            } as Prisma.InputJsonValue,
            occurredAt: audit.at,
          },
        });
        await writeOutbox(tx, outbox);
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async publish(outbox: readonly OutboxMessage[]): Promise<void> {
    await this.prisma.$transaction((tx) => writeOutbox(tx, outbox));
  }
}
