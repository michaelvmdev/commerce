import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { type Response } from 'express';
import { type DomainError, type Result } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  CancelMyAccountCommand,
  CompleteDataSubjectRequestCommand,
  type DataSubjectRequestChange,
  type DataSubjectRequestView,
  ExportDataSubjectRequestQuery,
  ExportMyDataCommand,
  GetDataSubjectRequestQuery,
  ListDataSubjectRequestsQuery,
  RegisterDataSubjectRequestCommand,
  RejectDataSubjectRequestCommand,
  StartDataSubjectRequestCommand,
} from '../../application/privacy';
import { type DataSubjectRequestRow, type PersonalDataExport } from '../../application/privacy-ports';
import { type VerifiedCustomer } from '../security/customer-security';
import { clearSessionCookies, CurrentCustomer, CustomerAuth } from './customer-auth';
import {
  CancelAccountRequestDto,
  CancelAccountResponseDto,
  CloseDataRequestDto,
  DataRequestChangeResponseDto,
  DataRequestDetailResponseDto,
  DataRequestListResponseDto,
  DataRequestParamsDto,
  DataRequestVersionDto,
  ListDataRequestsQueryDto,
  RegisterDataRequestDto,
} from './privacy-dtos';

const DATA_REQUESTS = 'ecommerce:customers.data_requests';
const EXPORT_FILENAME = 'attachment; filename="mis-datos.json"';

/** Derechos ARCO del titular con cuenta: descargar sus datos y eliminar la cuenta (Ley 29733). */
@ApiTags('clientes · mis datos personales')
@CustomerAuth()
@Controller('customers/me')
export class CustomerPrivacyController {
  constructor(
    private readonly commands: CommandBus,
    private readonly config: AppConfig,
  ) {}

  @Get('data-export')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Disposition', EXPORT_FILENAME)
  @ApiOperation({ summary: 'Descarga todos mis datos (derecho de acceso); queda registrada' })
  @ApiProduces('application/json')
  @ApiOkResponse({ description: 'Perfil, direcciones, consentimientos, pedidos, devoluciones y reclamos' })
  async export(@CurrentCustomer() customer: VerifiedCustomer): Promise<PersonalDataExport> {
    return unwrapOrThrow(
      await this.commands.execute<ExportMyDataCommand, Result<PersonalDataExport, DomainError>>(
        new ExportMyDataCommand(customer.customerId),
      ),
    );
  }

  @Post('deletion')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Elimina mi cuenta (cancelación): anonimiza mis datos y cierra todas las sesiones',
    description:
      'Se conservan los comprobantes (documento y nombre), el Libro de Reclamaciones y los ' +
      'consentimientos, por obligación legal. 409 `customers.cancellation_blocked` si hay pedidos ' +
      'o devoluciones en curso; 422 `customers.wrong_password`.',
  })
  @ApiOkResponse({ type: CancelAccountResponseDto })
  @ApiConflictResponse({ description: 'customers.cancellation_blocked' })
  async cancel(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Body() body: CancelAccountRequestDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CancelAccountResponseDto> {
    const result = unwrapOrThrow(
      await this.commands.execute<CancelMyAccountCommand, Result<{ requestId: string }, DomainError>>(
        new CancelMyAccountCommand(customer.customerId, body.password, body.reason ?? null),
      ),
    );
    clearSessionCookies(response, this.config.customerAuth.cookieSecure);
    return result;
  }
}

/** Bandeja de solicitudes ARCO: las que llegan por correo u otro canal y las hechas desde la cuenta. */
@ApiTags('backoffice · solicitudes ARCO')
@StaffAuth()
@Controller('backoffice/data-requests')
export class DataRequestsBackofficeController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  private async change<T>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commands.execute<object, Result<T, DomainError>>(command));
  }

  @Get()
  @RequirePermissions(DATA_REQUESTS)
  @ApiOperation({ summary: 'Solicitudes por estado, tipo, correo o vencidas; las abiertas primero' })
  @ApiOkResponse({ type: DataRequestListResponseDto })
  async list(@Query() query: ListDataRequestsQueryDto): Promise<DataRequestListResponseDto> {
    const result = await this.queries.execute<
      ListDataSubjectRequestsQuery,
      { items: (DataSubjectRequestRow & { overdue: boolean })[]; total: number }
    >(
      new ListDataSubjectRequestsQuery(
        query.status ?? null,
        query.type ?? null,
        query.overdue === true,
        query.q ?? null,
        query.page,
        query.pageSize,
      ),
    );
    return DataRequestListResponseDto.from(result, query);
  }

  @Post()
  @RequirePermissions(DATA_REQUESTS)
  @ApiOperation({ summary: 'Registra una solicitud recibida por otro canal (plazo legal desde hoy)' })
  @ApiCreatedResponse({ type: DataRequestChangeResponseDto })
  register(
    @Body() body: RegisterDataRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DataRequestChangeResponseDto> {
    return this.change(
      new RegisterDataSubjectRequestCommand(body.type, body.email, body.details ?? null, staff),
    );
  }

  @Get(':requestId')
  @RequirePermissions(DATA_REQUESTS)
  @ApiOkResponse({ type: DataRequestDetailResponseDto })
  async get(@Param() { requestId }: DataRequestParamsDto): Promise<DataRequestDetailResponseDto> {
    const view = await this.queries.execute<
      GetDataSubjectRequestQuery,
      Result<DataSubjectRequestView, DomainError>
    >(new GetDataSubjectRequestQuery(requestId));
    return DataRequestDetailResponseDto.from(unwrapOrThrow(view));
  }

  @Get(':requestId/export')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions(DATA_REQUESTS)
  @ApiOperation({ summary: 'Datos del titular para enviárselos (derecho de acceso)' })
  @ApiProduces('application/json')
  async export(@Param() { requestId }: DataRequestParamsDto): Promise<PersonalDataExport> {
    return unwrapOrThrow(
      await this.queries.execute<ExportDataSubjectRequestQuery, Result<PersonalDataExport, DomainError>>(
        new ExportDataSubjectRequestQuery(requestId),
      ),
    );
  }

  @Post(':requestId/start')
  @HttpCode(200)
  @RequirePermissions(DATA_REQUESTS)
  @ApiOkResponse({ type: DataRequestChangeResponseDto })
  @ApiConflictResponse({ description: 'Versión distinta o ya no está recibida' })
  start(
    @Param() { requestId }: DataRequestParamsDto,
    @Body() { version }: DataRequestVersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DataSubjectRequestChange> {
    return this.change(new StartDataSubjectRequestCommand(requestId, version, staff));
  }

  @Post(':requestId/complete')
  @HttpCode(200)
  @RequirePermissions(DATA_REQUESTS)
  @ApiOperation({
    summary: 'Atiende la solicitud con su respuesta; si es de cancelación, anonimiza al titular',
  })
  @ApiOkResponse({ type: DataRequestChangeResponseDto })
  @ApiConflictResponse({ description: 'Versión distinta, ya atendida o `customers.cancellation_blocked`' })
  complete(
    @Param() { requestId }: DataRequestParamsDto,
    @Body() body: CloseDataRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DataSubjectRequestChange> {
    return this.change(new CompleteDataSubjectRequestCommand(requestId, body.version, body.response, staff));
  }

  @Post(':requestId/reject')
  @HttpCode(200)
  @RequirePermissions(DATA_REQUESTS)
  @ApiOperation({ summary: 'Deniega la solicitud con el motivo (p. ej. identidad no verificada)' })
  @ApiOkResponse({ type: DataRequestChangeResponseDto })
  reject(
    @Param() { requestId }: DataRequestParamsDto,
    @Body() body: CloseDataRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DataSubjectRequestChange> {
    return this.change(new RejectDataSubjectRequestCommand(requestId, body.version, body.response, staff));
  }
}
