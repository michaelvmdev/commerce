import { timingSafeEqual } from 'node:crypto';
import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import {
  ApiExcludeController,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { Public, RequirePermissions, StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  InvoiceSubmitter,
  RetryInvoiceSubmissionCommand,
  type RetryResult,
  type SubmissionReport,
} from '../../application/billing-commands';
import {
  BILLING_READ_MODEL,
  type BillingReadModel,
  type InvoiceDetail,
  type InvoiceRow,
  type Page,
} from '../../application/queries';
import { PendingShipmentInvoices, type ShipmentInvoicingReport } from '../../application/shipment-invoices';
import { type BillingDocType, type InvoiceStatus } from '../../domain/invoice';

const READ = 'erp:billing.read';
const ISSUE = 'erp:billing.issue';
const DOC_TYPES: readonly BillingDocType[] = ['boleta', 'factura', 'nota_credito', 'nota_debito'];
const STATUSES: readonly InvoiceStatus[] = ['queued', 'sent', 'accepted', 'observed', 'rejected', 'voided'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class InvoiceQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Serie-número (B001-123), nombre o documento del cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: DOC_TYPES })
  @IsOptional()
  @IsIn(DOC_TYPES)
  docType?: BillingDocType;

  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: InvoiceStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  salesOrderId?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Emitidos desde (fecha de Lima)' })
  @IsOptional()
  @Matches(DATE, { message: 'from debe tener el formato YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Emitidos hasta (inclusive)' })
  @IsOptional()
  @Matches(DATE, { message: 'to debe tener el formato YYYY-MM-DD' })
  to?: string;
}

class RetryResultDto {
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) nextAttemptAt!: Date | null;
}

/**
 * Comprobantes electrónicos (doc 15 §5): boletas y facturas emitidas al pagarse un pedido del
 * e-commerce y notas de crédito al cancelarse; se envían al PSE en segundo plano.
 */
@ApiTags('billing')
@Controller('billing')
@StaffAuth()
export class BillingController {
  constructor(
    private readonly commandBus: CommandBus,
    @Inject(BILLING_READ_MODEL) private readonly reads: BillingReadModel,
  ) {}

  @Get('invoices')
  @RequirePermissions(READ)
  invoices(@Query() query: InvoiceQueryDto): Promise<Page<InvoiceRow>> {
    return this.reads.invoices({
      text: query.q ?? null,
      docType: query.docType ?? null,
      status: query.status ?? null,
      salesOrderId: query.salesOrderId ?? null,
      from: query.from ?? null,
      to: query.to ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('invoices/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Comprobante con líneas, respuesta del PSE, notas e historial' })
  async invoice(@Param('id') id: string): Promise<InvoiceDetail> {
    const detail = await this.reads.invoice(id);
    if (detail === null) throw new NotFoundException('El comprobante no existe');
    return detail;
  }

  @Post('invoices/:id/retry')
  @HttpCode(200)
  @RequirePermissions(ISSUE)
  @ApiOkResponse({ type: RetryResultDto, description: 'Reintenta ya el envío al PSE de un pendiente' })
  async retry(@Param('id') id: string): Promise<RetryResult> {
    const result: Result<RetryResult, DomainError> = await this.commandBus.execute(
      new RetryInvoiceSubmissionCommand(id),
    );
    return unwrapOrThrow(result);
  }
}

/**
 * Barrido de la cola de envío al PSE para **Vercel Cron** (`vercel.json`), con
 * `Authorization: Bearer $CRON_SECRET`.
 */
@ApiExcludeController()
@Controller('internal/billing')
export class BillingCronController {
  constructor(
    private readonly config: AppConfig,
    private readonly submitter: InvoiceSubmitter,
    private readonly shipments: PendingShipmentInvoices,
  ) {}

  /** Factura los despachos de venta directa pendientes y luego envía al PSE lo que está en cola. */
  @Public()
  @Get('submit')
  async submit(
    @Headers('authorization') authorization?: string,
  ): Promise<SubmissionReport & { shipmentInvoices: ShipmentInvoicingReport }> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    const shipmentInvoices = await this.shipments.runOnce();
    return { ...(await this.submitter.runOnce()), shipmentInvoices };
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
