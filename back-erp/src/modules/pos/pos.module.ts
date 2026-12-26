import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { InventoryModule } from '../inventory/inventory.module';
import {
  POS_POLICY,
  POS_READ_MODEL,
  POS_REFERENCE_DATA,
  POS_REGISTER_REPOSITORY,
  POS_RETURNS,
  POS_SALES,
  POS_SESSION_REPOSITORY,
} from './application/ports';
import {
  CreatePosReturnHandler,
  CreatePosSaleHandler,
  PosReturnCompleter,
  PosSaleCompleter,
  RetryPosReturnHandler,
  RetryPosSaleHandler,
  RunPosPendingStepsHandler,
} from './application/sale-commands';
import {
  ClosePosSessionHandler,
  CreatePosRegisterHandler,
  OpenPosSessionHandler,
  RegisterCashMovementHandler,
  UpdatePosRegisterHandler,
} from './application/session-commands';
import { PosController, PosCronController } from './infrastructure/http/pos.controller';
import {
  PrismaPosReferenceData,
  PrismaPosRegisters,
  PrismaPosReturns,
  PrismaPosSales,
  PrismaPosSessions,
  SettingsPosPolicy,
} from './infrastructure/persistence/prisma-pos';
import { PrismaPosReadModel } from './infrastructure/persistence/prisma-pos-read-model';

/**
 * Punto de venta de la tienda física (doc 19): cajas, turnos con fondo, movimientos y arqueo ciego,
 * ventas `POS-` con descuento tope por política y cobro registrado a mano (efectivo, tarjeta en el
 * terminal, Yape/Plin), anulación en el turno y devoluciones. Todo termina en el mismo modelo: pedido
 * de venta del canal `pos` entregado en el acto, salida del almacén de la tienda, boleta o factura
 * (`billing`) y cuenta por cobrar al adquirente (`receivables`).
 */
@Module({
  imports: [CqrsModule, InventoryModule],
  controllers: [PosController, PosCronController],
  providers: [
    { provide: POS_REGISTER_REPOSITORY, useClass: PrismaPosRegisters },
    { provide: POS_SESSION_REPOSITORY, useClass: PrismaPosSessions },
    { provide: POS_REFERENCE_DATA, useClass: PrismaPosReferenceData },
    { provide: POS_POLICY, useClass: SettingsPosPolicy },
    { provide: POS_SALES, useClass: PrismaPosSales },
    { provide: POS_RETURNS, useClass: PrismaPosReturns },
    { provide: POS_READ_MODEL, useClass: PrismaPosReadModel },
    PosSaleCompleter,
    PosReturnCompleter,
    CreatePosRegisterHandler,
    UpdatePosRegisterHandler,
    OpenPosSessionHandler,
    RegisterCashMovementHandler,
    ClosePosSessionHandler,
    CreatePosSaleHandler,
    RetryPosSaleHandler,
    CreatePosReturnHandler,
    RetryPosReturnHandler,
    RunPosPendingStepsHandler,
  ],
})
export class PosModule {}
