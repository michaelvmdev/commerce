import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client';
import { type IdempotencyBegin, type IdempotencyStore } from '../../application/idempotency';
import { PrismaService } from '../prisma/prisma.service';

/** `idempotency_keys` con bloqueo por `locked_until` y toma atómica (UPDATE condicionado). */
@Injectable()
export class PrismaIdempotencyStore implements IdempotencyStore {
  constructor(private readonly prisma: PrismaService) {}

  async begin(input: Parameters<IdempotencyStore['begin']>[0]): Promise<IdempotencyBegin> {
    const { scope, key, requestHash, now, lockedUntil, expiresAt } = input;
    try {
      await this.prisma.idempotencyKey.create({
        data: { scope, key, requestHash, status: 'in_progress', lockedUntil, expiresAt },
      });
      return { kind: 'started' };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
    const row = await this.prisma.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
    if (row === null) return { kind: 'in_progress' };

    const takeOver = async (where: Prisma.IdempotencyKeyWhereInput): Promise<IdempotencyBegin> => {
      const taken = await this.prisma.idempotencyKey.updateMany({
        where: { scope, key, ...where },
        data: {
          requestHash,
          status: 'in_progress',
          responseStatus: null,
          responseBody: Prisma.DbNull,
          lockedUntil,
          expiresAt,
        },
      });
      return taken.count === 1 ? { kind: 'started' } : { kind: 'in_progress' };
    };

    // Vencida: como si no existiera.
    if (row.expiresAt <= now) return takeOver({ expiresAt: row.expiresAt });
    if (row.requestHash !== requestHash) return { kind: 'mismatch' };
    if (row.status === 'completed') {
      return { kind: 'replay', status: row.responseStatus ?? 200, body: row.responseBody };
    }
    if (row.lockedUntil !== null && row.lockedUntil > now) return { kind: 'in_progress' };
    // La anterior se cayó sin terminar (o falló): esta la toma.
    return takeOver({ status: row.status, lockedUntil: row.lockedUntil });
  }

  async complete(scope: string, key: string, status: number, body: unknown): Promise<void> {
    await this.prisma.idempotencyKey.update({
      where: { scope_key: { scope, key } },
      data: {
        status: 'completed',
        responseStatus: status,
        responseBody: body as Prisma.InputJsonValue,
        lockedUntil: null,
      },
    });
  }

  async abandon(scope: string, key: string): Promise<void> {
    await this.prisma.idempotencyKey.deleteMany({ where: { scope, key, status: 'in_progress' } });
  }

  async purgeExpired(now: Date): Promise<number> {
    const { count } = await this.prisma.idempotencyKey.deleteMany({ where: { expiresAt: { lte: now } } });
    return count;
  }
}
