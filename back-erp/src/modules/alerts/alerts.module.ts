import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { AppConfig } from '../../config/app-config';
import {
  ALERT_SOURCE,
  ALERTS_INBOX_URL,
  DIGEST_LOG,
  ErpAlertCalculator,
  GetMyStaffAlertsHandler,
  SendStaffAlertDigestsHandler,
  STAFF_DIRECTORY,
  STORE_ALERT_REPORTS,
  StaffAlertReportEvents,
} from './application/staff-alerts';
import {
  StaffAlertsController,
  StaffAlertsMaintenanceController,
} from './infrastructure/http/staff-alerts.controller';
import {
  PrismaAlertSource,
  PrismaDigestLog,
  PrismaStaffDirectory,
  PrismaStoreAlertReports,
} from './infrastructure/persistence/prisma-staff-alerts';

/**
 * Avisos al personal (ADR 0005, doc 17 §3.14): bandeja calculada al consultar, foto diaria de los
 * avisos de la tienda (`StaffAlertsReported`) y resumen diario por correo a cada persona.
 */
@Module({
  imports: [CqrsModule],
  controllers: [StaffAlertsController, StaffAlertsMaintenanceController],
  providers: [
    ErpAlertCalculator,
    GetMyStaffAlertsHandler,
    SendStaffAlertDigestsHandler,
    StaffAlertReportEvents,
    { provide: ALERT_SOURCE, useClass: PrismaAlertSource },
    { provide: STAFF_DIRECTORY, useClass: PrismaStaffDirectory },
    { provide: STORE_ALERT_REPORTS, useClass: PrismaStoreAlertReports },
    { provide: DIGEST_LOG, useClass: PrismaDigestLog },
    {
      provide: ALERTS_INBOX_URL,
      inject: [AppConfig],
      useFactory: (config: AppConfig) => new URL('/avisos', config.backofficeUrl).toString(),
    },
  ],
  exports: [StaffAlertReportEvents],
})
export class AlertsModule {}
