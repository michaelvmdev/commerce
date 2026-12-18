import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import {
  ALERT_SOURCE,
  EcommerceAlertCalculator,
  GetMyStaffAlertsHandler,
  ReportStaffAlertsHandler,
  STAFF_ALERT_REPORT_PUBLISHER,
} from './application/staff-alerts';
import {
  StaffAlertsController,
  StaffAlertsMaintenanceController,
} from './infrastructure/http/staff-alerts.controller';
import {
  PrismaAlertSource,
  PrismaStaffAlertReportPublisher,
} from './infrastructure/persistence/prisma-staff-alerts';

/**
 * Avisos al personal (ADR 0005, doc 17 §3.14): bandeja calculada al consultar y foto diaria
 * (`StaffAlertsReported`) para el resumen por correo que arma el ERP.
 */
@Module({
  imports: [CqrsModule],
  controllers: [StaffAlertsController, StaffAlertsMaintenanceController],
  providers: [
    EcommerceAlertCalculator,
    GetMyStaffAlertsHandler,
    ReportStaffAlertsHandler,
    { provide: ALERT_SOURCE, useClass: PrismaAlertSource },
    { provide: STAFF_ALERT_REPORT_PUBLISHER, useClass: PrismaStaffAlertReportPublisher },
  ],
})
export class AlertsModule {}
