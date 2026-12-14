import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { type IdentityDocumentType } from '@commerce/peru';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type ConsentEvent, type ConsentPurpose } from '../../domain/consent';
import { type EmailAddress } from '../../domain/contact';
import { Customer, type CustomerProps } from '../../domain/customer';
import {
  type ConsentRepository,
  type CustomerRepository,
  type LoginAttemptLog,
  type OneTimeTokenKind,
  type OneTimeTokenRepository,
  type RefreshTokenRepository,
} from '../../domain/repositories';
import {
  OneTimeToken,
  RefreshToken,
  type RefreshTokenProps,
  type RefreshTokenRevocationReason,
} from '../../domain/session';

const ip = (value: string | null | undefined) => value?.slice(0, 64) ?? null;

@Injectable()
export class PrismaCustomerRepository implements CustomerRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Customer | null> {
    const row = await this.prisma.customer.findUnique({ where: { id }, include: { credential: true } });
    return row === null ? null : toCustomer(row);
  }

  async findByEmail(email: EmailAddress): Promise<Customer | null> {
    const row = await this.prisma.customer.findUnique({
      where: { email: email.value },
      include: { credential: true },
    });
    return row === null ? null : toCustomer(row);
  }

  async create(customer: Customer, consents: readonly ConsentEvent[]): Promise<void> {
    const s = customer.snapshot();
    await this.prisma.$transaction(async (tx) => {
      await tx.customer.create({
        data: {
          ...profileRow(s),
          id: s.id,
          email: s.email,
          emailNormalized: s.emailNormalized,
          emailVerifiedAt: s.emailVerifiedAt,
          status: s.status,
          source: 'registration',
          createdAt: s.createdAt,
          version: s.version,
        },
      });
      if (s.passwordHash !== null) {
        await tx.customerCredential.create({
          data: { customerId: s.id, ...credentialRow(s), createdAt: s.createdAt },
        });
      }
      await tx.consent.createMany({ data: consents.map(consentRow) });
    });
  }

  async save(customer: Customer): Promise<void> {
    const s = customer.snapshot();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.customer.updateMany({
        where: { id: s.id, version: s.version },
        data: { ...profileRow(s), emailVerifiedAt: s.emailVerifiedAt, version: { increment: 1 } },
      });
      if (count === 0) throw new ConcurrencyConflictError('Customer', s.id);
      await this.upsertCredential(tx, s);
    });
  }

  async saveCredential(customer: Customer): Promise<void> {
    const s = customer.snapshot();
    await this.prisma.$transaction(async (tx) => {
      await tx.customer.update({ where: { id: s.id }, data: { emailVerifiedAt: s.emailVerifiedAt } });
      await this.upsertCredential(tx, s);
    });
  }

  private async upsertCredential(
    tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    s: CustomerProps,
  ): Promise<void> {
    if (s.passwordHash === null) return;
    const data = credentialRow(s);
    await tx.customerCredential.upsert({
      where: { customerId: s.id },
      create: { customerId: s.id, ...data },
      update: data,
    });
  }
}

type CustomerRow = NonNullable<Awaited<ReturnType<PrismaService['customer']['findUnique']>>> & {
  credential: {
    passwordHash: string;
    passwordUpdatedAt: Date;
    failedAttempts: number;
    lockedUntil: Date | null;
    lastLoginAt: Date | null;
  } | null;
};

function toCustomer(row: CustomerRow): Customer {
  return Customer.restore({
    id: row.id,
    email: row.email,
    emailNormalized: row.emailNormalized,
    emailVerifiedAt: row.emailVerifiedAt,
    phone: row.phone,
    firstName: row.firstName,
    lastName: row.lastName,
    document:
      row.documentType === null || row.documentType === 'other' || row.documentNumber === null
        ? null
        : { type: row.documentType as IdentityDocumentType, number: row.documentNumber },
    status: row.status,
    passwordHash: row.credential?.passwordHash ?? null,
    passwordUpdatedAt: row.credential?.passwordUpdatedAt ?? null,
    failedAttempts: row.credential?.failedAttempts ?? 0,
    lockedUntil: row.credential?.lockedUntil ?? null,
    lastLoginAt: row.credential?.lastLoginAt ?? null,
    createdAt: row.createdAt,
    version: row.version,
  });
}

function profileRow(s: CustomerProps) {
  return {
    firstName: s.firstName,
    lastName: s.lastName,
    phone: s.phone,
    documentType: s.document?.type ?? null,
    documentNumber: s.document?.number ?? null,
    customerType: s.document?.type === 'ruc' ? ('company' as const) : ('person' as const),
  };
}

function credentialRow(s: CustomerProps) {
  return {
    passwordHash: s.passwordHash!,
    passwordUpdatedAt: s.passwordUpdatedAt ?? s.createdAt,
    failedAttempts: s.failedAttempts,
    lockedUntil: s.lockedUntil,
    lastLoginAt: s.lastLoginAt,
  };
}

function consentRow(e: ConsentEvent) {
  return { ...e, ip: ip(e.ip) };
}

@Injectable()
export class PrismaCustomerRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async save(token: RefreshToken): Promise<void> {
    await this.prisma.customerRefreshToken.create({ data: refreshRow(token.snapshot()) });
  }

  async findByHash(tokenHash: string): Promise<RefreshToken | null> {
    const row = await this.prisma.customerRefreshToken.findUnique({ where: { tokenHash } });
    return row === null
      ? null
      : RefreshToken.restore({
          ...row,
          revokedReason: row.revokedReason as RefreshTokenRevocationReason | null,
        });
  }

  async saveRotation(current: RefreshToken, next: RefreshToken): Promise<boolean> {
    const revoked = current.snapshot();
    return this.prisma.$transaction(async (tx) => {
      // Condicional: solo gana el primer request que rota este token.
      const { count } = await tx.customerRefreshToken.updateMany({
        where: { id: current.id, revokedAt: null },
        data: { revokedAt: revoked.revokedAt, revokedReason: revoked.revokedReason },
      });
      if (count !== 1) return false;
      await tx.customerRefreshToken.create({ data: refreshRow(next.snapshot()) });
      return true;
    });
  }

  async revokeFamily(familyId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void> {
    await this.prisma.customerRefreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
  }

  async revokeAllForCustomer(
    customerId: string,
    reason: RefreshTokenRevocationReason,
    now: Date,
  ): Promise<void> {
    await this.prisma.customerRefreshToken.updateMany({
      where: { customerId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
  }
}

function refreshRow(p: RefreshTokenProps) {
  return { ...p, ip: ip(p.ip) };
}

/** Verificación de correo → `email_verifications`; restablecer contraseña → `password_resets`. */
@Injectable()
export class PrismaOneTimeTokenRepository implements OneTimeTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async save(kind: OneTimeTokenKind, token: OneTimeToken, requestedIp: string | null = null): Promise<void> {
    const { id, customerId, tokenHash, email, expiresAt, usedAt, createdAt } = token.snapshot();
    if (kind === 'email_verification') {
      await this.prisma.emailVerification.upsert({
        where: { id },
        create: { id, customerId, email, tokenHash, expiresAt, usedAt, createdAt },
        update: { usedAt },
      });
    } else {
      await this.prisma.passwordReset.upsert({
        where: { id },
        create: { id, customerId, tokenHash, expiresAt, usedAt, createdAt, requestedIp: ip(requestedIp) },
        update: { usedAt },
      });
    }
  }

  async findByHash(kind: OneTimeTokenKind, tokenHash: string): Promise<OneTimeToken | null> {
    if (kind === 'email_verification') {
      const row = await this.prisma.emailVerification.findUnique({ where: { tokenHash } });
      return row === null ? null : OneTimeToken.restore(row);
    }
    // El enlace se envía al correo vigente del cliente (el cambio de correo aún no existe).
    const row = await this.prisma.passwordReset.findUnique({
      where: { tokenHash },
      include: { customer: { select: { email: true } } },
    });
    if (row === null) return null;
    const { customer, requestedIp: _ip, ...props } = row;
    return OneTimeToken.restore({ ...props, email: customer.email });
  }

  async lastIssuedAt(kind: OneTimeTokenKind, customerId: string): Promise<Date | null> {
    const query = {
      where: { customerId },
      orderBy: { createdAt: 'desc' as const },
      select: { createdAt: true },
    };
    const row =
      kind === 'email_verification'
        ? await this.prisma.emailVerification.findFirst(query)
        : await this.prisma.passwordReset.findFirst(query);
    return row?.createdAt ?? null;
  }
}

@Injectable()
export class PrismaConsentRepository implements ConsentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async record(events: readonly ConsentEvent[]): Promise<void> {
    await this.prisma.consent.createMany({ data: events.map(consentRow) });
  }

  async history(customerId: string): Promise<ConsentEvent[]> {
    const rows = await this.prisma.consent.findMany({
      where: { customerId },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      customerId,
      purpose: row.purpose as ConsentPurpose,
      action: row.action,
      legalDocumentVersionId: row.legalDocumentVersionId,
      channel: row.channel,
      ip: row.ip,
      userAgent: row.userAgent,
      occurredAt: row.occurredAt,
    }));
  }

  async currentLegalVersion(documentCode: string, now: Date): Promise<string | null> {
    const version = await this.prisma.legalDocumentVersion.findFirst({
      where: {
        legalDocument: { code: documentCode },
        publishedAt: { not: null },
        effectiveFrom: { lte: now },
      },
      orderBy: { versionNumber: 'desc' },
      select: { id: true },
    });
    return version?.id ?? null;
  }
}

@Injectable()
export class PrismaLoginAttemptLog implements LoginAttemptLog {
  constructor(private readonly prisma: PrismaService) {}

  async record(attempt: Parameters<LoginAttemptLog['record']>[0]): Promise<void> {
    const { at, ...rest } = attempt;
    await this.prisma.customerLoginAttempt.create({
      data: { ...rest, email: rest.email.slice(0, 254), ip: ip(rest.ip), attemptedAt: at },
    });
  }
}
