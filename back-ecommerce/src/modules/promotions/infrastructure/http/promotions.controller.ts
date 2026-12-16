import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  ChangePromotionCommand,
  CreateCouponCodeCommand,
  CreatePromotionCommand,
  GetPromotionQuery,
  ListPromotionsQuery,
  type PromotionDetail,
  type PromotionOperation,
  type PromotionRef,
  SetCouponCodeActiveCommand,
} from '../../application/commands';
import { type PromotionSummary } from '../../application/ports';
import {
  CouponCodeParamsDto,
  CreateCouponCodeRequestDto,
  ListPromotionsQueryDto,
  PromotionDefinitionDto,
  PromotionIdParamsDto,
  SetCouponCodeActiveRequestDto,
  toDefinition,
  UpdatePromotionRequestDto,
  VersionedRequestDto,
  WithdrawApprovalRequestDto,
} from './promotion-dtos';

const WRITE = 'ecommerce:promotions.write';

/**
 * Backoffice de promociones y cupones (doc 03). Las promociones nacen en borrador; se editan en
 * borrador o pausadas, y activarlas exige fecha de fin (y T&C si son automáticas).
 */
@ApiTags('backoffice · promociones')
@StaffAuth()
@Controller('backoffice/promotions')
export class PromotionsBackofficeController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  private async run<T>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commands.execute<object, Result<T, DomainError>>(command));
  }

  @Get()
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Promociones (las más recientes primero) con su estado efectivo' })
  async list(
    @Query() { text, status, page, pageSize }: ListPromotionsQueryDto,
  ): Promise<{ items: PromotionSummary[]; page: number; pageSize: number; total: number }> {
    const result = await this.queries.execute<
      ListPromotionsQuery,
      { items: PromotionSummary[]; total: number }
    >(new ListPromotionsQuery({ text: text?.trim() || null, status: status ?? null, page, pageSize }));
    return { ...result, page, pageSize };
  }

  @Post()
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Promoción nueva en borrador' })
  create(
    @Body() body: PromotionDefinitionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<PromotionRef> {
    return this.run(new CreatePromotionCommand(toDefinition(body), staff.userId));
  }

  @Get(':id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Definición, estado efectivo, contadores y códigos' })
  async get(@Param() { id }: PromotionIdParamsDto): Promise<PromotionDetail> {
    return unwrapOrThrow(
      await this.queries.execute<GetPromotionQuery, Result<PromotionDetail, DomainError>>(
        new GetPromotionQuery(id),
      ),
    );
  }

  @Put(':id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Reemplaza la definición (borrador o pausada)' })
  update(
    @Param() { id }: PromotionIdParamsDto,
    @Body() { version, ...body }: UpdatePromotionRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return this.change(id, version, { kind: 'update', definition: toDefinition(body) }, staff);
  }

  @Post(':id/activate')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse({
    description:
      'Activa o reanuda (programada si aún no empieza). Si el descuento alcanza una política de aprobación ' +
      'del ERP, queda `pending_approval` y se activa sola cuando la aprueben',
  })
  activate(
    @Param() { id }: PromotionIdParamsDto,
    @Body() { version }: VersionedRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return this.change(id, version, { kind: 'activate' }, staff);
  }

  @Post(':id/approval/withdraw')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Retira la solicitud de aprobación pendiente y vuelve a borrador' })
  withdrawApproval(
    @Param() { id }: PromotionIdParamsDto,
    @Body() { version, reason }: WithdrawApprovalRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return this.change(id, version, { kind: 'withdraw_approval', reason: reason?.trim() || null }, staff);
  }

  @Post(':id/pause')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Deja de aplicarse en los carritos' })
  pause(
    @Param() { id }: PromotionIdParamsDto,
    @Body() { version }: VersionedRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return this.change(id, version, { kind: 'pause' }, staff);
  }

  @Post(':id/archive')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Archiva para siempre (retira la solicitud de aprobación pendiente)' })
  archive(
    @Param() { id }: PromotionIdParamsDto,
    @Body() { version }: VersionedRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    return this.change(id, version, { kind: 'archive' }, staff);
  }

  @Post(':id/coupon-codes')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Código genérico, o personal si lleva `customerId`' })
  createCode(
    @Param() { id }: PromotionIdParamsDto,
    @Body() body: CreateCouponCodeRequestDto,
  ): Promise<{ id: string; code: string }> {
    return this.run(
      new CreateCouponCodeCommand(
        id,
        body.code,
        body.customerId ?? null,
        body.usageLimitPerCode ?? null,
        body.expiresAt ?? null,
      ),
    );
  }

  @Patch(':id/coupon-codes/:codeId')
  @RequirePermissions(WRITE)
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Activa o desactiva el código' })
  async setCodeActive(
    @Param() { id, codeId }: CouponCodeParamsDto,
    @Body() { isActive }: SetCouponCodeActiveRequestDto,
  ): Promise<void> {
    await this.run(new SetCouponCodeActiveCommand(id, codeId, isActive));
  }

  private change(
    id: string,
    version: number,
    operation: PromotionOperation,
    staff: AuthenticatedStaff,
  ): Promise<PromotionRef> {
    return this.run(
      new ChangePromotionCommand(id, version, operation, { userId: staff.userId, name: staff.name }),
    );
  }
}
