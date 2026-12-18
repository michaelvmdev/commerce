import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { PurgeRetainedDataHandler, RETENTION_AUDIT_LOG, RETENTION_STORE } from './application/purge';
import { RetentionMaintenanceController } from './infrastructure/http/retention.controller';
import { PrismaRetentionAuditLog, PrismaRetentionStore } from './infrastructure/persistence/prisma-retention';

/**
 * Retención y purga de datos (doc 17 §3.10): reglas en `domain/retention-policy.ts`, una corrida
 * diaria por Vercel Cron y el registro de cada corrida en `audit_logs`.
 */
@Module({
  imports: [CqrsModule],
  controllers: [RetentionMaintenanceController],
  providers: [
    PurgeRetainedDataHandler,
    { provide: RETENTION_STORE, useClass: PrismaRetentionStore },
    { provide: RETENTION_AUDIT_LOG, useClass: PrismaRetentionAuditLog },
  ],
})
export class RetentionModule {}
