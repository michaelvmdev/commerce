import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { type IdentityDocumentType } from '@commerce/peru';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import {
  type ComplaintDetail,
  type DeadlineFilter,
  type FiledComplaint,
  type PublicComplaintView,
} from '../../application/complaint-commands';
import { type ComplaintSummary } from '../../application/ports';
import {
  COMPLAINT_KINDS,
  COMPLAINT_STATUSES,
  type ComplaintKind,
  type ComplaintSheet,
  type ComplaintStatus,
  type DeadlineState,
  GOOD_TYPES,
  type GoodType,
  IDENTITY_DOCUMENT_TYPES,
  RESPONSE_CHANNELS,
  type ResponseChannel,
} from '../../domain/complaint';

const nullable = (_o: object, value: unknown) => value !== null && value !== undefined;
const DEADLINE_STATES: readonly DeadlineState[] = [
  'on_time',
  'due_soon',
  'overdue',
  'answered_on_time',
  'answered_late',
];

// ─── Tienda ───────────────────────────────────────────────────────────────────

class ComplaintConsumerDto {
  @ApiProperty({ example: 'Ana Pérez Torres' }) @IsString() @MaxLength(400) name!: string;
  @ApiProperty({ enum: IDENTITY_DOCUMENT_TYPES })
  @IsIn(IDENTITY_DOCUMENT_TYPES)
  documentType!: IdentityDocumentType;
  @ApiProperty({ example: '12345678' }) @IsString() @MaxLength(20) documentNumber!: string;
  @ApiProperty({ example: 'Av. Arequipa 123, Lince, Lima' }) @IsString() @MaxLength(500) address!: string;
  @ApiPropertyOptional({ nullable: true, example: '987654321' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(30)
  phone?: string | null;
  @ApiProperty({ example: 'ana@example.com', description: 'Allí se envía la constancia' })
  @IsString()
  @MaxLength(254)
  email!: string;
  @ApiPropertyOptional({
    default: false,
    description: 'Menor de edad: la presenta su padre, madre o apoderado',
  })
  @IsOptional()
  @IsBoolean()
  isMinor?: boolean;
  @ApiPropertyOptional({
    nullable: true,
    example: 'Luis Pérez',
    description: 'Obligatorio si es menor de edad',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(400)
  guardianName?: string | null;
}

class ComplaintGoodDto {
  @ApiProperty({ enum: GOOD_TYPES }) @IsIn(GOOD_TYPES) type!: GoodType;
  @ApiProperty({ example: 'Polo básico rojo talla M' }) @IsString() @MaxLength(1000) description!: string;
  @ApiPropertyOptional({ nullable: true, example: 4_990, description: 'Céntimos; opcional' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  @Min(0)
  amountClaimedCents?: number | null;
  @ApiPropertyOptional({ nullable: true, example: '10023', description: 'Opcional: nunca se exige' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(40)
  orderNumber?: string | null;
}

/** Hoja de reclamación: no exige cuenta ni número de pedido (doc 06 §6.3). */
export class FileComplaintRequestDto {
  @ApiProperty({
    enum: COMPLAINT_KINDS,
    description: 'claim = reclamo (producto o servicio); grievance = queja (atención)',
  })
  @IsIn(COMPLAINT_KINDS)
  kind!: ComplaintKind;
  @ApiProperty({ type: ComplaintConsumerDto })
  @ValidateNested()
  @Type(() => ComplaintConsumerDto)
  consumer!: ComplaintConsumerDto;
  @ApiProperty({ type: ComplaintGoodDto })
  @ValidateNested()
  @Type(() => ComplaintGoodDto)
  good!: ComplaintGoodDto;
  @ApiProperty({ example: 'El polo llegó con una costura rota.' })
  @IsString()
  @MaxLength(10_000)
  detail!: string;
  @ApiProperty({ example: 'Que me lo cambien por uno nuevo.' })
  @IsString()
  @MaxLength(10_000)
  consumerRequest!: string;
  @ApiProperty({ enum: RESPONSE_CHANNELS, description: 'Dónde quiere recibir la respuesta' })
  @IsIn(RESPONSE_CHANNELS)
  responseChannel!: ResponseChannel;

  static toSheet(body: FileComplaintRequestDto): ComplaintSheet {
    return {
      kind: body.kind,
      consumer: {
        name: body.consumer.name,
        documentType: body.consumer.documentType,
        documentNumber: body.consumer.documentNumber,
        address: body.consumer.address,
        phone: body.consumer.phone ?? null,
        email: body.consumer.email,
        isMinor: body.consumer.isMinor ?? false,
        guardianName: body.consumer.guardianName ?? null,
      },
      good: {
        type: body.good.type,
        description: body.good.description,
        amountClaimedCents: body.good.amountClaimedCents ?? null,
        orderNumber: body.good.orderNumber ?? null,
      },
      detail: body.detail,
      consumerRequest: body.consumerRequest,
      responseChannel: body.responseChannel,
    };
  }
}

export class FiledComplaintResponseDto {
  @ApiProperty({ example: '2026-000123', description: 'Correlativo de la hoja' }) code!: string;
  @ApiProperty({ enum: COMPLAINT_KINDS }) kind!: ComplaintKind;
  @ApiProperty() filedAt!: Date;
  @ApiProperty({ example: '2027-01-07', description: 'Fecha límite de respuesta (15 días hábiles)' })
  dueOn!: string;
  @ApiProperty({ description: 'false si el correo con la constancia falló (se reenviará)' })
  acknowledgmentSent!: boolean;

  static from(filed: FiledComplaint): FiledComplaintResponseDto {
    const { code, kind, filedAt, dueOn, acknowledgmentSent } = filed;
    return { code, kind, filedAt, dueOn, acknowledgmentSent };
  }
}

export class LookupComplaintRequestDto {
  @ApiProperty({ example: '2026-000123' }) @IsString() @MaxLength(20) code!: string;
  @ApiProperty({ example: 'ana@example.com', description: 'El correo con que se registró' })
  @IsString()
  @MaxLength(254)
  email!: string;
}

export class PublicComplaintResponseDto {
  @ApiProperty() code!: string;
  @ApiProperty({ enum: COMPLAINT_KINDS }) kind!: ComplaintKind;
  @ApiProperty({ enum: COMPLAINT_STATUSES }) status!: ComplaintStatus;
  @ApiProperty() filedAt!: Date;
  @ApiProperty() dueOn!: string;
  @ApiProperty({ nullable: true, type: String }) response!: string | null;
  @ApiProperty({ nullable: true, type: Date }) respondedAt!: Date | null;

  static from(view: PublicComplaintView): PublicComplaintResponseDto {
    return { ...view };
  }
}

// ─── Backoffice ───────────────────────────────────────────────────────────────

export class ComplaintParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() complaintId!: string;
}

export class ListComplaintsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: COMPLAINT_STATUSES })
  @IsOptional()
  @IsIn(COMPLAINT_STATUSES)
  status?: ComplaintStatus;
  @ApiPropertyOptional({ enum: COMPLAINT_KINDS }) @IsOptional() @IsIn(COMPLAINT_KINDS) kind?: ComplaintKind;
  @ApiPropertyOptional({ description: 'Correlativo, parte del correo o del nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
  @ApiPropertyOptional({
    enum: ['overdue', 'due_soon'],
    description: 'Sin responder: vencidas, o que vencen hoy o en los próximos 3 días',
  })
  @IsOptional()
  @IsIn(['overdue', 'due_soon'])
  deadline?: DeadlineFilter;
}

class ComplaintSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: COMPLAINT_KINDS }) kind!: ComplaintKind;
  @ApiProperty({ enum: COMPLAINT_STATUSES }) status!: ComplaintStatus;
  @ApiProperty() consumerName!: string;
  @ApiProperty() consumerEmail!: string;
  @ApiProperty({ nullable: true, type: String }) orderNumber!: string | null;
  @ApiProperty() filedAt!: Date;
  @ApiProperty() dueOn!: string;
  @ApiProperty({ nullable: true, type: Date }) respondedAt!: Date | null;
  @ApiProperty({ enum: DEADLINE_STATES, description: 'Semáforo del plazo' }) deadline!: DeadlineState;
  @ApiProperty({ nullable: true, type: Number, description: 'Días calendario restantes (negativo: vencida)' })
  daysLeft!: number | null;
}

export class ComplaintListResponseDto extends PageMetaDto {
  @ApiProperty({ type: [ComplaintSummaryDto] }) items!: ComplaintSummaryDto[];

  static from(
    result: { items: ComplaintSummary[]; total: number },
    query: { page: number; pageSize: number },
  ): ComplaintListResponseDto {
    return { page: query.page, pageSize: query.pageSize, total: result.total, items: result.items };
  }
}

class DeadlineDto {
  @ApiProperty({ enum: DEADLINE_STATES }) state!: DeadlineState;
  @ApiProperty({ nullable: true, type: Number }) daysLeft!: number | null;
}

export class ComplaintDetailResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: COMPLAINT_KINDS }) kind!: ComplaintKind;
  @ApiProperty({ enum: COMPLAINT_STATUSES }) status!: ComplaintStatus;
  @ApiProperty({ type: ComplaintConsumerDto }) consumer!: ComplaintSheet['consumer'];
  @ApiProperty({ type: ComplaintGoodDto }) good!: ComplaintSheet['good'];
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'Pedido con ese número, si existe',
  })
  orderId!: string | null;
  @ApiProperty() detail!: string;
  @ApiProperty() consumerRequest!: string;
  @ApiProperty({ enum: RESPONSE_CHANNELS }) responseChannel!: ResponseChannel;
  @ApiProperty() filedAt!: Date;
  @ApiProperty() dueOn!: string;
  @ApiProperty({ type: DeadlineDto }) deadline!: DeadlineDto;
  @ApiProperty({ nullable: true, type: Date }) acknowledgmentSentAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) response!: string | null;
  @ApiProperty({ nullable: true, type: Date }) respondedAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) respondedByStaffId!: string | null;
  @ApiProperty({ nullable: true, type: Date }) responseSentAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) closedAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) ip!: string | null;
  @ApiProperty({ description: 'Enviarla en cada cambio (409 si cambió)' }) version!: number;

  static from(detail: ComplaintDetail): ComplaintDetailResponseDto {
    const { sheet, year: _year, sequence: _sequence, userAgent: _userAgent, ...rest } = detail;
    return { ...rest, ...sheet };
  }
}

export class ComplaintVersionRequestDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
}

export class RespondToComplaintRequestDto extends ComplaintVersionRequestDto {
  @ApiProperty({ example: 'Lamentamos lo ocurrido. Le enviaremos un polo nuevo sin costo.' })
  @IsString()
  @MaxLength(20_000)
  response!: string;
}

export class ComplaintChangeResponseDto {
  @ApiProperty() version!: number;
  @ApiPropertyOptional({ description: 'Solo al responder: si salió el correo con la respuesta' })
  responseSent?: boolean;
  @ApiPropertyOptional({ description: 'Solo al reenviar un correo' })
  sentAt?: Date;
}
