import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, UnauthorizedException } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiExcludeController, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { STAFF_ALERT_SEVERITIES } from '@commerce/contracts';
import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import { CurrentStaff, Public, StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import {
  type DigestRun,
  GetMyStaffAlertsQuery,
  SendStaffAlertDigestsCommand,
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
  @ApiProperty({ example: 'complaints.overdue' })
  code!: string;
  @ApiProperty({ enum: ['erp', 'ecommerce'] })
  system!: string;
  @ApiProperty({ enum: STAFF_ALERT_SEVERITIES })
  severity!: string;
  @ApiProperty({ example: 'erp:complaints.manage', description: 'Permiso con el que se atiende' })
  permission!: string;
  @ApiProperty({ example: '2 hojas de reclamación vencidas sin responder' })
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
 * Bandeja de avisos del ERP (ADR 0005): lo que el personal debe atender, calculado al consultar
 * y filtrado por los permisos del JWT. El BFF del backoffice la une con la de la tienda
 * (`GET /api/v1/backoffice/staff-alerts` de back-ecommerce).
 */
@ApiTags('staff-alerts')
@Controller('staff-alerts')
@StaffAuth()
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
 * Resumen diario por correo para **Vercel Cron** (`vercel.json`, 07:00 de Lima), con
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/staff-alerts')
export class StaffAlertsMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('digest')
  async digest(@Headers('authorization') authorization?: string): Promise<DigestRun> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<SendStaffAlertDigestsCommand, DigestRun>(new SendStaffAlertDigestsCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
