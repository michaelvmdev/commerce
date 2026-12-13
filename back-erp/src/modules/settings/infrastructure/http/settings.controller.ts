import { Controller, Get, Param, Query } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  GetEffectiveSettingQuery,
  GetEffectiveSettingsQuery,
  type EffectiveSettings,
} from '../../application/queries';
import { valueOf, type Setting, type SettingKind } from '../../domain/setting';

class EffectiveDateQueryDto {
  @ApiPropertyOptional({
    description: 'Fecha (YYYY-MM-DD). Por defecto, hoy en Lima.',
    example: '2026-12-10',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date debe tener el formato YYYY-MM-DD' })
  date?: string;
}

class SettingParamsDto {
  @ApiProperty({ enum: ['tax_parameter', 'business_policy'] })
  @IsIn(['tax_parameter', 'business_policy'])
  kind!: SettingKind;

  @ApiProperty({ example: 'igv_rate' })
  @Matches(/^[a-z][a-z0-9_]{0,59}$/, { message: 'key inválida' })
  key!: string;
}

class SettingResponseDto {
  @ApiProperty({ enum: ['tax_parameter', 'business_policy'] }) kind!: SettingKind;
  @ApiProperty({ example: 'igv_rate' }) key!: string;
  @ApiProperty({ description: 'Número exacto como texto ("0.18") u objeto JSON', example: '0.18' })
  value!: unknown;
  @ApiProperty({ example: '2011-03-01' }) validFrom!: string;
  @ApiProperty({ nullable: true, type: String, example: null }) validTo!: string | null;
  @ApiProperty({ nullable: true, type: String }) notes!: string | null;

  static from(setting: Setting): SettingResponseDto {
    return Object.assign(new SettingResponseDto(), {
      kind: setting.kind,
      key: setting.key,
      value: valueOf(setting),
      validFrom: setting.validFrom,
      validTo: setting.validTo,
      notes: setting.notes,
    });
  }
}

class EffectiveSettingsResponseDto {
  @ApiProperty({ example: '2026-12-10' }) date!: string;
  @ApiProperty({ type: [SettingResponseDto] }) settings!: SettingResponseDto[];
}

/**
 * Lectura de parámetros vigentes: cualquier persona del personal autenticada.
 * La escritura (`erp:settings.manage`, con aprobación) llega en una próxima iteración.
 */
@ApiTags('settings')
@StaffAuth()
@Controller('settings')
export class SettingsController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get('effective')
  @ApiOkResponse({ type: EffectiveSettingsResponseDto })
  async effective(@Query() query: EffectiveDateQueryDto): Promise<EffectiveSettingsResponseDto> {
    const result = await this.queryBus.execute<GetEffectiveSettingsQuery, EffectiveSettings>(
      new GetEffectiveSettingsQuery(query.date),
    );
    return { date: result.date, settings: result.settings.map((s) => SettingResponseDto.from(s)) };
  }

  @Get(':kind/:key')
  @ApiOkResponse({ type: SettingResponseDto })
  async one(
    @Param() params: SettingParamsDto,
    @Query() query: EffectiveDateQueryDto,
  ): Promise<SettingResponseDto> {
    const result = await this.queryBus.execute(
      new GetEffectiveSettingQuery(params.kind, params.key, query.date),
    );
    return SettingResponseDto.from(unwrapOrThrow(result));
  }
}
