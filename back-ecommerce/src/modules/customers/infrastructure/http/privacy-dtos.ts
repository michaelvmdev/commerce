import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  Min,
} from 'class-validator';
import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { type DataSubjectRequestView } from '../../application/privacy';
import { type DataSubjectRequestRow } from '../../application/privacy-ports';
import {
  DATA_SUBJECT_REQUEST_CHANNELS,
  DATA_SUBJECT_REQUEST_LIMITS,
  DATA_SUBJECT_REQUEST_STATUSES,
  DATA_SUBJECT_REQUEST_TYPES,
  type DataSubjectRequestChannel,
  type DataSubjectRequestStatus,
  type DataSubjectRequestType,
} from '../../domain/data-subject-request';

export class CancelAccountRequestDto {
  @ApiProperty({ description: 'La contraseña actual: eliminar la cuenta exige volver a identificarse' })
  @IsString()
  @Length(1, 128)
  password!: string;
  @ApiPropertyOptional({
    maxLength: DATA_SUBJECT_REQUEST_LIMITS.detailsMax,
    description: 'Motivo (opcional)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(DATA_SUBJECT_REQUEST_LIMITS.detailsMax)
  reason?: string;
}

export class CancelAccountResponseDto {
  @ApiProperty({ format: 'uuid', description: 'Solicitud de cancelación registrada (constancia)' })
  requestId!: string;
}

export class DataRequestParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() requestId!: string;
}

export class ListDataRequestsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DATA_SUBJECT_REQUEST_STATUSES })
  @IsOptional()
  @IsIn(DATA_SUBJECT_REQUEST_STATUSES)
  status?: DataSubjectRequestStatus;
  @ApiPropertyOptional({ enum: DATA_SUBJECT_REQUEST_TYPES })
  @IsOptional()
  @IsIn(DATA_SUBJECT_REQUEST_TYPES)
  type?: DataSubjectRequestType;
  @ApiPropertyOptional({ description: 'Solo las abiertas con el plazo vencido' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  overdue?: boolean;
  @ApiPropertyOptional({ description: 'Parte del correo' })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  q?: string;
}

class DataRequestSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) customerId!: string | null;
  @ApiProperty() email!: string;
  @ApiProperty({ enum: DATA_SUBJECT_REQUEST_TYPES }) type!: DataSubjectRequestType;
  @ApiProperty({ enum: DATA_SUBJECT_REQUEST_CHANNELS }) channel!: string;
  @ApiProperty({ enum: DATA_SUBJECT_REQUEST_STATUSES }) status!: DataSubjectRequestStatus;
  @ApiProperty({ description: 'Fecha límite (Lima)' }) dueOn!: string;
  @ApiProperty() overdue!: boolean;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) completedAt!: Date | null;
}

export class DataRequestListResponseDto extends PageMetaDto {
  @ApiProperty({ type: [DataRequestSummaryDto] }) items!: DataRequestSummaryDto[];

  static from(
    result: { items: (DataSubjectRequestRow & { overdue: boolean })[]; total: number },
    query: { page: number; pageSize: number },
  ): DataRequestListResponseDto {
    return { page: query.page, pageSize: query.pageSize, total: result.total, items: result.items };
  }
}

export class DataRequestDetailResponseDto extends DataRequestSummaryDto {
  @ApiProperty({ enum: DATA_SUBJECT_REQUEST_CHANNELS }) declare channel: DataSubjectRequestChannel;
  @ApiProperty({ nullable: true, type: String }) details!: string | null;
  @ApiProperty({ nullable: true, type: String }) response!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) handledByStaffId!: string | null;
  @ApiProperty({ description: 'Enviarla en cada cambio (409 si cambió)' }) version!: number;

  static from(view: DataSubjectRequestView): DataRequestDetailResponseDto {
    return { ...view };
  }
}

export class RegisterDataRequestDto {
  @ApiProperty({ enum: DATA_SUBJECT_REQUEST_TYPES })
  @IsIn(DATA_SUBJECT_REQUEST_TYPES)
  type!: DataSubjectRequestType;
  @ApiProperty({
    example: 'ana.torres@correo.pe',
    description: 'Correo del titular (se vincula a su cuenta)',
  })
  @IsString()
  @MaxLength(254)
  email!: string;
  @ApiPropertyOptional({
    maxLength: DATA_SUBJECT_REQUEST_LIMITS.detailsMax,
    description: 'Lo que pide y por dónde llegó',
  })
  @IsOptional()
  @IsString()
  @MaxLength(DATA_SUBJECT_REQUEST_LIMITS.detailsMax)
  details?: string;
}

export class DataRequestVersionDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
}

export class CloseDataRequestDto extends DataRequestVersionDto {
  @ApiProperty({
    minLength: DATA_SUBJECT_REQUEST_LIMITS.responseMin,
    maxLength: DATA_SUBJECT_REQUEST_LIMITS.responseMax,
    description: 'Respuesta al titular (constancia)',
  })
  @IsString()
  @MaxLength(DATA_SUBJECT_REQUEST_LIMITS.responseMax)
  response!: string;
}

export class DataRequestChangeResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: DATA_SUBJECT_REQUEST_STATUSES }) status!: DataSubjectRequestStatus;
  @ApiPropertyOptional({ description: 'Al registrar: fecha límite (Lima)' }) dueOn?: string;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'Al registrar: cuenta vinculada' })
  customerId?: string | null;
}
