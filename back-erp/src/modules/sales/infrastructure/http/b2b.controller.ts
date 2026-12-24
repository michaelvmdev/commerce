import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiExcludeController,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { type Clock, type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import { CLOCK } from '../../../../shared/application/tokens';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  type AcceptedQuote,
  AcceptQuoteCommand,
  CancelB2bOrderCommand,
  CreateB2bCustomerCommand,
  CreateQuoteCommand,
  ExpireQuotesCommand,
  RejectQuoteCommand,
  RequestCustomerCreditCommand,
  SetB2bCustomerBlockedCommand,
  SubmitQuoteCommand,
  SuspendCustomerCreditCommand,
  UpdateB2bCustomerCommand,
  UpdateQuoteCommand,
  type VersionRef,
} from '../../application/b2b-commands';
import {
  B2B_READ_MODEL,
  type B2bCustomerRow,
  type B2bReadModel,
  type QuoteRow,
} from '../../application/b2b-ports';
import {
  type B2bCustomerView,
  GetB2bCustomerQuery,
  GetQuoteQuery,
  type QuoteView,
} from '../../application/b2b-queries';
import { B2B_CUSTOMER_STATUSES, type B2bCustomerStatus, CREDIT_TERMS_DAYS } from '../../domain/b2b-customer';
import { QUOTE_LIMITS, QUOTE_STATUSES, type QuoteStatus } from '../../domain/quote';

const READ = 'erp:sales.read';
const WRITE = 'erp:sales.write';

// ─── DTOs ────────────────────────────────────────────────────────────────────

class VersionDto {
  @ApiProperty({ description: 'Versión que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

class ContactDto {
  @ApiProperty({ maxLength: 160 }) @IsString() @MaxLength(160) name!: string;
  @ApiPropertyOptional({ maxLength: 60, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  role?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;
  @ApiPropertyOptional({ maxLength: 20, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;
  @ApiPropertyOptional({ description: 'Contacto principal (si ninguno lo es, el primero)' })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

class CustomerFieldsDto {
  @ApiProperty({ maxLength: 200, description: 'Razón social' })
  @IsString()
  @MaxLength(200)
  legalName!: string;
  @ApiPropertyOptional({ maxLength: 200, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  tradeName?: string | null;
  @ApiProperty({ maxLength: 250, description: 'Domicilio fiscal (sale en la factura)' })
  @IsString()
  @MaxLength(250)
  fiscalAddress!: string;
  @ApiPropertyOptional({ example: '150101', nullable: true, type: String })
  @IsOptional()
  @Matches(/^\d{6}$/)
  ubigeoCode?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'Correo para comprobantes y cobranza' })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;
  @ApiPropertyOptional({ maxLength: 20, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;
  @ApiPropertyOptional({ description: 'Agente de retención del IGV (nos retiene el 3 %)' })
  @IsOptional()
  @IsBoolean()
  isWithholdingAgent?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isGoodTaxpayer?: boolean;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String, description: 'Lista acordada' })
  @IsOptional()
  @IsUUID()
  priceListId?: string | null;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String, description: 'Vendedor asignado' })
  @IsOptional()
  @IsUUID()
  salesRepUserId?: string | null;
  @ApiProperty({ type: [ContactDto], maxItems: 10 })
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ContactDto)
  contacts!: ContactDto[];
}

class CreateCustomerDto extends CustomerFieldsDto {
  @ApiProperty({ example: '20100047218', description: 'RUC (11 dígitos con dígito verificador)' })
  @IsString()
  @MaxLength(11)
  documentNumber!: string;
}

class UpdateCustomerDto extends CustomerFieldsDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(0) version!: number;
}

class BlockDto extends VersionDto {
  @ApiProperty({ description: 'true bloquea (no se le cotiza ni vende); false lo reactiva' })
  @IsBoolean()
  blocked!: boolean;
}

class CreditRequestDto extends VersionDto {
  @ApiProperty({ description: 'Límite pedido en céntimos (con IGV)', example: 5_000_000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limitCents!: number;
  @ApiProperty({ enum: CREDIT_TERMS_DAYS }) @Type(() => Number) @IsIn(CREDIT_TERMS_DAYS) termsDays!: number;
  @ApiPropertyOptional({ format: 'date', description: 'Próxima revisión de la línea' })
  @IsOptional()
  @IsDateString({ strict: true })
  reviewOn?: string;
  @ApiPropertyOptional({ maxLength: 500, description: 'Sustento (historial, referencias, garantías)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

class SuspendDto extends VersionDto {
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class CustomerQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'RUC, razón social o nombre comercial' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
  @ApiPropertyOptional({ enum: B2B_CUSTOMER_STATUSES })
  @IsOptional()
  @IsIn(B2B_CUSTOMER_STATUSES)
  status?: B2bCustomerStatus;
}

class QuoteLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
  @ApiProperty({ minimum: 1, maximum: QUOTE_LIMITS.maxQuantity })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(QUOTE_LIMITS.maxQuantity)
  quantity!: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 100, default: 0, description: '% sobre el precio de lista' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  discountPercent?: number;
  @ApiPropertyOptional({ maxLength: 250, nullable: true, type: String, description: 'Por defecto, el SKU' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  description?: string | null;
}

class QuoteDraftDto {
  @ApiProperty({ type: [QuoteLineDto], maxItems: QUOTE_LIMITS.lines })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(QUOTE_LIMITS.lines)
  @ValidateNested({ each: true })
  @Type(() => QuoteLineDto)
  lines!: QuoteLineDto[];
  @ApiPropertyOptional({
    format: 'date',
    description: `Por defecto, ${QUOTE_LIMITS.defaultValidityDays} días`,
  })
  @IsOptional()
  @IsDateString({ strict: true })
  validUntil?: string;
  @ApiPropertyOptional({ maxLength: QUOTE_LIMITS.terms, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(QUOTE_LIMITS.terms)
  terms?: string | null;
}

class CreateQuoteDto extends QuoteDraftDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() customerId!: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Por defecto, el vendedor del cliente' })
  @IsOptional()
  @IsUUID()
  salesRepUserId?: string;
}

class UpdateQuoteDto extends QuoteDraftDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(0) version!: number;
}

class ReasonDto extends VersionDto {
  @ApiProperty({ maxLength: 250 }) @IsString() @MaxLength(250) reason!: string;
}

class ShipToDto {
  @ApiProperty({ maxLength: 160 }) @IsString() @MaxLength(160) recipientName!: string;
  @ApiProperty({ maxLength: 20 }) @IsString() @MaxLength(20) phone!: string;
  @ApiProperty({ example: '150131' }) @Matches(/^\d{6}$/) ubigeoCode!: string;
  @ApiProperty({ maxLength: 250 }) @IsString() @MaxLength(250) addressLine1!: string;
  @ApiPropertyOptional({ maxLength: 250, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  addressLine2?: string | null;
  @ApiPropertyOptional({ maxLength: 250, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  reference?: string | null;
}

class AcceptQuoteDto extends VersionDto {
  @ApiProperty({ type: ShipToDto }) @ValidateNested() @Type(() => ShipToDto) shipTo!: ShipToDto;
}

class QuoteQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número `COT-…`, razón social o RUC' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
  @ApiPropertyOptional({ enum: QUOTE_STATUSES }) @IsOptional() @IsIn(QUOTE_STATUSES) status?: QuoteStatus;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() customerId?: string;
}

class VersionRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
}

class AcceptedQuoteDto {
  @ApiProperty({ format: 'uuid' }) quoteId!: string;
  @ApiProperty() quoteVersion!: number;
  @ApiProperty({ format: 'uuid' }) salesOrderId!: string;
  @ApiProperty({ example: 'VD-000001' }) salesOrderNumber!: string;
  @ApiProperty({ enum: ['approved', 'in_fulfillment', 'credit_hold'] }) status!: string;
  @ApiProperty({ type: [String], description: 'Por qué quedó retenido por crédito' })
  creditHoldReasons!: string[];
  @ApiProperty({ nullable: true, type: String }) approvalRequestId!: string | null;
  @ApiProperty({ description: 'Líneas sin almacén con stock' }) pendingLines!: number;
  @ApiProperty() orderVersion!: number;
}

const optional = (value: string | null | undefined): string | null =>
  value === undefined || value === null ? null : value;

function customerInput(dto: CustomerFieldsDto) {
  return {
    data: {
      legalName: dto.legalName,
      tradeName: optional(dto.tradeName),
      fiscalAddress: dto.fiscalAddress,
      ubigeoCode: optional(dto.ubigeoCode),
      email: optional(dto.email),
      phone: optional(dto.phone),
      isWithholdingAgent: dto.isWithholdingAgent ?? false,
      isGoodTaxpayer: dto.isGoodTaxpayer ?? false,
      priceListId: optional(dto.priceListId),
      salesRepUserId: optional(dto.salesRepUserId),
    },
    contacts: dto.contacts.map((contact) => ({
      name: contact.name,
      role: optional(contact.role),
      email: optional(contact.email),
      phone: optional(contact.phone),
      isPrimary: contact.isPrimary ?? false,
    })),
  };
}

function draftInput(dto: QuoteDraftDto) {
  return {
    lines: dto.lines.map((line) => ({
      variantId: line.variantId,
      quantity: line.quantity,
      discountPercent: line.discountPercent ?? 0,
      description: optional(line.description),
    })),
    validUntil: (dto.validUntil ?? null) as IsoDate | null,
    terms: optional(dto.terms),
  };
}

/**
 * Venta directa B2B (doc 15 §2–§4): clientes con su lista de precios y línea de crédito aprobada,
 * cotizaciones con aprobación de descuento y su conversión en pedido de venta `VD-` con control
 * de crédito.
 */
@ApiTags('sales-b2b')
@Controller('sales')
@StaffAuth()
export class B2bController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    @Inject(B2B_READ_MODEL) private readonly reads: B2bReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private async run<T>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commandBus.execute<object, Result<T, DomainError>>(command));
  }

  // ─── Clientes ──────────────────────────────────────────────────────────────

  @Get('customers')
  @RequirePermissions(READ)
  async customers(@Query() query: CustomerQueryDto) {
    const page = await this.reads.customers({
      q: query.q ?? null,
      status: query.status ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
    return { ...page, page: query.page, pageSize: query.pageSize } as {
      items: B2bCustomerRow[];
      total: number;
      page: number;
      pageSize: number;
    };
  }

  @Get('customers/:id')
  @RequirePermissions(READ)
  async customer(@Param('id', ParseUUIDPipe) id: string): Promise<B2bCustomerView> {
    const view = await this.queryBus.execute<GetB2bCustomerQuery, B2bCustomerView | null>(
      new GetB2bCustomerQuery(id),
    );
    if (view === null) throw new NotFoundException('El cliente B2B no existe');
    return view;
  }

  @Post('customers')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Creado, o convertido desde el cliente B2C con el mismo RUC' })
  createCustomer(@Body() dto: CreateCustomerDto): Promise<VersionRef & { upgraded: boolean }> {
    const input = customerInput(dto);
    return this.run(new CreateB2bCustomerCommand(dto.documentNumber, input.data, input.contacts));
  }

  @Put('customers/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: VersionRefDto })
  updateCustomer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
  ): Promise<VersionRef> {
    const input = customerInput(dto);
    return this.run(new UpdateB2bCustomerCommand(id, dto.version, input.data, input.contacts));
  }

  @Post('customers/:id/block')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: VersionRefDto })
  block(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BlockDto): Promise<VersionRef> {
    return this.run(new SetB2bCustomerBlockedCommand(id, dto.version, dto.blocked));
  }

  @Post('customers/:id/credit-requests')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  requestCredit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreditRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<VersionRef & { approvalRequestId: string; approvalStatus: string }> {
    return this.run(
      new RequestCustomerCreditCommand(
        id,
        dto.version,
        {
          limitCents: dto.limitCents,
          termsDays: dto.termsDays,
          reviewOn: (dto.reviewOn ?? null) as IsoDate | null,
          notes: dto.notes ?? null,
        },
        staff,
      ),
    );
  }

  @Post('customers/:id/credit/suspend')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: VersionRefDto })
  suspendCredit(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SuspendDto): Promise<VersionRef> {
    return this.run(new SuspendCustomerCreditCommand(id, dto.version, dto.reason ?? null));
  }

  // ─── Cotizaciones ──────────────────────────────────────────────────────────

  @Get('quotes')
  @RequirePermissions(READ)
  async quotes(@Query() query: QuoteQueryDto) {
    const page = await this.reads.quotes(
      {
        q: query.q ?? null,
        status: query.status ?? null,
        customerId: query.customerId ?? null,
        page: query.page,
        pageSize: query.pageSize,
      },
      limaDate(this.clock.now()),
    );
    return { ...page, page: query.page, pageSize: query.pageSize } as {
      items: QuoteRow[];
      total: number;
      page: number;
      pageSize: number;
    };
  }

  @Get('quotes/:id')
  @RequirePermissions(READ)
  async quote(@Param('id', ParseUUIDPipe) id: string): Promise<QuoteView> {
    const view = await this.queryBus.execute<GetQuoteQuery, QuoteView | null>(new GetQuoteQuery(id));
    if (view === null) throw new NotFoundException('La cotización no existe');
    return view;
  }

  @Post('quotes')
  @RequirePermissions(WRITE)
  createQuote(@Body() dto: CreateQuoteDto): Promise<VersionRef & { number: string }> {
    return this.run(new CreateQuoteCommand(dto.customerId, draftInput(dto), dto.salesRepUserId ?? null));
  }

  @Put('quotes/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: VersionRefDto })
  updateQuote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateQuoteDto): Promise<VersionRef> {
    return this.run(new UpdateQuoteCommand(id, dto.version, draftInput(dto)));
  }

  @Post('quotes/:id/submit')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  submitQuote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<VersionRef & { status: string; approvalRequestId: string }> {
    return this.run(new SubmitQuoteCommand(id, dto.version, staff));
  }

  @Post('quotes/:id/reject')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: VersionRefDto })
  rejectQuote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto): Promise<VersionRef> {
    return this.run(new RejectQuoteCommand(id, dto.version, dto.reason));
  }

  @Post('quotes/:id/accept')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: AcceptedQuoteDto })
  acceptQuote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptQuoteDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<AcceptedQuote> {
    return this.run(
      new AcceptQuoteCommand(
        id,
        dto.version,
        {
          recipientName: dto.shipTo.recipientName,
          phone: dto.shipTo.phone,
          ubigeoCode: dto.shipTo.ubigeoCode,
          addressLine1: dto.shipTo.addressLine1,
          addressLine2: optional(dto.shipTo.addressLine2),
          reference: optional(dto.shipTo.reference),
        },
        staff,
      ),
    );
  }

  // ─── Pedidos de venta directa ──────────────────────────────────────────────

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: VersionRefDto })
  cancelOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<VersionRef> {
    return this.run(new CancelB2bOrderCommand(id, dto.version, dto.reason, staff));
  }
}

/** Vencimiento diario de cotizaciones para **Vercel Cron** (`Authorization: Bearer $CRON_SECRET`). */
@ApiExcludeController()
@Controller('internal/sales')
export class SalesMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('quotes/expire')
  async expire(@Headers('authorization') authorization?: string): Promise<{ expired: number }> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<ExpireQuotesCommand, { expired: number }>(new ExpireQuotesCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
