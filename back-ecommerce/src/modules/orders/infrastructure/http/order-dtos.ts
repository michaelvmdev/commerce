import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { AddressRequestDto } from '../../../customers/infrastructure/http/address-dtos';
import { type CheckoutRequest } from '../../application/checkout';
import { type OrderDocument } from '../../application/order-documents';
import { documentFullNumber } from '../../domain/order-document';
import { type OrderShipment } from '../../domain/order-shipments';
import { type OrderSummary } from '../../application/ports';
import { type OrderProps, type OrderStatus } from '../../domain/order';

const nullable = (_o: object, value: unknown) => value !== null;
const ORDER_STATUSES: readonly OrderStatus[] = ['pending_payment', 'confirmed', 'completed', 'cancelled'];

// ─── Petición del checkout ────────────────────────────────────────────────────

class CheckoutContactDto {
  @ApiPropertyOptional({
    nullable: true,
    example: 'ana@example.com',
    description: 'Obligatorio para invitados',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(254)
  email?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'Ana Torres', description: 'Por defecto, el de la cuenta' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(200)
  name?: string | null;
  @ApiPropertyOptional({ nullable: true, example: '987654321' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(20)
  phone?: string | null;
}

class CheckoutInvoiceDto {
  @ApiProperty({ enum: ['boleta', 'factura'] }) @IsIn(['boleta', 'factura']) kind!: 'boleta' | 'factura';
  @ApiProperty({ enum: ['dni', 'ce', 'passport', 'ruc'], description: 'Factura: ruc' })
  @IsIn(['dni', 'ce', 'passport', 'ruc'])
  documentType!: string;
  @ApiProperty({ example: '12345678' }) @IsString() @MaxLength(20) documentNumber!: string;
  @ApiProperty({ example: 'Ana Torres', description: 'Nombre (boleta) o razón social (factura)' })
  @IsString()
  @MaxLength(200)
  name!: string;
  @ApiPropertyOptional({ nullable: true, description: 'Domicilio fiscal (solo factura)' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(250)
  fiscalAddress?: string | null;
}

export class CheckoutRequestDto {
  @ApiProperty({ type: CheckoutContactDto })
  @ValidateNested()
  @Type(() => CheckoutContactDto)
  contact!: CheckoutContactDto;
  @ApiPropertyOptional({ format: 'uuid', description: 'Dirección de la libreta (solo con sesión)' })
  @IsOptional()
  @IsUUID()
  shippingAddressId?: string;
  @ApiPropertyOptional({ type: AddressRequestDto, description: 'Dirección nueva (si no se usa la libreta)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => AddressRequestDto)
  shippingAddress?: AddressRequestDto;
  @ApiProperty({ type: CheckoutInvoiceDto })
  @ValidateNested()
  @Type(() => CheckoutInvoiceDto)
  invoice!: CheckoutInvoiceDto;
  @ApiProperty({ description: 'Acepta los T&C y la política de privacidad vigentes' })
  @IsBoolean()
  acceptTerms!: boolean;
  @ApiProperty({ example: 12_900, description: 'Total que el cliente vio (céntimos con IGV)' })
  @IsInt()
  @Min(0)
  expectedTotalCents!: number;
  @ApiPropertyOptional({ nullable: true, example: 'Tocar el timbre del 501' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(500)
  customerNote?: string | null;

  /** null si falta la dirección o vienen las dos formas a la vez. */
  static toRequest(dto: CheckoutRequestDto): CheckoutRequest | null {
    const hasId = dto.shippingAddressId !== undefined;
    const hasAddress = dto.shippingAddress !== undefined;
    if (hasId === hasAddress) return null;
    return {
      contact: {
        email: dto.contact.email ?? null,
        name: dto.contact.name ?? null,
        phone: dto.contact.phone ?? null,
      },
      shippingAddress: hasId
        ? { kind: 'saved', addressId: dto.shippingAddressId! }
        : { kind: 'new', address: AddressRequestDto.toInput(dto.shippingAddress!) },
      invoice: {
        kind: dto.invoice.kind,
        documentType: dto.invoice.documentType,
        documentNumber: dto.invoice.documentNumber,
        name: dto.invoice.name,
        fiscalAddress: dto.invoice.fiscalAddress ?? null,
      },
      acceptTerms: dto.acceptTerms,
      expectedTotalCents: dto.expectedTotalCents,
      customerNote: dto.customerNote ?? null,
    };
  }
}

export class OrderParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() orderId!: string;
}

export class StoreCancelOrderRequestDto {
  @ApiPropertyOptional({ nullable: true, example: 'Me equivoqué de talla' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(250)
  reason?: string | null;
}

export class StaffCancelOrderRequestDto {
  @ApiProperty({ example: 'Sospecha de fraude' }) @IsString() @MaxLength(250) reason!: string;
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
}

export class ListOrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ORDER_STATUSES }) @IsOptional() @IsIn(ORDER_STATUSES) status?: OrderStatus;
  @ApiPropertyOptional({ description: 'Número (#10458) o parte del correo' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

// ─── Respuestas ───────────────────────────────────────────────────────────────

class OrderLineDiscountDto {
  @ApiProperty() description!: string;
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
  @ApiProperty() amountCents!: number;
}

class OrderLineDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) variantId!: string | null;
  @ApiProperty() sku!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty({ nullable: true, type: String }) variantTitle!: string | null;
  @ApiProperty({ type: 'array', items: { type: 'object' } }) options!: { name: string; value: string }[];
  @ApiProperty({ nullable: true, type: String }) imageUrl!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty({ description: 'Con IGV' }) unitPriceCents!: number;
  @ApiProperty() lineSubtotalCents!: number;
  @ApiProperty() discountCents!: number;
  @ApiProperty({ description: 'Precio efectivo tras descuentos prorrateados' }) totalCents!: number;
  @ApiProperty({ enum: ['gravado', 'exonerado', 'inafecto'] }) taxCategory!: string;
  @ApiProperty({ description: 'IGV contenido en el total' }) taxCents!: number;
  @ApiProperty() isGift!: boolean;
  @ApiProperty({ type: [OrderLineDiscountDto] }) discounts!: OrderLineDiscountDto[];
}

class OrderAddressDto {
  @ApiProperty() recipientName!: string;
  @ApiProperty() phone!: string;
  @ApiProperty() ubigeoCode!: string;
  @ApiProperty() department!: string;
  @ApiProperty() province!: string;
  @ApiProperty() district!: string;
  @ApiProperty() addressLine1!: string;
  @ApiProperty({ nullable: true, type: String }) addressLine2!: string | null;
  @ApiProperty({ nullable: true, type: String }) reference!: string | null;
}

class OrderInvoiceDto {
  @ApiProperty({ enum: ['boleta', 'factura'] }) kind!: string;
  @ApiProperty() documentType!: string;
  @ApiProperty() documentNumber!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) fiscalAddress!: string | null;
}

class OrderShippingDto {
  @ApiProperty() methodCode!: string;
  @ApiProperty() methodName!: string;
  @ApiProperty() priceCents!: number;
  @ApiProperty() discountCents!: number;
  @ApiProperty() finalPriceCents!: number;
  @ApiProperty({ nullable: true, type: String, example: '2026-12-16' }) estimatedFrom!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2026-12-17' }) estimatedTo!: string | null;
}

class OrderTotalsDto {
  @ApiProperty() itemsSubtotalCents!: number;
  @ApiProperty() itemsDiscountCents!: number;
  @ApiProperty() orderDiscountCents!: number;
  @ApiProperty() shippingCents!: number;
  @ApiProperty() shippingDiscountCents!: number;
  @ApiProperty({ description: 'IGV contenido en el total' }) taxCents!: number;
  @ApiProperty() totalCents!: number;
}

class OrderPromotionDto {
  @ApiProperty({ format: 'uuid' }) promotionId!: string;
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
  @ApiProperty() discountCents!: number;
}

class OrderTimelineEntryDto {
  @ApiProperty({ example: 'order.placed' }) type!: string;
  @ApiProperty({ nullable: true, type: String }) toStatus!: string | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty() occurredAt!: Date;
}

/** Pedido visto por el cliente (o el invitado): sin datos internos. */
export class OrderResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 10458 }) number!: number;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty() paymentStatus!: string;
  @ApiProperty() fulfillmentStatus!: string;
  @ApiProperty({ example: 'PEN' }) currency!: string;
  @ApiProperty() email!: string;
  @ApiProperty() phone!: string;
  @ApiProperty() customerName!: string;
  @ApiProperty({ type: [OrderLineDto] }) lines!: OrderLineDto[];
  @ApiProperty({ type: OrderAddressDto }) shippingAddress!: OrderAddressDto;
  @ApiProperty({ type: OrderInvoiceDto }) invoice!: OrderInvoiceDto;
  @ApiProperty({ type: OrderShippingDto }) shipping!: OrderShippingDto;
  @ApiProperty({ type: OrderTotalsDto }) totals!: OrderTotalsDto;
  @ApiProperty({ type: [OrderPromotionDto] }) promotions!: OrderPromotionDto[];
  @ApiProperty({ nullable: true, type: String }) customerNote!: string | null;
  @ApiProperty() placedAt!: Date;
  @ApiProperty({ nullable: true, type: Date, description: 'Hasta cuándo se puede pagar' })
  expiresAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) paidAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) cancelledAt!: Date | null;
  @ApiProperty({
    nullable: true,
    type: Date,
    description: 'Cierre: entregado y vencido el plazo de devolución',
  })
  completedAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) cancelReason!: string | null;
  @ApiProperty({ type: [OrderTimelineEntryDto] }) timeline!: OrderTimelineEntryDto[];
  @ApiProperty() version!: number;

  static from(order: OrderProps): OrderResponseDto {
    return {
      id: order.id,
      number: order.number,
      status: order.status,
      paymentStatus: order.paymentStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      currency: order.currency,
      email: order.email,
      phone: order.phone,
      customerName: order.customerName,
      lines: order.lines.map((line) => ({
        id: line.id,
        variantId: line.variantId,
        sku: line.sku,
        productTitle: line.productTitle,
        variantTitle: line.variantTitle,
        options: line.options.map((option) => ({ ...option })),
        imageUrl: line.imageUrl,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        lineSubtotalCents: line.lineSubtotalCents,
        discountCents: line.discountCents,
        totalCents: line.totalCents,
        taxCategory: line.taxCategory,
        taxCents: line.taxCents,
        isGift: line.isGift,
        discounts: line.adjustments.map((adjustment) => ({
          description: adjustment.description,
          couponCode: adjustment.couponCode,
          amountCents: adjustment.amountCents,
        })),
      })),
      shippingAddress: {
        recipientName: order.shippingAddress.recipientName,
        phone: order.shippingAddress.phone,
        ubigeoCode: order.shippingAddress.ubigeoCode,
        department: order.shippingAddress.department,
        province: order.shippingAddress.province,
        district: order.shippingAddress.district,
        addressLine1: order.shippingAddress.addressLine1,
        addressLine2: order.shippingAddress.addressLine2,
        reference: order.shippingAddress.reference,
      },
      invoice: { ...order.invoice },
      shipping: {
        methodCode: order.shippingLine.methodCode,
        methodName: order.shippingLine.methodName,
        priceCents: order.shippingLine.priceCents,
        discountCents: order.shippingLine.discountCents,
        finalPriceCents: order.shippingLine.priceCents - order.shippingLine.discountCents,
        estimatedFrom: order.shippingLine.estimatedFrom,
        estimatedTo: order.shippingLine.estimatedTo,
      },
      totals: { ...order.totals },
      promotions: order.redemptions.map((redemption) => ({
        promotionId: redemption.promotionId,
        couponCode: redemption.couponCode,
        discountCents: redemption.discountCents,
      })),
      customerNote: order.customerNote,
      placedAt: order.placedAt,
      expiresAt: order.expiresAt,
      paidAt: order.paidAt,
      cancelledAt: order.cancelledAt,
      completedAt: order.completedAt,
      cancelReason: order.cancelReason,
      timeline: order.events
        .filter((event) => event.visibleToCustomer)
        .map((event) => ({
          type: event.type,
          toStatus: event.toStatus,
          note: event.note,
          occurredAt: event.occurredAt,
        })),
      version: order.version,
    };
  }
}

class StaffOrderEventDto extends OrderTimelineEntryDto {
  @ApiProperty({ nullable: true, type: String }) fromStatus!: string | null;
  @ApiProperty({ enum: ['customer', 'staff', 'system'] }) actorType!: string;
  @ApiProperty({ nullable: true, type: String }) actorId!: string | null;
  @ApiProperty() visibleToCustomer!: boolean;
}

class StaffRedemptionDto extends OrderPromotionDto {
  @ApiProperty({ enum: ['reserved', 'confirmed', 'released'] }) status!: string;
}

/** Pedido visto por el personal: historial completo, canjes con su estado y datos de auditoría. */
export class BackofficeOrderResponseDto extends OrderResponseDto {
  @ApiProperty({ nullable: true, type: String }) customerId!: string | null;
  @ApiProperty({ nullable: true, type: String }) cartId!: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelledBy!: string | null;
  @ApiProperty({ nullable: true, type: String }) termsVersionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) privacyVersionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) ip!: string | null;
  @ApiProperty({ nullable: true, type: String }) userAgent!: string | null;
  @ApiProperty({ type: [StaffRedemptionDto] }) redemptions!: StaffRedemptionDto[];
  @ApiProperty({ type: [StaffOrderEventDto] }) events!: StaffOrderEventDto[];

  static override from(order: OrderProps): BackofficeOrderResponseDto {
    return {
      ...OrderResponseDto.from(order),
      customerId: order.customerId,
      cartId: order.cartId,
      cancelledBy: order.cancelledBy,
      termsVersionId: order.termsVersionId,
      privacyVersionId: order.privacyVersionId,
      ip: order.client.ip,
      userAgent: order.client.userAgent,
      redemptions: order.redemptions.map((redemption) => ({ ...redemption })),
      events: order.events.map((event) => ({
        type: event.type,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        actorType: event.actor.type,
        actorId: event.actor.id,
        note: event.note,
        visibleToCustomer: event.visibleToCustomer,
        occurredAt: event.occurredAt,
      })),
    };
  }
}

class OrderSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() number!: number;
  @ApiProperty({ enum: ORDER_STATUSES }) status!: string;
  @ApiProperty() paymentStatus!: string;
  @ApiProperty() fulfillmentStatus!: string;
  @ApiProperty() email!: string;
  @ApiProperty() customerName!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty() totalCents!: number;
  @ApiProperty() placedAt!: Date;
}

export class OrderListResponseDto extends PageMetaDto {
  @ApiProperty({ type: [OrderSummaryDto] }) items!: OrderSummaryDto[];

  static from(
    result: { items: OrderSummary[]; total: number },
    query: { page: number; pageSize: number },
  ): OrderListResponseDto {
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map((item) => ({ ...item })),
    };
  }
}

// ─── Comprobantes electrónicos (del ERP) ──────────────────────────────────────

export class OrderDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['boleta', 'factura', 'nota_credito', 'nota_debito'] }) docType!: string;
  @ApiProperty({ example: 'B001' }) series!: string;
  @ApiProperty({ example: 7 }) number!: number;
  @ApiProperty({ example: 'B001-00000007' }) fullNumber!: string;
  @ApiProperty() issuedAt!: Date;
  @ApiProperty({ description: 'Céntimos, IGV incluido' }) totalCents!: number;
  @ApiProperty({ enum: ['accepted', 'observed'] }) sunatStatus!: string;
  @ApiProperty({ nullable: true, type: String }) pdfUrl!: string | null;
  @ApiProperty({ nullable: true, type: String }) xmlUrl!: string | null;

  static from(document: OrderDocument): OrderDocumentDto {
    return {
      id: document.id,
      docType: document.docType,
      series: document.series,
      number: document.number,
      fullNumber: documentFullNumber(document),
      issuedAt: document.issuedAt,
      totalCents: document.totalCents,
      sunatStatus: document.sunatStatus,
      pdfUrl: document.pdfUrl,
      xmlUrl: document.xmlUrl,
    };
  }
}

class ShipmentCarrierDto {
  @ApiProperty({ example: 'OLVA' }) code!: string;
  @ApiProperty({ example: 'Olva Courier' }) name!: string;
}

class ShipmentItemDto {
  @ApiProperty({ format: 'uuid' }) orderLineId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() quantity!: number;
}

export class OrderShipmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'WEB-10004-1' }) number!: string;
  @ApiProperty({ enum: ['dispatched', 'delivered'] }) status!: string;
  @ApiProperty({ type: ShipmentCarrierDto, nullable: true }) carrier!: ShipmentCarrierDto | null;
  @ApiProperty({ nullable: true, type: String }) trackingNumber!: string | null;
  @ApiProperty({ nullable: true, type: String }) trackingUrl!: string | null;
  @ApiProperty() dispatchedAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) deliveredAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) receivedBy!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2027-01-12' }) estimatedFrom!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '2027-01-15' }) estimatedTo!: string | null;
  @ApiProperty({ type: [ShipmentItemDto] }) items!: ShipmentItemDto[];

  static from(shipment: OrderShipment): OrderShipmentDto {
    return {
      id: shipment.id,
      number: shipment.number,
      status: shipment.status,
      carrier: shipment.carrier,
      trackingNumber: shipment.trackingNumber,
      trackingUrl: shipment.trackingUrl,
      dispatchedAt: shipment.dispatchedAt,
      deliveredAt: shipment.deliveredAt,
      receivedBy: shipment.receivedBy,
      estimatedFrom: shipment.estimatedFrom,
      estimatedTo: shipment.estimatedTo,
      items: shipment.items.map((item) => ({ ...item })),
    };
  }
}

export class LookupGuestOrderRequestDto {
  @ApiProperty({ example: '10023', description: 'Número del pedido, con o sin #' })
  @IsString()
  @Matches(/^\s*(?:N\.?º\s*)?#?\s*\d{1,12}\s*$/i, { message: 'Escribe el número del pedido' })
  number!: string;

  @ApiProperty({ example: 'ana@example.com', description: 'El correo con que se hizo el pedido' })
  @IsString()
  @MaxLength(254)
  email!: string;

  static number(body: LookupGuestOrderRequestDto): number {
    return Number(/\d{1,12}/.exec(body.number)?.[0] ?? '0');
  }
}

export class GuestOrderAccessResponseDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ description: 'Enlace firmado del pedido: va en `X-Order-Token`' }) accessToken!: string;
}
