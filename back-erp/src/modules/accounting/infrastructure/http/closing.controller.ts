import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseFilePipeBuilder,
  type PipeTransform,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DomainError, err } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  CancelManualEntryCommand,
  CreateManualEntryCommand,
  GetClosingChecklistQuery,
  GetManualEntryQuery,
  ImportManualEntryCommand,
  ListManualEntriesQuery,
  PostManualEntryCommand,
  type RevaluationResult,
  RevalueForeignCurrencyCommand,
  SubmitManualEntryCommand,
  UpdateManualEntryCommand,
} from '../../application/closing';
import { type ManualEntryView, type Page } from '../../application/ports';
import { type ChecklistItem } from '../../domain/closing-checklist';
import { parsePeriod } from '../../domain/ledger';
import {
  MANUAL_ENTRY_KINDS,
  MANUAL_LINES_MAX,
  type ManualEntryInput,
  type ManualEntryKind,
  type ManualEntryStatus,
  manualNumber,
} from '../../domain/manual-entry';
import { MANUAL_ENTRY_COLUMNS, manualEntryTemplate } from '../../domain/manual-entry-sheet';

const READ = 'erp:accounting.read';
const POST = 'erp:accounting.post';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ['draft', 'pending_approval', 'approved', 'posted', 'cancelled'] as const;
const BOM = String.fromCharCode(0xfeff);
const MAX_FILE_BYTES = 1024 * 1024;

const periodOrThrow = (text: string) => unwrapOrThrow(parsePeriod(text));

class ManualEntryIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      unwrapOrThrow(
        err(DomainError.notFound('accounting.manual_entry_not_found', 'El asiento manual no existe')),
      );
    }
    return value;
  }
}

interface UploadedCsv {
  readonly buffer: Buffer;
}

class PartyDto {
  @ApiProperty({ example: '6', description: '1 DNI, 4 CE, 6 RUC, 7 pasaporte, 0 otros' })
  @IsString()
  @MaxLength(2)
  docType!: string;
  @ApiProperty({ example: '20100070970' }) @IsString() @MaxLength(20) docNumber!: string;
  @ApiProperty({ example: 'Proveedor SAC' }) @IsString() @MaxLength(200) name!: string;
}

class DocumentDto {
  @ApiProperty({ example: '01' }) @IsString() @MaxLength(2) typeCode!: string;
  @ApiProperty({ example: 'F001' }) @IsString() @MaxLength(20) series!: string;
  @ApiProperty({ example: '123' }) @IsString() @MaxLength(20) number!: string;
  @ApiProperty({ example: '2026-11-02' }) @Matches(ISO_DATE) date!: string;
}

class ManualLineDto {
  @ApiProperty({ example: '6211' }) @IsString() @MaxLength(20) accountCode!: string;
  @ApiProperty({ minimum: 0, description: 'Céntimos al debe (0 si va al haber)' })
  @IsInt()
  @Min(0)
  @Max(1_000_000_000_000)
  debitCents!: number;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(1_000_000_000_000) creditCents!: number;
  @ApiPropertyOptional({ enum: ['PEN', 'USD'], default: 'PEN' })
  @IsOptional()
  @IsIn(['PEN', 'USD'])
  currency?: 'PEN' | 'USD';
  @ApiPropertyOptional({ description: 'Céntimos de dólar (solo USD)' })
  @IsOptional()
  @IsInt()
  foreignAmountCents?: number;
  @ApiPropertyOptional({ example: '3.745', description: 'Tipo de cambio (solo USD)' })
  @IsOptional()
  @IsString()
  @MaxLength(14)
  exchangeRate?: string;
  @ApiPropertyOptional({ type: PartyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PartyDto)
  party?: PartyDto;
  @ApiPropertyOptional({ type: DocumentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DocumentDto)
  document?: DocumentDto;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() costCenterId?: string;
  @ApiPropertyOptional({ maxLength: 250 }) @IsOptional() @IsString() @MaxLength(250) description?: string;
}

class ManualEntryDto {
  @ApiProperty({
    enum: MANUAL_ENTRY_KINDS,
    description: '`opening` va al diario APE, periodo 0 (1 de enero)',
  })
  @IsIn(MANUAL_ENTRY_KINDS)
  kind!: ManualEntryKind;
  @ApiPropertyOptional({ example: 'GEN', default: 'GEN' })
  @IsOptional()
  @IsString()
  @MaxLength(5)
  journalCode?: string;
  @ApiProperty({ example: '2026-11-30' }) @Matches(ISO_DATE) date!: string;
  @ApiProperty({ example: 'Provisión de vacaciones de noviembre' })
  @IsString()
  @MaxLength(250)
  description!: string;
  @ApiProperty({ type: [ManualLineDto] })
  @ValidateNested({ each: true })
  @Type(() => ManualLineDto)
  @ArrayMinSize(2)
  @ArrayMaxSize(MANUAL_LINES_MAX)
  lines!: ManualLineDto[];
}

class UpdateManualEntryDto extends ManualEntryDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
}

class VersionDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
}

class CancelDto extends VersionDto {
  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @MaxLength(500) reason!: string;
}

class ImportFieldsDto {
  @ApiProperty({ enum: MANUAL_ENTRY_KINDS }) @IsIn(MANUAL_ENTRY_KINDS) kind!: ManualEntryKind;
  @ApiPropertyOptional({ example: 'GEN' }) @IsOptional() @IsString() @MaxLength(5) journalCode?: string;
  @ApiProperty({ example: '2026-11-30' }) @Matches(ISO_DATE) date!: string;
  @ApiProperty({ example: 'Planilla de noviembre' }) @IsString() @MaxLength(250) description!: string;
}

class ManualEntryListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: ManualEntryStatus;
  @ApiPropertyOptional({ enum: MANUAL_ENTRY_KINDS })
  @IsOptional()
  @IsIn(MANUAL_ENTRY_KINDS)
  kind?: ManualEntryKind;
}

const inputOf = (body: ManualEntryDto): ManualEntryInput => ({
  kind: body.kind,
  journalCode: body.journalCode ?? 'GEN',
  date: body.date as IsoDate,
  description: body.description,
  lines: body.lines.map((line) => ({
    accountCode: line.accountCode,
    debitCents: line.debitCents,
    creditCents: line.creditCents,
    currency: line.currency ?? 'PEN',
    foreignAmountCents: line.foreignAmountCents ?? null,
    exchangeRate: line.exchangeRate ?? null,
    party: line.party ?? null,
    document:
      line.document === undefined || line.document === null
        ? null
        : { ...line.document, date: line.document.date as IsoDate },
    costCenterId: line.costCenterId ?? null,
    description: line.description ?? null,
  })),
});

const present = (entry: ManualEntryView) => ({ ...entry, code: manualNumber(entry.number) });

/**
 * Asientos manuales (ajustes, saldos de apertura, resumen de planilla) aprobados por otra persona,
 * diferencia de cambio de cierre y lista de verificación del cierre mensual (doc 16 §4.3, §7, §9.1).
 */
@ApiTags('accounting')
@StaffAuth()
@Controller('accounting')
export class ClosingController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('manual-entries')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Asientos manuales, los más recientes primero' })
  async list(@Query() query: ManualEntryListQueryDto) {
    const page: Page<ManualEntryView> = await this.queryBus.execute(
      new ListManualEntriesQuery(
        { status: query.status ?? null, kind: query.kind ?? null },
        query.page,
        query.pageSize,
      ),
    );
    return { items: page.items.map(present), total: page.total, page: query.page, pageSize: query.pageSize };
  }

  @Get('manual-entries/template')
  @RequirePermissions(READ)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="plantilla-asiento.csv"')
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: `Plantilla CSV (planilla o saldos de apertura). Columnas: ${MANUAL_ENTRY_COLUMNS.map((c) => c.name).join(', ')}`,
  })
  template(): string {
    return `${BOM}${manualEntryTemplate()}`;
  }

  @Get('manual-entries/:id')
  @RequirePermissions(READ)
  async get(@Param('id', ManualEntryIdPipe) id: string) {
    return present(unwrapOrThrow(await this.queryBus.execute(new GetManualEntryQuery(id))));
  }

  @Post('manual-entries')
  @RequirePermissions(POST)
  @ApiCreatedResponse({ description: 'Borrador: lo contabiliza la aprobación de otra persona' })
  async create(@Body() body: ManualEntryDto, @CurrentStaff() staff: AuthenticatedStaff) {
    return present(
      unwrapOrThrow(await this.commandBus.execute(new CreateManualEntryCommand(inputOf(body), staff))),
    );
  }

  @Post('manual-entries/import')
  @RequirePermissions(POST)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 }, defParamCharset: 'utf8' }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'kind', 'date', 'description'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'CSV con la plantilla de asiento' },
        kind: { type: 'string', enum: [...MANUAL_ENTRY_KINDS] },
        journalCode: { type: 'string', example: 'GEN' },
        date: { type: 'string', example: '2026-11-30' },
        description: { type: 'string', example: 'Planilla de noviembre' },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Borrador desde el CSV (planilla o saldos de apertura)' })
  async import(
    @UploadedFile(new ParseFilePipeBuilder().build({ fileIsRequired: true })) file: UploadedCsv,
    @Body() body: ImportFieldsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return present(
      unwrapOrThrow(
        await this.commandBus.execute(
          new ImportManualEntryCommand(
            {
              kind: body.kind,
              journalCode: body.journalCode ?? 'GEN',
              date: body.date as IsoDate,
              description: body.description,
              content: new Uint8Array(file.buffer),
            },
            staff,
          ),
        ),
      ),
    );
  }

  @Put('manual-entries/:id')
  @RequirePermissions(POST)
  async update(@Param('id', ManualEntryIdPipe) id: string, @Body() body: UpdateManualEntryDto) {
    return present(
      unwrapOrThrow(
        await this.commandBus.execute(new UpdateManualEntryCommand(id, body.version, inputOf(body))),
      ),
    );
  }

  @Post('manual-entries/:id/submit')
  @HttpCode(200)
  @RequirePermissions(POST)
  @ApiOkResponse({ description: 'Pide la aprobación (tipo `manual_journal_entry`)' })
  async submit(
    @Param('id', ManualEntryIdPipe) id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return present(
      unwrapOrThrow(await this.commandBus.execute(new SubmitManualEntryCommand(id, body.version, staff))),
    );
  }

  @Post('manual-entries/:id/post')
  @HttpCode(200)
  @RequirePermissions(POST)
  @ApiOkResponse({ description: 'Reintenta contabilizar uno aprobado (p. ej. tras reabrir el periodo)' })
  async post(
    @Param('id', ManualEntryIdPipe) id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return present(
      unwrapOrThrow(await this.commandBus.execute(new PostManualEntryCommand(id, body.version, staff))),
    );
  }

  @Post('manual-entries/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(POST)
  async cancel(@Param('id', ManualEntryIdPipe) id: string, @Body() body: CancelDto) {
    return present(
      unwrapOrThrow(
        await this.commandBus.execute(new CancelManualEntryCommand(id, body.version, body.reason)),
      ),
    );
  }

  @Post('periods/:period/fx-revaluation')
  @HttpCode(200)
  @RequirePermissions(POST)
  @ApiOkResponse({ description: 'Diferencia de cambio de cierre (incremental: repetirla no duplica)' })
  async revalue(
    @Param('period') period: string,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<RevaluationResult> {
    const { year, month } = periodOrThrow(period);
    return unwrapOrThrow(
      await this.commandBus.execute(new RevalueForeignCurrencyCommand(year, month, staff)),
    );
  }

  @Get('periods/:period/checklist')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Lista de verificación del cierre con el estado actual' })
  async checklist(
    @Param('period') period: string,
  ): Promise<{ period: string; status: string; items: ChecklistItem[] }> {
    const { year, month } = periodOrThrow(period);
    return unwrapOrThrow(await this.queryBus.execute(new GetClosingChecklistQuery(year, month)));
  }
}
