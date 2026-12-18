import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { SYNCED_COMPANY_PROFILE_KEY } from '../../../../shared/application/store-policies';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type SyncedSettingsStore, type SyncOutcome } from '../../application/settings-sync';
import { type SyncedCompanyProfile, type SyncedVersion } from '../../domain/synced-settings';

const toDate = (value: string): Date => new Date(`${value}T00:00:00Z`);
const COMPANY_VALID_FROM = '2000-01-01';

/**
 * `synced_parameters`: cada clave se reemplaza entera (todas sus versiones) en una transacción con
 * un candado por clave (`pg_advisory_xact_lock`), comparando con la versión más alta guardada.
 * La semilla tiene `source_version` 0, así el primer evento del ERP siempre la reemplaza.
 */
@Injectable()
export class PrismaSyncedSettingsStore implements SyncedSettingsStore {
  constructor(private readonly prisma: PrismaService) {}

  replaceVersions(
    key: string,
    versions: readonly SyncedVersion[],
    sourceVersion: number,
  ): Promise<SyncOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const outcome = await this.compare(tx, key, sourceVersion);
      if (outcome !== 'applied') return outcome;
      await tx.syncedParameter.deleteMany({ where: { key } });
      await tx.syncedParameter.createMany({
        data: versions.map((v) => ({
          key,
          validFrom: toDate(v.validFrom),
          validTo: v.validTo === null ? null : toDate(v.validTo),
          value: v.value as Prisma.InputJsonValue,
          sourceVersion: BigInt(sourceVersion),
        })),
      });
      return 'applied';
    });
  }

  replaceCompany(profile: SyncedCompanyProfile, sourceVersion: number): Promise<SyncOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const outcome = await this.compare(tx, SYNCED_COMPANY_PROFILE_KEY, sourceVersion);
      if (outcome !== 'applied') return outcome;
      const row = {
        value: profile as unknown as Prisma.InputJsonValue,
        sourceVersion: BigInt(sourceVersion),
      };
      await tx.syncedParameter.upsert({
        where: { key_validFrom: { key: SYNCED_COMPANY_PROFILE_KEY, validFrom: toDate(COMPANY_VALID_FROM) } },
        create: { key: SYNCED_COMPANY_PROFILE_KEY, validFrom: toDate(COMPANY_VALID_FROM), ...row },
        update: row,
      });
      // La identidad legal que muestra la tienda pasa a ser la del ERP (ya no se edita a mano).
      const legalIdentity = {
        legalName: profile.legalName,
        ruc: profile.ruc,
        fiscalAddress: profile.fiscalAddress,
      } as Prisma.InputJsonValue;
      await tx.storeSetting.upsert({
        where: { key: 'legal_identity' },
        create: { key: 'legal_identity', value: legalIdentity, updatedByStaffId: null },
        update: { value: legalIdentity, updatedByStaffId: null },
      });
      return 'applied';
    });
  }

  private async compare(
    tx: Prisma.TransactionClient,
    key: string,
    sourceVersion: number,
  ): Promise<SyncOutcome> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`synced_parameters:${key}`}))`;
    const current = await tx.syncedParameter.aggregate({ where: { key }, _max: { sourceVersion: true } });
    const stored = current._max.sourceVersion;
    if (stored === null || stored < BigInt(sourceVersion)) return 'applied';
    return stored === BigInt(sourceVersion) ? 'duplicate' : 'stale';
  }
}
