import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsDefined,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { GetCompanyQuery, UpdateCompanyCommand } from '../../application/company';
import {
  CreateSettingVersionCommand,
  type EcommerceSyncResult,
  PublishEcommerceSettingsCommand,
} from '../../application/setting-versions';
import { type CompanyProfile } from '../../domain/company';
import {
  GetEffectiveSettingQuery,
  GetEffectiveSettingsQuery,
  ListSettingVersionsQuery,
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

class SettingVersionDto {
  @ApiProperty({
    description:
      'Parámetro tributario: número ≥ 0 (o texto decimal "0.18") u objeto JSON. Política: cualquier JSON.',
    example: 0.18,
  })
  @IsDefined()
  value!: unknown;

  @ApiProperty({ example: '2027-01-01', description: 'Desde cuándo rige (fecha de Lima, hoy o después)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'validFrom debe tener el formato YYYY-MM-DD' })
  validFrom!: string;

  @ApiPropertyOptional({ nullable: true, type: String, description: 'Último día de vigencia (inclusivo)' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'validTo debe tener el formato YYYY-MM-DD' })
  validTo?: string | null;

  @ApiProperty({ description: 'Motivo del cambio (queda en la auditoría)', maxLength: 500 })
  @IsString()
  @Length(3, 500)
  notes!: string;
}

class EcommerceSyncResponseDto {
  @ApiProperty({ type: [String], example: ['igv_rate', 'return_window_days'] }) keys!: string[];
  @ApiProperty({ description: 'Si se enviaron los datos de la empresa' }) company!: boolean;
}

/**
 * Lectura de parámetros vigentes y de los datos de la empresa: cualquier persona del personal
 * autenticada. Los datos de la empresa y las versiones de parámetros los edita
 * `erp:settings.manage`, con auditoría; lo que usa la tienda se le envía por eventos.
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
  async updateCompany(
    @Body() body: CompanyDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<CompanyProfile> {
    const result: Result<CompanyProfile, DomainError> = await this.commandBus.execute(
      new UpdateCompanyCommand(
        {
          ruc: body.ruc,
          legalName: body.legalName,
          tradeName: body.tradeName ?? null,
          fiscalAddress: body.fiscalAddress,
          email: body.email ?? null,
          phone: body.phone ?? null,
          website: body.website ?? null,
        },
        staff.userId,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Post('ecommerce-sync')
  @HttpCode(200)
  @RequirePermissions('erp:settings.manage')
  @ApiOkResponse({
    type: EcommerceSyncResponseDto,
    description: 'Reenvía a la tienda sus parámetros y la empresa',
  })
  ecommerceSync(): Promise<EcommerceSyncResult> {
    return this.commandBus.execute(new PublishEcommerceSettingsCommand());
  }

  @Post(':kind/:key/versions')
  @RequirePermissions('erp:settings.manage')
  @ApiCreatedResponse({ type: SettingResponseDto, description: 'Versión programada' })
  async createVersion(
    @Param() params: SettingParamsDto,
    @Body() body: SettingVersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<SettingResponseDto> {
    const result: Result<Setting, DomainError> = await this.commandBus.execute(
      new CreateSettingVersionCommand(
        {
          kind: params.kind,
          key: params.key,
          value: body.value,
          validFrom: body.validFrom,
          validTo: body.validTo ?? null,
          notes: body.notes,
        },
        staff.userId,
      ),
    );
    return SettingResponseDto.from(unwrapOrThrow(result));
  }

  @Get('effective')
  @ApiOkResponse({ type: EffectiveSettingsResponseDto })
  async effective(@Query() query: EffectiveDateQueryDto): Promise<EffectiveSettingsResponseDto> {
    const result = await this.queryBus.execute<GetEffectiveSettingsQuery, EffectiveSettings>(
      new GetEffectiveSettingsQuery(query.date),
    );
    return { date: result.date, settings: result.settings.map((s) => SettingResponseDto.from(s)) };
  }

  @Get(':kind/:key/versions')
  @ApiOkResponse({ type: [SettingResponseDto], description: 'Historial: pasadas, vigente y futuras' })
  async versions(@Param() params: SettingParamsDto): Promise<SettingResponseDto[]> {
    const versions = await this.queryBus.execute<ListSettingVersionsQuery, Setting[]>(
      new ListSettingVersionsQuery(params.kind, params.key),
    );
    return versions.map((s) => SettingResponseDto.from(s));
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
