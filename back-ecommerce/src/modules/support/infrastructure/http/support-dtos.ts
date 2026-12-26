import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { type CustomerTicketView, type TicketDetail } from '../../application/support-commands';
import {
  type CustomerTicketSummary,
  type MessageView,
  type RelatedTicket,
  type TicketOrder,
  type TicketSummary,
} from '../../application/ports';
import { type SupportMetrics } from '../../domain/metrics';
import { type SlaState } from '../../domain/sla';
import {
  SUPPORT_LIMITS,
  TICKET_CATEGORIES,
  TICKET_CHANNELS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
} from '../../domain/ticket';

const nullable = (_o: object, value: unknown) => value !== null;
const SLA_STATES = ['on_time', 'due_soon', 'overdue', 'met', 'missed', 'paused'] as const;

// ─── Peticiones ──────────────────────────────────────────────────────────────

export class TicketIdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() ticketId!: string;
}

export class TicketTokenParamsDto {
  @ApiProperty({ description: 'Token del enlace del ticket (correo del invitado)' })
  @IsString()
  @Matches(/^\d{1,12}\.[0-9a-f]{32}$/)
  token!: string;
}

export class OpenTicketDto {
  @ApiProperty({ example: '¿Cuándo llega mi pedido?', minLength: 3, maxLength: 150 })
  @IsString()
  @MaxLength(SUPPORT_LIMITS.subjectMax)
  subject!: string;

  @ApiProperty({ enum: TICKET_CATEGORIES }) @IsIn(TICKET_CATEGORIES) category!: string;

  @ApiProperty({ maxLength: SUPPORT_LIMITS.bodyMax })
  @IsString()
  @MaxLength(SUPPORT_LIMITS.bodyMax)
  body!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Pedido sobre el que consulta (suyo o con su correo)' })
  @IsOptional()
  @IsUUID()
  orderId?: string;

  @ApiPropertyOptional({ description: 'Obligatorio sin cuenta' })
  @IsOptional()
  @IsString()
  @MaxLength(SUPPORT_LIMITS.nameMax)
  name?: string;

  @ApiPropertyOptional({ description: 'Obligatorio sin cuenta' })
  @IsOptional()
  @IsEmail()
  @MaxLength(SUPPORT_LIMITS.emailMax)
  email?: string;
}

export class RegisterTicketDto extends OpenTicketDto {
  @ApiProperty({ enum: ['whatsapp', 'phone'] }) @IsIn(['whatsapp', 'phone']) channel!: 'whatsapp' | 'phone';

  @ApiPropertyOptional({ format: 'uuid', description: 'Cliente con cuenta; si no, nombre y correo' })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ enum: TICKET_PRIORITIES }) @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: string;
}

export class MessageBodyDto {
  @ApiProperty({ maxLength: SUPPORT_LIMITS.bodyMax })
  @IsString()
  @MaxLength(SUPPORT_LIMITS.bodyMax)
  body!: string;
}

export class VersionDto {
  @ApiProperty({ description: 'Versión del ticket que se vio' }) @IsInt() @Min(0) version!: number;
}

export class StaffMessageDto extends VersionDto {
  @ApiProperty({ maxLength: SUPPORT_LIMITS.bodyMax })
  @IsString()
  @MaxLength(SUPPORT_LIMITS.bodyMax)
  body!: string;
}

export class StaffReplyDto extends StaffMessageDto {
  @ApiProperty({ enum: ['open', 'pending', 'solved'], description: 'Estado en que queda el ticket' })
  @IsIn(['open', 'pending', 'solved'])
  status!: 'open' | 'pending' | 'solved';
}

export class CustomerMessageDto extends StaffMessageDto {
  @ApiProperty({ enum: ['whatsapp', 'phone'] }) @IsIn(['whatsapp', 'phone']) channel!: 'whatsapp' | 'phone';
}

export class UpdateTicketDto extends VersionDto {
  @ApiPropertyOptional({ enum: TICKET_PRIORITIES }) @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: string;
  @ApiPropertyOptional({ enum: TICKET_CATEGORIES }) @IsOptional() @IsIn(TICKET_CATEGORIES) category?: string;

  @ApiPropertyOptional({
    enum: ['me'],
    nullable: true,
    description: '`me` = asignármelo; `null` = sin responsable; ausente = no cambia',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsIn(['me'])
  assignee?: 'me' | null;
}

export class TicketsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: [...TICKET_STATUSES, 'active'],
    description: '`active` = abiertos y en espera',
  })
  @IsOptional()
  @IsIn([...TICKET_STATUSES, 'active'])
  status?: (typeof TICKET_STATUSES)[number] | 'active';

  @ApiPropertyOptional({ enum: TICKET_PRIORITIES }) @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: string;
  @ApiPropertyOptional({ enum: TICKET_CATEGORIES }) @IsOptional() @IsIn(TICKET_CATEGORIES) category?: string;
  @ApiPropertyOptional({ enum: TICKET_CHANNELS }) @IsOptional() @IsIn(TICKET_CHANNELS) channel?: string;

  @ApiPropertyOptional({ enum: ['me', 'unassigned'] })
  @IsOptional()
  @IsIn(['me', 'unassigned'])
  assignee?: 'me' | 'unassigned';

  @ApiPropertyOptional({ enum: ['overdue', 'due_soon'] })
  @IsOptional()
  @IsIn(['overdue', 'due_soon'])
  deadline?: 'overdue' | 'due_soon';

  @ApiPropertyOptional({ description: 'Número (TCK-…), correo, nombre, asunto o número de pedido' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class MetricsQueryDto {
  @ApiProperty({ example: '2027-01', description: 'Mes de Lima' })
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  month!: string;
}

// ─── Respuestas ──────────────────────────────────────────────────────────────

export class OpenedTicketDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'TCK-000123' }) code!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Enlace del invitado para seguir la conversación',
  })
  accessToken!: string | null;
}

export class TicketVersionDto {
  @ApiProperty() version!: number;
}

export class SlaDto {
  @ApiProperty() dueAt!: Date;
  @ApiProperty({ enum: SLA_STATES }) state!: SlaState;
}

export class TicketSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'TCK-000123' }) code!: string;
  @ApiProperty({ enum: TICKET_CHANNELS }) channel!: string;
  @ApiProperty({ enum: TICKET_STATUSES }) status!: string;
  @ApiProperty({ enum: TICKET_CATEGORIES }) category!: string;
  @ApiProperty({ enum: TICKET_PRIORITIES }) priority!: string;
  @ApiProperty() subject!: string;
  @ApiProperty() requesterName!: string;
  @ApiProperty() requesterEmail!: string;
  @ApiProperty({ nullable: true, type: String }) customerId!: string | null;
  @ApiProperty({ nullable: true, type: Number }) orderNumber!: number | null;
  @ApiProperty({ nullable: true, type: String }) assigneeName!: string | null;
  @ApiProperty({ nullable: true, type: String }) assigneeStaffId!: string | null;
  @ApiProperty({ type: SlaDto }) firstResponse!: SlaDto;
  @ApiProperty({ type: SlaDto }) resolution!: SlaDto;
  @ApiProperty({ nullable: true, type: Date }) lastCustomerMessageAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) lastStaffMessageAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;

  static from(summary: TicketSummary): TicketSummaryDto {
    const { number: _number, ...rest } = summary;
    return Object.assign(new TicketSummaryDto(), rest);
  }
}

export class TicketListDto extends PageMetaDto {
  @ApiProperty({ type: [TicketSummaryDto] }) items!: TicketSummaryDto[];
}

export class MessageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['message', 'note', 'event'] }) kind!: string;
  @ApiProperty({ enum: ['customer', 'staff', 'system'] }) authorKind!: string;
  @ApiProperty() authorName!: string;
  @ApiProperty({ nullable: true, type: String }) staffId!: string | null;
  @ApiProperty({ enum: [...TICKET_CHANNELS, 'backoffice', 'system'] }) channel!: string;
  @ApiProperty({ description: 'Vacío si se anonimizó (ARCO)' }) body!: string;
  @ApiProperty({ nullable: true, type: Object, description: '`{type, from, to}` de un cambio' })
  event!: object | null;
  @ApiProperty({ nullable: true, enum: ['sent', 'duplicate', 'suppressed', 'failed'] })
  emailStatus!: string | null;
  @ApiProperty() redacted!: boolean;
  @ApiProperty() createdAt!: Date;

  static from(message: MessageView): MessageDto {
    return Object.assign(new MessageDto(), message);
  }
}

export class TicketDetailDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: TICKET_CHANNELS }) channel!: string;
  @ApiProperty({ enum: TICKET_STATUSES }) status!: string;
  @ApiProperty({ enum: TICKET_CATEGORIES }) category!: string;
  @ApiProperty({ enum: TICKET_PRIORITIES }) priority!: string;
  @ApiProperty() subject!: string;
  @ApiProperty() requester!: { customerId: string | null; name: string; email: string };
  @ApiProperty({ nullable: true, type: String }) assigneeStaffId!: string | null;
  @ApiProperty({ nullable: true, type: String }) assigneeName!: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByStaffId!: string | null;
  @ApiProperty({ nullable: true, type: String }) previousTicketId!: string | null;
  @ApiProperty({ type: SlaDto }) firstResponse!: SlaDto;
  @ApiProperty({ type: SlaDto }) resolution!: SlaDto;
  @ApiProperty({ nullable: true, type: Date }) firstRespondedAt!: Date | null;
  @ApiProperty({ description: 'Minutos hábiles que esperó al cliente' }) pausedMinutes!: number;
  @ApiProperty({ nullable: true, type: Date }) solvedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) closedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [MessageDto] }) messages!: MessageDto[];
  @ApiProperty({ nullable: true, type: Object }) order!: TicketOrder | null;
  @ApiProperty({ type: [Object] }) related!: RelatedTicket[];

  static from(detail: TicketDetail): TicketDetailDto {
    const t = detail.ticket;
    return Object.assign(new TicketDetailDto(), {
      id: t.id,
      code: t.code,
      channel: t.channel,
      status: t.status,
      category: t.category,
      priority: t.priority,
      subject: t.subject,
      requester: t.requester,
      assigneeStaffId: t.assigneeStaffId,
      assigneeName: t.assigneeName,
      createdByStaffId: t.createdByStaffId,
      previousTicketId: t.previousTicketId,
      firstResponse: detail.sla.firstResponse,
      resolution: detail.sla.resolution,
      firstRespondedAt: t.firstRespondedAt,
      pausedMinutes: t.pausedMinutes,
      solvedAt: t.solvedAt,
      closedAt: t.closedAt,
      createdAt: t.createdAt,
      version: t.version,
      messages: detail.messages.map(MessageDto.from),
      order: detail.order,
      related: [...detail.related],
    });
  }
}

export class CustomerTicketSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() subject!: string;
  @ApiProperty({ enum: TICKET_CATEGORIES }) category!: string;
  @ApiProperty({ enum: TICKET_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: Number }) orderNumber!: number | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;

  static from(summary: CustomerTicketSummary): CustomerTicketSummaryDto {
    return Object.assign(new CustomerTicketSummaryDto(), summary);
  }
}

export class CustomerTicketListDto extends PageMetaDto {
  @ApiProperty({ type: [CustomerTicketSummaryDto] }) items!: CustomerTicketSummaryDto[];
}

export class CustomerMessageViewDto {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'true si lo escribió la tienda' }) fromStore!: boolean;
  @ApiProperty() authorName!: string;
  @ApiProperty() body!: string;
  @ApiProperty() createdAt!: Date;
}

export class CustomerTicketDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() subject!: string;
  @ApiProperty({ enum: TICKET_CATEGORIES }) category!: string;
  @ApiProperty({ enum: TICKET_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: Number }) orderNumber!: number | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: [CustomerMessageViewDto] }) messages!: CustomerMessageViewDto[];

  static from(view: CustomerTicketView): CustomerTicketDto {
    return Object.assign(new CustomerTicketDto(), { ...view, messages: [...view.messages] });
  }
}

export class SupportMetricsDto {
  @ApiProperty({ example: '2027-01' }) month!: string;
  @ApiProperty() created!: number;
  @ApiProperty() solved!: number;
  @ApiProperty() firstResponded!: number;
  @ApiProperty({ nullable: true, type: Number }) firstResponseOnTimePercent!: number | null;
  @ApiProperty({ nullable: true, type: Number }) resolutionOnTimePercent!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Mediana en minutos hábiles' })
  medianFirstResponseMinutes!: number | null;
  @ApiProperty({ type: Object }) byCategory!: Record<string, number>;
  @ApiProperty({ type: Object }) byChannel!: Record<string, number>;

  static from(metrics: SupportMetrics & { month: string }): SupportMetricsDto {
    return Object.assign(new SupportMetricsDto(), metrics);
  }
}

export class AutoCloseRunDto {
  @ApiProperty() checked!: number;
  @ApiProperty() closed!: number;
}
