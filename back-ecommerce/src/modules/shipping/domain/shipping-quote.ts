import { addBusinessDays, isBusinessDay, type IsoDate, limaDate } from '@commerce/peru';

import { type ShippingMethodKind, type ShippingMethodProps } from './shipping-method';
import { type ShippingRate, type ShippingZoneProps } from './shipping-zone';

/**
 * Cotización de envío (doc 05 §6), pura: con el Ubigeo de destino, el paquete y la hora, elige la
 * zona, la tarifa de cada método y la ventana de entrega en días hábiles de Perú. El envío gratis
 * no es una tarifa sino una promoción de envío (doc 03 §3.6): la aplica `promotions` después.
 */

export interface Parcel {
  /** Peso total; null si alguna variante no tiene peso (las tarifas por peso no aplican). */
  readonly weightGrams: number | null;
  /** Lo que se paga por los productos (después de descuentos): base de las tarifas por monto. */
  readonly merchandiseCents: number;
}

export interface DeliveryWindow {
  /** Fechas de Lima: «llega entre el jue 17 y el lun 21». */
  readonly from: IsoDate;
  readonly to: IsoDate;
}

export interface ShippingOption {
  readonly methodId: string;
  readonly methodCode: string;
  readonly name: string;
  readonly kind: ShippingMethodKind;
  readonly description: string | null;
  /** Precio con IGV, antes de promociones de envío. */
  readonly priceCents: number;
  readonly delivery: DeliveryWindow;
}

export interface QuoteInput {
  readonly ubigeoCode: string;
  readonly zones: readonly ShippingZoneProps[];
  readonly methods: readonly ShippingMethodProps[];
  readonly parcel: Parcel;
  readonly now: Date;
  readonly holidays: ReadonlySet<IsoDate>;
}

export interface ShippingQuote {
  readonly zone: { readonly id: string; readonly code: string; readonly name: string } | null;
  /** Del más barato al más caro (empate: el orden del método). */
  readonly options: readonly ShippingOption[];
}

/** Hasta cuántos días adelante pueden caer las fechas estimadas (para cargar los feriados). */
export const QUOTE_HORIZON_DAYS = 120;

export function resolveZone(
  ubigeoCode: string,
  zones: readonly ShippingZoneProps[],
): ShippingZoneProps | null {
  let best: { zone: ShippingZoneProps; length: number } | null = null;
  for (const zone of zones) {
    if (!zone.isActive) continue;
    const length = Math.max(
      0,
      ...zone.ubigeoPrefixes.filter((p) => ubigeoCode.startsWith(p)).map((p) => p.length),
    );
    if (length === 0) continue;
    if (
      best === null ||
      length > best.length ||
      (length === best.length &&
        (zone.priority > best.zone.priority ||
          (zone.priority === best.zone.priority && zone.code < best.zone.code)))
    ) {
      best = { zone, length };
    }
  }
  return best?.zone ?? null;
}

/** Precio de una tarifa para el paquete, o null si no aplica. */
export function ratePrice(rate: ShippingRate, parcel: Parcel, now: Date): number | null {
  if (!rate.isActive) return null;
  if ((rate.validFrom !== null && now < rate.validFrom) || (rate.validTo !== null && now >= rate.validTo))
    return null;
  switch (rate.type) {
    case 'flat':
      return rate.priceCents;
    case 'order_value': {
      const amount = parcel.merchandiseCents;
      const min = rate.minOrderCents ?? 0;
      return amount >= min && (rate.maxOrderCents === null || amount <= rate.maxOrderCents)
        ? rate.priceCents
        : null;
    }
    case 'weight_based': {
      const weight = parcel.weightGrams;
      const min = rate.minWeightGrams ?? 0;
      if (weight === null || weight < min || (rate.maxWeightGrams !== null && weight > rate.maxWeightGrams))
        return null;
      const extraKg = Math.ceil((weight - min) / 1000);
      return rate.priceCents + extraKg * (rate.extraPerKgCents ?? 0);
    }
  }
}

/**
 * Pago/pedido de hoy + preparación + tránsito, en días hábiles (sin sábados, domingos ni
 * feriados): después de la hora de corte, o en un día no hábil, cuenta desde el siguiente hábil.
 */
export function deliveryWindow(
  method: Pick<ShippingMethodProps, 'cutoffTime' | 'preparationDays'>,
  rate: Pick<ShippingRate, 'transitDaysMin' | 'transitDaysMax'>,
  now: Date,
  holidays: ReadonlySet<IsoDate>,
): DeliveryWindow {
  const today = limaDate(now);
  const limaMinutes = (now.getUTCHours() * 60 + now.getUTCMinutes() - 5 * 60 + 24 * 60) % (24 * 60);
  const [cutoffHours, cutoffMinutes] = (method.cutoffTime ?? '24:00').split(':').map(Number) as [
    number,
    number,
  ];
  const afterCutoff = limaMinutes >= cutoffHours * 60 + cutoffMinutes;
  const start = isBusinessDay(today, holidays) && !afterCutoff ? today : addBusinessDays(today, 1, holidays);
  const dispatch = addBusinessDays(start, method.preparationDays, holidays);
  return {
    from: addBusinessDays(dispatch, rate.transitDaysMin, holidays),
    to: addBusinessDays(dispatch, rate.transitDaysMax, holidays),
  };
}

export function quoteShipping(input: QuoteInput): ShippingQuote {
  const zone = resolveZone(input.ubigeoCode, input.zones);
  if (zone === null) return { zone: null, options: [] };
  const options: (ShippingOption & { sortOrder: number })[] = [];
  for (const method of input.methods) {
    // Los recojos esperan los puntos de recojo (`pickup_points`).
    if (!method.isActive || !method.requiresAddress) continue;
    let best: { rate: ShippingRate; price: number } | null = null;
    for (const rate of zone.rates) {
      if (rate.methodId !== method.id) continue;
      const price = ratePrice(rate, input.parcel, input.now);
      if (price !== null && (best === null || price < best.price)) best = { rate, price };
    }
    if (best === null) continue;
    options.push({
      methodId: method.id,
      methodCode: method.code,
      name: method.name,
      kind: method.kind,
      description: method.description,
      priceCents: best.price,
      delivery: deliveryWindow(method, best.rate, input.now, input.holidays),
      sortOrder: method.sortOrder,
    });
  }
  options.sort(
    (a, b) =>
      a.priceCents - b.priceCents || a.sortOrder - b.sortOrder || a.methodCode.localeCompare(b.methodCode),
  );
  return {
    zone: { id: zone.id, code: zone.code, name: zone.name },
    options: options.map(({ sortOrder: _sortOrder, ...option }) => option),
  };
}
