import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiExcludeController, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { STAFF_ALERT_SEVERITIES } from '@commerce/contracts';
import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import { CurrentStaff, Public, StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import {
  GetMyStaffAlertsQuery,
  ReportStaffAlertsCommand,
  type StaffAlertReportView,
  type StaffAlertsView,
} from '../../application/staff-alerts';

class StaffAlertItemDto {
  @ApiProperty({ description: 'Id del documento (para enlazarlo)' })
  id!: string;
  @ApiProperty()
  label!: string;
  @ApiProperty({ nullable: true, description: 'Vencimiento o desde cuándo espera' })
  at!: string | null;
}

class StaffAlertDto {
  @ApiProperty({ example: 'returns.pending_approval' })
  code!: string;
  @ApiProperty({ enum: ['erp', 'ecommerce'] })
  system!: string;
  @ApiProperty({ enum: STAFF_ALERT_SEVERITIES })
  severity!: string;
  @ApiProperty({ example: 'ecommerce:returns.manage', description: 'Permiso con el que se atiende' })
  permission!: string;
  @ApiProperty({ example: '2 devoluciones por aprobar' })
  title!: string;
  @ApiProperty()
  count!: number;
  @ApiProperty({ nullable: true, description: 'La fecha más antigua de todos los casos' })
  oldestAt!: string | null;
  @ApiProperty({ type: [StaffAlertItemDto], description: 'Hasta 5 ejemplos' })
  items!: StaffAlertItemDto[];
}

class StaffAlertsDto {
  @ApiProperty()
  generatedAt!: string;
  @ApiProperty({ type: [StaffAlertDto] })
  alerts!: StaffAlertDto[];
}

/**
 * Bandeja de avisos de la tienda (ADR 0005): calculada al consultar y filtrada por los permisos
 * `ecommerce:` del JWT del personal. El BFF del backoffice la une con la del ERP.
 */
@ApiTags('backoffice · avisos')
@StaffAuth()
@Controller('backoffice/staff-alerts')
export class StaffAlertsController {
  constructor(private readonly queries: QueryBus) {}

  @Get()
  @ApiOkResponse({
    type: StaffAlertsDto,
    description: 'Avisos que puedo atender: más graves primero y, a igual gravedad, los más antiguos',
  })
  mine(@CurrentStaff() staff: AuthenticatedStaff): Promise<StaffAlertsView> {
    return this.queries.execute<GetMyStaffAlertsQuery, StaffAlertsView>(new GetMyStaffAlertsQuery(staff));
  }
}

/**
 * Foto diaria de avisos para el resumen por correo del ERP (`StaffAlertsReported`), para
 * **Vercel Cron** (`vercel.json`, 06:45 de Lima) con `Authorization: Bearer $CRON_SECRET`.
 */
@ApiExcludeController()
@Controller('internal/staff-alerts')
export class StaffAlertsMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('report')
  async report(@Headers('authorization') authorization?: string): Promise<StaffAlertReportView> {
    const secret = this.config.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<ReportStaffAlertsCommand, StaffAlertReportView>(
      new ReportStaffAlertsCommand(),
    );
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
