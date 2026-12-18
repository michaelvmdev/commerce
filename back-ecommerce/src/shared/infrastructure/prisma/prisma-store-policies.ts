import { Injectable } from '@nestjs/common';
import { limaDate } from '@commerce/peru';
import { DEFAULT_STORE_POLICIES, type StorePolicies } from '../../application/store-policies';
import { PrismaService } from './prisma.service';

/**
 * Valor de `synced_parameters` vigente en la fecha de Lima de `at`: la versión de inicio más
 * reciente que cubre el día. Ambas fechas son **inclusivas**, como en el ERP.
 */
export async function effectiveSyncedValue(prisma: PrismaService, key: string, at: Date): Promise<unknown> {
  const day = new Date(`${limaDate(at)}T00:00:00Z`);
  const row = await prisma.syncedParameter.findFirst({
    where: { key, validFrom: { lte: day }, OR: [{ validTo: null }, { validTo: { gte: day } }] },
    orderBy: { validFrom: 'desc' },
  });
  return row === null ? undefined : row.value;
}

const positiveInteger = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;

@Injectable()
export class PrismaStorePolicies implements StorePolicies {
  constructor(private readonly prisma: PrismaService) {}

  async returnWindowDays(purchasedAt: Date): Promise<number> {
    const value = await effectiveSyncedValue(this.prisma, 'return_window_days', purchasedAt);
    return positiveInteger(value, DEFAULT_STORE_POLICIES.returnWindowDays);
  }

  async paymentWindowMinutes(at: Date): Promise<number> {
    const value = await effectiveSyncedValue(this.prisma, 'pending_payment_expiry_minutes', at);
    return positiveInteger(value, DEFAULT_STORE_POLICIES.paymentWindowMinutes);
  }
}
