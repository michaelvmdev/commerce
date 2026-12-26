import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseFilePipeBuilder,
  Post,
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
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DomainError, err, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  ChangeSupplierInvoiceCommand,
  DepositDetractionCommand,
  GetSupplierInvoiceQuery,
  type InvoiceChange,
  type InvoiceRef,
  type LineMappingInput,
  ListDetractionsQuery,
  ListPayablesQuery,
  ListSupplierInvoicesQuery,
  PayablesAgingQuery,
  RegisterForeignSupplierInvoiceCommand,
  RegisterSupplierInvoiceCommand,
  RequestSupplierInvoiceApprovalCommand,
} from '../../application/invoice-commands';
import {
  type AgingBucket,
  type DetractionRow,
  type InvoiceRow,
  type InvoiceView,
  type Page,
  type PayableRow,
} from '../../application/ports';
import {
  type InvoiceMatchStatus,
  type InvoiceStatus,
  type PayableStatus,
} from '../../domain/supplier-invoice';

const READ = 'erp:payables.read';
const WRITE = 'erp:payables.write';
/** Un XML de factura pesa unos pocos KB; el tope evita cargar archivos enormes en memoria. */
const MAX_XML_BYTES = 1024 * 1024;
const MAX_MAPPED_LINES = 500;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const INVOICE_STATUSES = ['validated', 'on_hold', 'cancelled'] as const;
const MATCH_STATUSES = ['matched', 'exception', 'approved_exception', 'not_required'] as const;
const PAYABLE_STATUSES = ['open', 'scheduled', 'partially_paid', 'paid', 'on_hold', 'cancelled'] as const;
const DETRACTION_STATUSES = ['pending', 'overdue', 'deposited'] as const;

interface UploadedXmlFile {
  readonly originalname: string;
  readonly buffer: Buffer;
}

class RegisterInvoiceDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'OC de la compra; sin OC es un gasto y pide aprobación',
  })
  @IsOptional()
  @IsUUID()
  purchaseOrderId?: string;

  @ApiPropertyOptional({
    description:
      'JSON con la línea de la OC de cada línea de la factura cuando no se deduce sola: ' +
      '`[{"lineNumber": 1, "purchaseOrderLineId": "…"}]`',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MAPPED_LINES * 80)
  lineMapping?: string;

  @ApiPropertyOptional({ description: 'Notas internas (hasta 500 caracteres)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiPropertyOptional({
    description:
      'Categoría de gasto (su cuenta contable), p. ej. `import_freight` para el flete de una importación',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  expenseCategoryCode?: string;
}

class ForeignInvoiceLineDto {
  @ApiProperty({ maxLength: 250 })
  @IsString()
  @MaxLength(250)
  description!: string;

  @ApiProperty({ example: '10', description: 'Cantidad (hasta 4 decimales)' })
  @IsString()
  @MaxLength(20)
  quantity!: string;

  @ApiProperty({
    example: '12.50',
    description: 'Valor unitario en la moneda de la factura (hasta 6 decimales)',
  })
  @IsString()
  @MaxLength(24)
  unitValue!: string;
}

class LineMappingDto {
  @ApiProperty()
  @IsInt()
  @Min(1)
  lineNumber!: number;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  purchaseOrderLineId!: string;
}

class RegisterForeignInvoiceDto {
  @ApiProperty({ format: 'uuid', description: 'Proveedor del exterior (país distinto de PE)' })
  @IsUUID()
  supplierId!: string;

  @ApiProperty({ example: 'INV-2026-0042', description: 'Número del comprobante del proveedor' })
  @IsString()
  @MaxLength(20)
  number!: string;

  @ApiProperty({ example: '2026-12-20' })
  @IsString()
  @MaxLength(10)
  issueDate!: string;

  @ApiPropertyOptional({ description: 'Vencimiento; sin él es al contado' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  dueDate?: string;

  @ApiProperty({ enum: ['PEN', 'USD'] })
  @IsIn(['PEN', 'USD'])
  currency!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'OC de la compra; sin OC es un gasto y pide aprobación',
  })
  @IsOptional()
  @IsUUID()
  purchaseOrderId?: string;

  @ApiPropertyOptional({ type: [LineMappingDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_MAPPED_LINES)
  @ValidateNested({ each: true })
  @Type(() => LineMappingDto)
  lineMapping?: LineMappingDto[];

  @ApiPropertyOptional({ description: 'Categoría de gasto (p. ej. `import_freight`)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  expenseCategoryCode?: string;

  @ApiProperty({ type: [ForeignInvoiceLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ForeignInvoiceLineDto)
  lines!: ForeignInvoiceLineDto[];

  @ApiPropertyOptional({ description: 'Notas internas (hasta 500 caracteres)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

class InvoiceQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Serie y número (F001-123) o proveedor (razón social o RUC)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: INVOICE_STATUSES })
  @IsOptional()
  @IsIn(INVOICE_STATUSES)
  status?: InvoiceStatus;
  @ApiPropertyOptional({ enum: MATCH_STATUSES })
  @IsOptional()
  @IsIn(MATCH_STATUSES)
  matchStatus?: InvoiceMatchStatus;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ description: 'Emitidas desde (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(ISO_DATE)
  from?: string;
  @ApiPropertyOptional({ description: 'Emitidas hasta (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(ISO_DATE)
  to?: string;
}

class PayableQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PAYABLE_STATUSES })
  @IsOptional()
  @IsIn(PAYABLE_STATUSES)
  status?: PayableStatus;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ enum: ['PEN', 'USD'] }) @IsOptional() @IsIn(['PEN', 'USD']) currency?: string;

  @ApiPropertyOptional({ description: 'Solo con cuotas vencidas por pagar' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  overdue?: boolean;

  @ApiPropertyOptional({ description: 'Con alguna cuota que vence hasta esta fecha (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(ISO_DATE)
  dueTo?: string;
}

class DetractionQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DETRACTION_STATUSES })
  @IsOptional()
  @IsIn(DETRACTION_STATUSES)
  status?: (typeof DETRACTION_STATUSES)[number];
}

class VersionDto {
  @ApiProperty({ description: 'Versión que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

class ReasonDto extends VersionDto {
  @ApiProperty({ description: 'Motivo' }) @IsString() @MaxLength(500) reason!: string;
}

class DepositDto extends VersionDto {
  @ApiProperty({ description: 'Fecha del depósito (YYYY-MM-DD)' }) @Matches(ISO_DATE) depositedAt!: string;
  @ApiProperty({ description: 'Número de la constancia de depósito' })
  @IsString()
  @MaxLength(30)
  certificateNumber!: string;
  @ApiPropertyOptional({ description: 'Cuenta de detracciones del proveedor (si difiere de la del XML)' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  depositAccount?: string;
}

const XML_BODY = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: {
      file: { type: 'string', format: 'binary', description: 'XML UBL 2.1 de la factura (tipo 01)' },
      purchaseOrderId: { type: 'string', format: 'uuid' },
      lineMapping: { type: 'string' },
      notes: { type: 'string' },
      expenseCategoryCode: { type: 'string' },
    },
  },
};

const invalidMapping = () =>
  err(
    DomainError.validation(
      'payables.invalid_line_mapping',
      'lineMapping debe ser una lista JSON de {lineNumber, purchaseOrderLineId}',
    ),
  );

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMapping(entry: unknown): entry is LineMappingInput {
  const candidate = entry as Partial<LineMappingInput> | null;
  return (
    Number.isInteger(candidate?.lineNumber) &&
    (candidate?.lineNumber ?? 0) > 0 &&
    UUID.test(String(candidate?.purchaseOrderLineId))
  );
}

/** Lee el JSON del formulario multipart. */
export function parseLineMapping(text: string | undefined): Result<LineMappingInput[], DomainError> {
  if (text === undefined || text.trim() === '') return { ok: true, value: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return invalidMapping();
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_MAPPED_LINES || !parsed.every(isMapping))
    return invalidMapping();
  return {
    ok: true,
    value: parsed.map((m) => ({ lineNumber: m.lineNumber, purchaseOrderLineId: m.purchaseOrderLineId })),
  };
}

@ApiTags('payables')
@Controller('payables')
@StaffAuth()
export class PayablesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('invoices')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Facturas de proveedor, las recibidas más recientes primero' })
  async invoices(
    @Query() query: InvoiceQueryDto,
  ): Promise<Page<InvoiceRow> & { page: number; pageSize: number }> {
    const result: Page<InvoiceRow> = await this.queryBus.execute(
      new ListSupplierInvoicesQuery({
        q: query.q ?? null,
        status: query.status ?? null,
        matchStatus: query.matchStatus ?? null,
        supplierId: query.supplierId ?? null,
        from: query.from ?? null,
        to: query.to ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Post('invoices')
  @RequirePermissions(WRITE)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_XML_BYTES, files: 1 }, defParamCharset: 'utf8' }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(XML_BODY)
  @ApiCreatedResponse({
    description:
      'Factura registrada con su cuenta por pagar: `validated` si cuadra con la OC; `on_hold` con aprobación ' +
      'pedida si es un gasto sin OC o tiene excepciones',
  })
  async register(
    @UploadedFile(new ParseFilePipeBuilder().build({ fileIsRequired: true })) file: UploadedXmlFile,
    @Body() body: RegisterInvoiceDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<InvoiceRef> {
    const mapping = unwrapOrThrow(parseLineMapping(body.lineMapping));
    const result: Result<InvoiceRef, DomainError> = await this.commandBus.execute(
      new RegisterSupplierInvoiceCommand(
        { originalName: file.originalname, content: new Uint8Array(file.buffer) },
        body.purchaseOrderId ?? null,
        mapping,
        body.notes?.trim() || null,
        staff,
        body.expenseCategoryCode?.trim() || null,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Post('invoices/foreign')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({
    description:
      'Comprobante de un proveedor del exterior (tipo 91, sin XML ni IGV) con su cuenta por pagar; ' +
      'con OC pasa por el match de 3 vías, sin OC pide aprobación',
  })
  async registerForeign(
    @Body() body: RegisterForeignInvoiceDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<InvoiceRef> {
    const result: Result<InvoiceRef, DomainError> = await this.commandBus.execute(
      new RegisterForeignSupplierInvoiceCommand(
        body.supplierId,
        {
          number: body.number,
          issueDate: body.issueDate,
          dueDate: body.dueDate ?? null,
          currency: body.currency,
          lines: body.lines,
        },
        body.purchaseOrderId ?? null,
        body.lineMapping ?? [],
        body.expenseCategoryCode?.trim() || null,
        body.notes?.trim() || null,
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('invoices/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Factura con líneas y match, cuenta por pagar con cuotas, detracción y conformidad',
  })
  async invoice(@Param('id') id: string): Promise<InvoiceView> {
    return unwrapOrThrow(
      await this.queryBus.execute<GetSupplierInvoiceQuery, Result<InvoiceView, DomainError>>(
        new GetSupplierInvoiceQuery(id),
      ),
    );
  }

  @Post('invoices/:id/approval')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Vuelve a pedir la aprobación de una factura rechazada' })
  async requestApproval(
    @Param('id') id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<InvoiceRef> {
    return this.run(new RequestSupplierInvoiceApprovalCommand(id, body.version, staff));
  }

  @Post('invoices/:id/disconformity')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({
    description: 'Disconformidad de una factura al crédito dentro de los 8 días hábiles (retiene el pago)',
  })
  async disconformity(@Param('id') id: string, @Body() body: ReasonDto): Promise<InvoiceRef> {
    return this.change(id, body.version, { kind: 'disconformity', reason: body.reason });
  }

  @Post('invoices/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Anula una factura sin pagos (lo facturado vuelve a la OC)' })
  async cancel(@Param('id') id: string, @Body() body: ReasonDto): Promise<InvoiceRef> {
    return this.change(id, body.version, { kind: 'cancel', reason: body.reason });
  }

  @Get()
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuentas por pagar con saldo y próximo vencimiento' })
  async payables(
    @Query() query: PayableQueryDto,
  ): Promise<Page<PayableRow> & { page: number; pageSize: number }> {
    const result: Page<PayableRow> = await this.queryBus.execute(
      new ListPayablesQuery({
        status: query.status ?? null,
        supplierId: query.supplierId ?? null,
        currency: query.currency ?? null,
        overdue: query.overdue ?? false,
        dueTo: query.dueTo ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get('aging')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Antigüedad de saldos por moneda (por vencer, 1–30, 31–60, 61–90, > 90 días, retenido)',
  })
  aging(): Promise<AgingBucket[]> {
    return this.queryBus.execute(new PayablesAgingQuery());
  }

  @Get('detractions')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Detracciones por depositar (las que vencen antes primero)' })
  async detractions(
    @Query() query: DetractionQueryDto,
  ): Promise<Page<DetractionRow> & { page: number; pageSize: number }> {
    const result: Page<DetractionRow> = await this.queryBus.execute(
      new ListDetractionsQuery({ status: query.status ?? null, page: query.page, pageSize: query.pageSize }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Post('detractions/:id/deposit')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({
    description: 'Constancia del depósito en el Banco de la Nación (versión = la de la factura)',
  })
  async deposit(@Param('id') id: string, @Body() body: DepositDto): Promise<InvoiceRef> {
    return this.run(
      new DepositDetractionCommand(
        id,
        body.version,
        body.depositedAt,
        body.certificateNumber,
        body.depositAccount ?? null,
      ),
    );
  }

  private change(id: string, version: number, change: InvoiceChange): Promise<InvoiceRef> {
    return this.run(new ChangeSupplierInvoiceCommand(id, version, change));
  }

  private async run(command: object): Promise<InvoiceRef> {
    const result: Result<InvoiceRef, DomainError> = await this.commandBus.execute(command);
    return unwrapOrThrow(result);
  }
}
