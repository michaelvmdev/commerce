import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  AssignComplaintCaseCommand,
  type ComplaintCaseListRow,
  type ComplaintCaseView,
  GetComplaintCaseQuery,
  ListComplaintCasesQuery,
  RecordComplaintActionCommand,
} from '../../application/complaint-commands';
import { type AssigneeFilter } from '../../application/ports';
import {
  CASE_LIMITS,
  CASE_STATUSES,
  type CaseStatus,
  type ComplaintKind,
  MANUAL_ACTION_KINDS,
  type ManualActionKind,
} from '../../domain/complaint-case';

const MANAGE = 'erp:complaints.manage';
const KINDS: readonly ComplaintKind[] = ['claim', 'grievance'];
const DEADLINES = ['overdue', 'due_soon'] as const;
const nullable = (_o: object, value: unknown) => value !== null;

class ComplaintCaseQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Correlativo, nombre, correo o documento del consumidor, o número de pedido',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: CASE_STATUSES })
  @IsOptional()
  @IsIn(CASE_STATUSES)
  status?: CaseStatus;

  @ApiPropertyOptional({ enum: KINDS })
  @IsOptional()
  @IsIn(KINDS)
  kind?: ComplaintKind;

  @ApiPropertyOptional({ description: '`me`, `unassigned` o el id de un usuario' })
  @IsOptional()
  @ValidateIf((o: ComplaintCaseQueryDto) => o.assignee !== 'me' && o.assignee !== 'unassigned')
  @IsUUID()
  assignee?: string;

  @ApiPropertyOptional({ enum: DEADLINES, description: 'Sin responder: vencidas o por vencer (≤ 3 días)' })
  @IsOptional()
  @IsIn(DEADLINES)
  deadline?: (typeof DEADLINES)[number];
}

class AssignDto {
  @ApiProperty({ description: 'Versión que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ format: 'uuid', nullable: true, description: 'null quita el responsable' })
  @ValidateIf(nullable)
  @IsUUID()
  userId!: string | null;
}

class ActionDto {
  @ApiProperty({
    enum: MANUAL_ACTION_KINDS,
    description: '`note` interna, `contact` con el consumidor, `remedy` ofrecido',
  })
  @IsIn(MANUAL_ACTION_KINDS)
  kind!: ManualActionKind;

  @ApiProperty({ minLength: CASE_LIMITS.noteMin, maxLength: CASE_LIMITS.noteMax })
  @IsString()
  @MinLength(CASE_LIMITS.noteMin)
  @MaxLength(CASE_LIMITS.noteMax)
  note!: string;
}

/**
 * Gestión interna del Libro de Reclamaciones (doc 06 §6.3): la hoja y la respuesta viven en la
 * tienda (`/backoffice/complaints` de back-ecommerce); aquí, la bandeja con semáforo, el
 * responsable y el historial de acciones.
 */
@ApiTags('complaints')
@Controller('complaints')
@StaffAuth()
export class ComplaintsController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(MANAGE)
  @ApiOkResponse({
    description: 'Bandeja: sin responder primero, por vencimiento, con el semáforo del plazo',
  })
  async list(
    @Query() query: ComplaintCaseQueryDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ items: ComplaintCaseListRow[]; total: number; page: number; pageSize: number }> {
    const assignee: AssigneeFilter =
      query.assignee === undefined
        ? { kind: 'any' }
        : query.assignee === 'unassigned'
          ? { kind: 'unassigned' }
          : { kind: 'user', userId: query.assignee === 'me' ? staff.userId : query.assignee };
    const result: { items: ComplaintCaseListRow[]; total: number } = await this.queryBus.execute(
      new ListComplaintCasesQuery({
        status: query.status ?? null,
        kind: query.kind ?? null,
        assignee,
        deadline: query.deadline ?? null,
        q: query.q ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get(':id')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({
    description: 'Hoja completa, estado en la tienda, respuesta, responsable, plazo e historial',
  })
  async get(@Param('id') id: string): Promise<ComplaintCaseView> {
    const result: Result<ComplaintCaseView, DomainError> = await this.queryBus.execute(
      new GetComplaintCaseQuery(id),
    );
    return unwrapOrThrow(result);
  }

  @Post(':id/assignment')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ description: 'Asigna (o quita) el responsable; queda en el historial' })
  async assign(
    @Param('id') id: string,
    @Body() body: AssignDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ComplaintCaseView> {
    const result: Result<ComplaintCaseView, DomainError> = await this.commandBus.execute(
      new AssignComplaintCaseCommand(id, body.version, body.userId, staff),
    );
    return unwrapOrThrow(result);
  }

  @Post(':id/actions')
  @HttpCode(201)
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ description: 'Registra una nota, un contacto o un remedio (solo inserción)' })
  async record(
    @Param('id') id: string,
    @Body() body: ActionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ComplaintCaseView> {
    const result: Result<ComplaintCaseView, DomainError> = await this.commandBus.execute(
      new RecordComplaintActionCommand(id, body.kind, body.note, staff),
    );
    return unwrapOrThrow(result);
  }
}
