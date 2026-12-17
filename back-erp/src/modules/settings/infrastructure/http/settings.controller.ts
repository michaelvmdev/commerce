import { Body, Controller, Get, NotFoundException, Param, Put, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString, IsUrl, Length, Matches, MaxLength } from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { RequirePermissions, StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { GetCompanyQuery, UpdateCompanyCommand } from '../../application/company';
import { type CompanyProfile } from '../../domain/company';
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

class CompanyDto {
  @ApiProperty({ example: '20100070970', description: 'RUC del emisor (empieza con 10 o 20)' })
  @Matches(/^\d{11}$/, { message: 'ruc debe tener 11 dígitos' })
  ruc!: string;

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @Length(3, 200)
  legalName!: string;

  @ApiPropertyOptional({ maxLength: 200, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  tradeName?: string | null;

  @ApiProperty({ maxLength: 250 })
  @IsString()
  @Length(5, 250)
  fiscalAddress!: string;

  @ApiPropertyOptional({ maxLength: 254, nullable: true, type: String })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ maxLength: 20, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsUrl()
  @MaxLength(200)
  website?: string | null;
}

/**
 * Lectura de parámetros vigentes y de los datos de la empresa: cualquier persona del personal
 * autenticada. Los datos de la empresa los edita `erp:settings.manage`; la escritura de
 * parámetros (con aprobación) llega en una próxima iteración.
 */
@ApiTags('settings')
@StaffAuth()
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly commandBus: CommandBus,
  ) {}

  @Get('company')
  @ApiOkResponse({ type: CompanyDto, description: 'Datos de la empresa emisora de los comprobantes' })
  async company(): Promise<CompanyProfile> {
    const company: CompanyProfile | null = await this.queryBus.execute(new GetCompanyQuery());
    if (company === null) throw new NotFoundException('Aún no se registran los datos de la empresa');
    return company;
  }

  @Put('company')
  @RequirePermissions('erp:settings.manage')
  @ApiOkResponse({ type: CompanyDto })
  async updateCompany(@Body() body: CompanyDto): Promise<CompanyProfile> {
    const result: Result<CompanyProfile, DomainError> = await this.commandBus.execute(
      new UpdateCompanyCommand({
        ruc: body.ruc,
        legalName: body.legalName,
        tradeName: body.tradeName ?? null,
        fiscalAddress: body.fiscalAddress,
        email: body.email ?? null,
        phone: body.phone ?? null,
        website: body.website ?? null,
      }),
    );
    return unwrapOrThrow(result);
  }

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
