import { Injectable } from '@nestjs/common';
import { type JWK } from 'jose';
import { ConcurrencyConflictError, unwrap } from '@commerce/kernel';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { EmailAddress } from '../../domain/email-address';
import { type Role } from '../../domain/permissions';
import {
  RefreshToken,
  type RefreshTokenProps,
  type RefreshTokenRevocationReason,
} from '../../domain/refresh-token';
import {
  type LoginAttemptLog,
  type RefreshTokenRepository,
  type RoleRepository,
  type StaffUserRepository,
} from '../../domain/repositories';
import { StaffUser } from '../../domain/staff-user';
import { type SigningKeyStore, type StoredSigningKey } from '../security/staff-tokens';

const USER_INCLUDE = { roles: { include: { role: { select: { code: true } } } } } as const;
type UserRow = Prisma.UserGetPayload<{ include: typeof USER_INCLUDE }>;

/** users + user_roles ↔ StaffUser, con concurrencia optimista por `version`. */
@Injectable()
export class PrismaStaffUserRepository implements StaffUserRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<StaffUser | null> {
    const row = await this.prisma.user.findUnique({ where: { id }, include: USER_INCLUDE });
    return row && toStaffUser(row);
  }

  async findByEmail(email: EmailAddress): Promise<StaffUser | null> {
    const row = await this.prisma.user.findUnique({ where: { email: email.value }, include: USER_INCLUDE });
    return row && toStaffUser(row);
  }

  count(): Promise<number> {
    return this.prisma.user.count();
  }

  async save(user: StaffUser): Promise<void> {
    const s = user.snapshot();
    const data = {
      email: s.email.value,
      fullName: s.fullName,
      passwordHash: s.passwordHash,
      status: s.status,
      totpSecretEncrypted: s.totpSecretEncrypted,
      totpEnabledAt: s.totpEnabledAt,
      mustChangePassword: s.mustChangePassword,
      failedAttempts: s.failedAttempts,
      lockedUntil: s.lockedUntil,
      lastLoginAt: s.lastLoginAt,
    };
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: user.id, version: s.version },
        data: { ...data, version: { increment: 1 } },
      });
      if (updated.count === 0) {
        const exists = await tx.user.findUnique({ where: { id: user.id }, select: { id: true } });
        if (exists) throw new ConcurrencyConflictError('StaffUser', user.id);
        await tx.user.create({ data: { id: user.id, ...data, createdAt: s.createdAt, version: s.version } });
      }
      const roles = await tx.role.findMany({ where: { code: { in: s.roleCodes } }, select: { id: true } });
      const roleIds = roles.map((role) => role.id);
      await tx.userRole.deleteMany({ where: { userId: user.id, roleId: { notIn: roleIds } } });
      await tx.userRole.createMany({
        data: roleIds.map((roleId) => ({ userId: user.id, roleId, assignedByUserId: s.rolesAssignedBy })),
        skipDuplicates: true,
      });
    });
  }
}

function toStaffUser(row: UserRow): StaffUser {
  return StaffUser.restore(row.id, {
    email: unwrap(EmailAddress.create(row.email)),
    fullName: row.fullName,
    passwordHash: row.passwordHash,
    status: row.status,
    totpSecretEncrypted: row.totpSecretEncrypted,
    totpEnabledAt: row.totpEnabledAt,
    mustChangePassword: row.mustChangePassword,
    failedAttempts: row.failedAttempts,
    lockedUntil: row.lockedUntil,
    lastLoginAt: row.lastLoginAt,
    roleCodes: row.roles.map((userRole) => userRole.role.code).sort(),
    rolesAssignedBy: null,
    createdAt: row.createdAt,
    version: row.version,
  });
}

@Injectable()
export class PrismaRoleRepository implements RoleRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByCodes(codes: readonly string[]): Promise<Role[]> {
    if (codes.length === 0) return [];
    const rows = await this.prisma.role.findMany({
      where: { code: { in: [...codes] } },
      include: { permissions: { select: { permissionCode: true } } },
    });
    return rows.map((row) => ({
      code: row.code,
      name: row.name,
      permissions: row.permissions.map((p) => p.permissionCode).sort(),
    }));
  }
}

@Injectable()
export class PrismaRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByHash(tokenHash: string): Promise<RefreshToken | null> {
    const row = await this.prisma.userRefreshToken.findUnique({ where: { tokenHash } });
    if (row === null) return null;
    const { id, ...props } = row;
    return RefreshToken.restore(id, {
      ...props,
      revokedReason: props.revokedReason as RefreshTokenRevocationReason | null,
    });
  }

  async save(token: RefreshToken): Promise<void> {
    const data = toRow(token.snapshot());
    await this.prisma.userRefreshToken.upsert({
      where: { id: token.id },
      create: { id: token.id, ...data },
      update: { revokedAt: data.revokedAt, revokedReason: data.revokedReason },
    });
  }

  async saveRotation(rotated: RefreshToken, issued: RefreshToken): Promise<boolean> {
    const revoked = rotated.snapshot();
    return this.prisma.$transaction(async (tx) => {
      // Condicional: solo gana el primer request que rota este token.
      const { count } = await tx.userRefreshToken.updateMany({
        where: { id: rotated.id, revokedAt: null },
        data: { revokedAt: revoked.revokedAt, revokedReason: revoked.revokedReason },
      });
      if (count !== 1) return false;
      await tx.userRefreshToken.create({ data: { id: issued.id, ...toRow(issued.snapshot()) } });
      return true;
    });
  }

  async revokeFamily(familyId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void> {
    await this.prisma.userRefreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
  }

  async revokeAllForUser(userId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void> {
    await this.prisma.userRefreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
  }
}

function toRow(props: Readonly<RefreshTokenProps>) {
  return { ...props, ip: props.ip?.slice(0, 64) ?? null };
}

@Injectable()
export class PrismaLoginAttemptLog implements LoginAttemptLog {
  constructor(private readonly prisma: PrismaService) {}

  async record(attempt: Parameters<LoginAttemptLog['record']>[0]): Promise<void> {
    await this.prisma.userLoginAttempt.create({
      data: {
        email: attempt.email.slice(0, 254),
        userId: attempt.userId,
        succeeded: attempt.succeeded,
        reason: attempt.reason?.slice(0, 60) ?? null,
        ip: attempt.ip?.slice(0, 64) ?? null,
        userAgent: attempt.userAgent,
        attemptedAt: attempt.at,
      },
    });
  }
}

@Injectable()
export class PrismaSigningKeyStore implements SigningKeyStore {
  constructor(private readonly prisma: PrismaService) {}

  async findUsable(): Promise<StoredSigningKey[]> {
    const rows = await this.prisma.signingKey.findMany({
      where: { status: { in: ['active', 'retiring'] } },
      orderBy: { activatedAt: 'desc' },
    });
    return rows.map((row) => ({
      kid: row.kid,
      algorithm: row.algorithm,
      publicKeyJwk: row.publicKeyJwk as JWK,
      privateKeyEncrypted: row.privateKeyEncrypted,
      status: row.status as 'active' | 'retiring',
      activatedAt: row.activatedAt,
    }));
  }

  async insert(key: StoredSigningKey): Promise<void> {
    await this.prisma.signingKey.create({
      data: {
        kid: key.kid,
        algorithm: key.algorithm,
        publicKeyJwk: key.publicKeyJwk as Prisma.InputJsonObject,
        privateKeyEncrypted: key.privateKeyEncrypted,
        status: key.status,
        activatedAt: key.activatedAt,
      },
    });
  }
}
