import { Inject, Injectable } from '@nestjs/common';
import { addBusinessDays, limaDate } from '@commerce/peru';

import { HOLIDAY_CALENDAR, type HolidayCalendar } from '../../../shared/application/geography';
import { type Parcel, QUOTE_HORIZON_DAYS, quoteShipping, type ShippingQuote } from '../domain/shipping-quote';
import { SHIPPING_QUERIES, type ShippingQueries } from './ports';

export interface QuoteRequest {
  readonly ubigeoCode: string;
  readonly parcel: Parcel;
  readonly now: Date;
}

/** Cotiza el envío a un distrito: zonas que lo cubren, métodos activos y feriados (doc 05 §6). */
@Injectable()
export class ShippingQuoter {
  constructor(
    @Inject(SHIPPING_QUERIES) private readonly queries: ShippingQueries,
    @Inject(HOLIDAY_CALENDAR) private readonly holidays: HolidayCalendar,
  ) {}

  async quote({ ubigeoCode, parcel, now }: QuoteRequest): Promise<ShippingQuote> {
    const zones = await this.queries.activeZonesCovering(ubigeoCode);
    if (zones.length === 0) return { zone: null, options: [] };
    const today = limaDate(now);
    const [methods, holidays] = await Promise.all([
      this.queries.methods(),
      // Margen holgado: los fines de semana y feriados alargan la ventana en días calendario.
      this.holidays.between(today, addBusinessDays(today, QUOTE_HORIZON_DAYS, new Set())),
    ]);
    return quoteShipping({ ubigeoCode, zones, methods, parcel, now, holidays });
  }
}
