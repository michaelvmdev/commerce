import { Body, Controller, Get, Header, Inject, Param, Post, Put } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';

import {
  UBIGEO_DIRECTORY,
  type UbigeoArea,
  type UbigeoDirectory,
} from '../../../../shared/application/geography';
import { Public, RequirePermissions, StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  GetShippingZoneQuery,
  ListShippingMethodsQuery,
  ListShippingZonesQuery,
  SaveShippingMethodCommand,
  SaveShippingZoneCommand,
  type ShippingRef,
} from '../../application/commands';
import { type ShippingZoneSummary } from '../../application/ports';
import { type ShippingMethodProps } from '../../domain/shipping-method';
import { type ShippingZoneProps } from '../../domain/shipping-zone';
import {
  DepartmentParamsDto,
  ProvinceParamsDto,
  ShippingIdParamsDto,
  ShippingMethodRequestDto,
  ShippingZoneRequestDto,
  UpdateShippingMethodRequestDto,
  UpdateShippingZoneRequestDto,
} from './shipping-dtos';

const WRITE = 'ecommerce:shipping_rates.write';

/**
 * Backoffice de envíos (doc 05 §6): métodos y zonas por Ubigeo con sus tarifas. El envío gratis
 * se configura como promoción de envío (`promotions`), no como tarifa.
 */
@ApiTags('backoffice · envíos')
@StaffAuth()
@Controller('backoffice/shipping')
export class ShippingBackofficeController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  private async run(command: object): Promise<ShippingRef> {
    return unwrapOrThrow(await this.commands.execute<object, Result<ShippingRef, DomainError>>(command));
  }

  @Get('methods')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Todos los métodos, en su orden' })
  methods(): Promise<ShippingMethodProps[]> {
    return this.queries.execute(new ListShippingMethodsQuery());
  }

  @Post('methods')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({
    description: 'Los de recojo (agencia/tienda) aún no se cotizan: esperan los puntos de recojo',
  })
  createMethod(@Body() body: ShippingMethodRequestDto): Promise<ShippingRef> {
    return this.run(new SaveShippingMethodCommand(null, null, ShippingMethodRequestDto.toDefinition(body)));
  }

  @Put('methods/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Todo salvo el código y el tipo' })
  updateMethod(
    @Param() { id }: ShippingIdParamsDto,
    @Body() { version, ...body }: UpdateShippingMethodRequestDto,
  ) {
    return this.run(new SaveShippingMethodCommand(id, version, ShippingMethodRequestDto.toDefinition(body)));
  }

  @Get('zones')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Zonas con la cantidad de prefijos y tarifas' })
  zones(): Promise<ShippingZoneSummary[]> {
    return this.queries.execute(new ListShippingZonesQuery());
  }

  @Post('zones')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Zona con sus prefijos de Ubigeo y tarifas por método' })
  createZone(@Body() body: ShippingZoneRequestDto): Promise<ShippingRef> {
    return this.run(new SaveShippingZoneCommand(null, null, ShippingZoneRequestDto.toDefinition(body)));
  }

  @Get('zones/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Zona completa con sus tarifas' })
  async zone(@Param() { id }: ShippingIdParamsDto): Promise<ShippingZoneProps> {
    return unwrapOrThrow(
      await this.queries.execute<GetShippingZoneQuery, Result<ShippingZoneProps, DomainError>>(
        new GetShippingZoneQuery(id),
      ),
    );
  }

  @Put('zones/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Reemplaza prefijos y tarifas' })
  updateZone(
    @Param() { id }: ShippingIdParamsDto,
    @Body() { version, ...body }: UpdateShippingZoneRequestDto,
  ) {
    return this.run(new SaveShippingZoneCommand(id, version, ShippingZoneRequestDto.toDefinition(body)));
  }
}

/** Selectores encadenados departamento → provincia → distrito (Ubigeo INEI, doc 04 §2.2). */
@ApiTags('tienda · ubigeos')
@Public()
@Controller('store/ubigeos')
export class StoreUbigeosController {
  constructor(@Inject(UBIGEO_DIRECTORY) private readonly ubigeos: UbigeoDirectory) {}

  @Get('departments')
  @Header('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800')
  @ApiOkResponse({ description: 'Departamentos (código de 2 dígitos)' })
  departments(): Promise<UbigeoArea[]> {
    return this.ubigeos.departments();
  }

  @Get('departments/:code/provinces')
  @Header('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800')
  @ApiOkResponse({ description: 'Provincias del departamento (4 dígitos)' })
  provinces(@Param() { code }: DepartmentParamsDto): Promise<UbigeoArea[]> {
    return this.ubigeos.provinces(code);
  }

  @Get('provinces/:code/districts')
  @Header('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800')
  @ApiOkResponse({ description: 'Distritos de la provincia: su código es el Ubigeo (6 dígitos)' })
  districts(@Param() { code }: ProvinceParamsDto): Promise<UbigeoArea[]> {
    return this.ubigeos.districts(code);
  }
}
