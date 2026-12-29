import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type IamReadModel,
  type Page,
  type RoleView,
  type StaffUserDetailView,
  type StaffUserFilter,
  type StaffUserSummaryView,
} from '../../application/user-queries';
import { mergePermissions } from '../../domain/permissions';

const SUMMARY_SELECT = {
  id: true,
  email: true,
  fullName: true,
  status: true,
  totpEnabledAt: true,
  mustChangePassword: true,
  lockedUntil: true,
  lastLoginAt: true,
  createdAt: true,
  roles: { select: { role: { select: { code: true } } } },
} as const satisfies Prisma.UserSelect;

type SummaryRow = Prisma.UserGetPayload<{ select: typeof SUMMARY_SELECT }>;

/** Últimos intentos de inicio de sesión que se muestran en el detalle. */
const RECENT_LOGINS = 10;

@Injectable()
export class PrismaIamReadModel implements IamReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async listUsers(filter: StaffUserFilter, now: Date): Promise<Page<StaffUserSummaryView>> {
    const q = filter.q?.trim();
    const where: Prisma.UserWhereInput = {
      ...(filter.status && { status: filter.status }),
      ...(filter.role && { roles: { some: { role: { code: filter.role } } } }),
      ...(q && {
        OR: [
          { email: { contains: q, mode: 'insensitive' } },
          { fullName: { contains: q, mode: 'insensitive' } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: SUMMARY_SELECT,
        orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      items: rows.map((row) => toSummary(row, now)),
      page: filter.page,
      pageSize: filter.pageSize,
      total,
    };
  }

  async getUser(id: string, now: Date): Promise<StaffUserDetailView | null> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: {
        ...SUMMARY_SELECT,
        roles: {
          select: {
            role: { select: { code: true, permissions: { select: { permissionCode: true } } } },
          },
        },
      },
    });
    if (row === null) return null;
    const [activeSessions, attempts] = await Promise.all([
      this.prisma.userRefreshToken.count({ where: { userId: id, revokedAt: null, expiresAt: { gt: now } } }),
      this.prisma.userLoginAttempt.findMany({
        where: { email: row.email },
        orderBy: { attemptedAt: 'desc' },
        take: RECENT_LOGINS,
        select: { attemptedAt: true, succeeded: true, reason: true, ip: true },
      }),
    ]);
    return {
      ...toSummary(row, now),
      permissions: mergePermissions(
        row.roles.map(({ role }) => ({ permissions: role.permissions.map((p) => p.permissionCode) })),
      ),
      activeSessions,
      recentLogins: attempts.map((a) => ({
        at: a.attemptedAt,
        succeeded: a.succeeded,
        reason: a.reason,
        ip: a.ip,
      })),
    };
  }

  async listRoles(): Promise<RoleView[]> {
    const rows = await this.prisma.role.findMany({
      orderBy: { code: 'asc' },
      include: {
        permissions: { select: { permission: { select: { code: true, description: true } } } },
        _count: { select: { users: true } },
      },
    });
    return rows.map((row) => ({
      code: row.code,
      name: row.name,
      description: row.description,
      isSystem: row.isSystem,
      permissions: row.permissions
        .map(({ permission }) => ({ code: permission.code, description: permission.description }))
        .sort((a, b) => a.code.localeCompare(b.code)),
      userCount: row._count.users,
    }));
  }
}

function toSummary(row: SummaryRow, now: Date): StaffUserSummaryView {
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    status: row.status,
    roles: row.roles.map(({ role }) => role.code).sort(),
    totpEnabled: row.totpEnabledAt !== null,
    mustChangePassword: row.mustChangePassword,
    lockedUntil: row.lockedUntil !== null && row.lockedUntil > now ? row.lockedUntil : null,
    lastLoginAt: row.lastLoginAt,
    createdAt: row.createdAt,
  };
}
