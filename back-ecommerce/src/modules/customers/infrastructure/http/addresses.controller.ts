import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';

import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  type AddressOperation,
  type AddressView,
  ChangeAddressBookCommand,
  ListAddressesQuery,
} from '../../application/addresses';
import { type VerifiedCustomer } from '../security/customer-security';
import {
  AddressParamsDto,
  AddressRequestDto,
  AddressResponseDto,
  SetDefaultAddressRequestDto,
} from './address-dtos';
import { CurrentCustomer, CustomerAuth } from './customer-auth';

/**
 * Libreta de direcciones del cliente (doc 04 §2.2): Ubigeo INEI, referencia y una predeterminada
 * de envío y otra de facturación. El checkout copia la dirección al pedido.
 */
@ApiTags('clientes · direcciones')
@CustomerAuth()
@Controller('customers/me/addresses')
export class CustomerAddressesController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @ApiOkResponse({ type: [AddressResponseDto], description: 'La predeterminada de envío primero' })
  async list(@CurrentCustomer() customer: VerifiedCustomer): Promise<AddressResponseDto[]> {
    const views = unwrapOrThrow(
      await this.queries.execute<ListAddressesQuery, Result<AddressView[], DomainError>>(
        new ListAddressesQuery(customer.customerId),
      ),
    );
    return views.map((view) => AddressResponseDto.from(view));
  }

  @Post()
  @ApiCreatedResponse({ type: AddressResponseDto, description: 'La primera queda como predeterminada' })
  add(@CurrentCustomer() customer: VerifiedCustomer, @Body() body: AddressRequestDto) {
    return this.change(customer, {
      kind: 'add',
      input: AddressRequestDto.toInput(body),
      makeDefault: AddressRequestDto.defaults(body),
    });
  }

  @Put(':addressId')
  @ApiOkResponse({ type: AddressResponseDto })
  update(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() { addressId }: AddressParamsDto,
    @Body() body: AddressRequestDto,
  ) {
    return this.change(customer, {
      kind: 'update',
      addressId,
      input: AddressRequestDto.toInput(body),
      makeDefault: AddressRequestDto.defaults(body),
    });
  }

  @Post(':addressId/default')
  @HttpCode(200)
  @ApiOkResponse({ type: AddressResponseDto, description: 'Predeterminada de envío y/o de facturación' })
  setDefault(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() { addressId }: AddressParamsDto,
    @Body() body: SetDefaultAddressRequestDto,
  ) {
    return this.change(customer, {
      kind: 'set_default',
      addressId,
      choice: { shipping: body.shipping ?? false, billing: body.billing ?? false },
    });
  }

  @Delete(':addressId')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Se archiva; si era la predeterminada, pasa a la más reciente' })
  async remove(@CurrentCustomer() customer: VerifiedCustomer, @Param() { addressId }: AddressParamsDto) {
    await this.run(customer, { kind: 'remove', addressId });
  }

  private async change(customer: VerifiedCustomer, operation: AddressOperation): Promise<AddressResponseDto> {
    return AddressResponseDto.from((await this.run(customer, operation))!);
  }

  private async run(customer: VerifiedCustomer, operation: AddressOperation): Promise<AddressView | null> {
    return unwrapOrThrow(
      await this.commands.execute<ChangeAddressBookCommand, Result<AddressView | null, DomainError>>(
        new ChangeAddressBookCommand(customer.customerId, operation),
      ),
    );
  }
}
