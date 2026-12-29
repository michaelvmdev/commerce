import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export type MethodKind =
  'home_delivery' | 'express' | 'same_day' | 'agency_pickup' | 'store_pickup' | 'scheduled';
export type RateType = 'flat' | 'weight_based' | 'order_value';

export interface ShippingMethod {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: MethodKind;
  readonly description: string | null;
  readonly cutoffTime: string | null;
  readonly preparationDays: number;
  readonly carrierCode: string | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly requiresAddress: boolean;
  readonly version: number;
}

export interface ShippingZoneRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly priority: number;
  readonly isActive: boolean;
  readonly prefixCount: number;
  readonly rateCount: number;
  readonly version: number;
}

export interface ShippingRate {
  readonly methodId: string;
  readonly type: RateType;
  readonly minWeightGrams: number | null;
  readonly maxWeightGrams: number | null;
  readonly minOrderCents: number | null;
  readonly maxOrderCents: number | null;
  readonly priceCents: number;
  readonly extraPerKgCents: number | null;
  readonly transitDaysMin: number;
  readonly transitDaysMax: number;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly isActive: boolean;
}

export interface ShippingZone {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly priority: number;
  readonly isActive: boolean;
  readonly ubigeoPrefixes: readonly string[];
  readonly rates: readonly ShippingRate[];
  readonly version: number;
}

export const METHOD_KIND: LabelMap = {
  home_delivery: ['A domicilio'],
  express: ['Express'],
  same_day: ['El mismo día'],
  agency_pickup: ['Recojo en agencia', 'secondary'],
  store_pickup: ['Recojo en tienda', 'secondary'],
  scheduled: ['Programado'],
};

export const RATE_TYPE: LabelMap = {
  flat: ['Plana'],
  weight_based: ['Por peso'],
  order_value: ['Por monto del pedido'],
};

export const ACTIVE: LabelMap = {
  true: ['Activo', 'success'],
  false: ['Inactivo', 'outline'],
};

export const ACTIVE_F: LabelMap = {
  true: ['Activa', 'success'],
  false: ['Inactiva', 'outline'],
};

const KIND_OPTIONS: FieldOption[] = Object.entries(METHOD_KIND).map(([value, [label]]) => ({ value, label }));
const RATE_OPTIONS: FieldOption[] = Object.entries(RATE_TYPE).map(([value, [label]]) => ({ value, label }));

export function methodFields(method?: ShippingMethod): FieldSpec[] {
  return [
    {
      name: 'code',
      label: 'Código',
      required: true,
      maxLength: 40,
      defaultValue: method?.code,
      help: method ? 'No cambia' : 'En minúsculas, sin espacios (p. ej. standard)',
      placeholder: 'standard',
    },
    { name: 'name', label: 'Nombre', required: true, maxLength: 80, defaultValue: method?.name },
    {
      name: 'kind',
      label: 'Tipo',
      kind: 'select',
      required: true,
      options: KIND_OPTIONS,
      defaultValue: method?.kind ?? 'home_delivery',
      readOnly: method !== undefined,
      help: 'Recojo en agencia o tienda no pide dirección',
    },
    {
      name: 'preparationDays',
      label: 'Días hábiles de preparación',
      kind: 'integer',
      min: 0,
      max: 30,
      defaultValue: method?.preparationDays ?? 1,
    },
    {
      name: 'cutoffTime',
      label: 'Hora de corte (Lima)',
      placeholder: '14:00',
      emptyAs: 'null',
      defaultValue: method?.cutoffTime,
      help: 'Lo pagado después sale un día hábil más tarde',
    },
    {
      name: 'carrierCode',
      label: 'Courier',
      maxLength: 40,
      emptyAs: 'null',
      defaultValue: method?.carrierCode,
    },
    { name: 'sortOrder', label: 'Orden', kind: 'integer', min: 0, defaultValue: method?.sortOrder ?? 0 },
    {
      name: 'description',
      label: 'Descripción para el cliente',
      kind: 'textarea',
      maxLength: 300,
      emptyAs: 'null',
      defaultValue: method?.description,
      wide: true,
    },
    {
      name: 'isActive',
      label: 'Activo en el checkout',
      kind: 'checkbox',
      defaultValue: method?.isActive ?? true,
    },
  ];
}

function rateFields(methods: readonly ShippingMethod[]): FieldSpec[] {
  return [
    {
      name: 'methodId',
      label: 'Método',
      kind: 'select',
      required: true,
      options: methods.map((method) => ({ value: method.id, label: method.name })),
    },
    {
      name: 'type',
      label: 'Tarifa',
      kind: 'select',
      required: true,
      options: RATE_OPTIONS,
      defaultValue: 'flat',
    },
    { name: 'priceCents', label: 'Precio', kind: 'money', required: true },
    {
      name: 'transitDaysMin',
      label: 'Tránsito mín.',
      kind: 'integer',
      required: true,
      min: 0,
      defaultValue: 1,
    },
    {
      name: 'transitDaysMax',
      label: 'Tránsito máx.',
      kind: 'integer',
      required: true,
      min: 0,
      defaultValue: 3,
    },
    { name: 'minWeightGrams', label: 'Peso desde (g)', kind: 'integer', min: 0, emptyAs: 'null' },
    { name: 'maxWeightGrams', label: 'Peso hasta (g)', kind: 'integer', min: 0, emptyAs: 'null' },
    { name: 'extraPerKgCents', label: 'Extra por kg', kind: 'money', emptyAs: 'null' },
    { name: 'minOrderCents', label: 'Pedido desde', kind: 'money', emptyAs: 'null' },
    { name: 'maxOrderCents', label: 'Pedido hasta', kind: 'money', emptyAs: 'null' },
    { name: 'validFrom', label: 'Desde', kind: 'datetime', emptyAs: 'null' },
    { name: 'validTo', label: 'Hasta', kind: 'datetime', emptyAs: 'null' },
    { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: true },
  ];
}

export function zoneFields(methods: readonly ShippingMethod[], zone?: ShippingZone): FieldSpec[] {
  return [
    {
      name: 'code',
      label: 'Código',
      required: true,
      maxLength: 40,
      defaultValue: zone?.code,
      placeholder: 'LIMA',
    },
    { name: 'name', label: 'Nombre', required: true, maxLength: 80, defaultValue: zone?.name },
    {
      name: 'priority',
      label: 'Prioridad',
      kind: 'integer',
      defaultValue: zone?.priority ?? 0,
      help: 'Si dos zonas cubren un distrito, gana el prefijo más largo y luego la mayor prioridad',
    },
    {
      name: 'ubigeoPrefixes',
      label: 'Ubigeos',
      kind: 'list',
      required: true,
      defaultValue: zone?.ubigeoPrefixes ?? [],
      help: 'Prefijos de 2 (departamento), 4 (provincia) o 6 dígitos (distrito), uno por línea: 15, 1501, 150101',
    },
    {
      name: 'description',
      label: 'Descripción',
      kind: 'textarea',
      maxLength: 300,
      emptyAs: 'null',
      defaultValue: zone?.description,
      wide: true,
    },
    { name: 'isActive', label: 'Activa', kind: 'checkbox', defaultValue: zone?.isActive ?? true },
    {
      name: 'rates',
      label: 'Tarifas',
      kind: 'lines',
      fields: rateFields(methods),
      defaultValue: (zone?.rates ?? []) as unknown as readonly Readonly<Record<string, unknown>>[],
      help: 'Por peso: aplica entre el peso desde y hasta; cobra el precio más el extra por cada kg o fracción sobre el peso desde (sin peso conocido no aplica). Por monto: el rango del pedido.',
    },
  ];
}

/** «Hasta 3 kg», «S/ 100 a S/ 200»…: las condiciones de una tarifa en una línea. */
export function rateRange(rate: ShippingRate, money: (cents: number) => string): string {
  if (rate.type === 'weight_based') {
    const min = (rate.minWeightGrams ?? 0) / 1000;
    const range =
      rate.maxWeightGrams === null ? `desde ${min} kg` : `${min} a ${rate.maxWeightGrams / 1000} kg`;
    return rate.extraPerKgCents === null || rate.extraPerKgCents === 0
      ? range
      : `${range}; + ${money(rate.extraPerKgCents)} por kg o fracción sobre ${min} kg`;
  }
  if (rate.type === 'order_value') {
    const from = rate.minOrderCents === null ? null : money(rate.minOrderCents);
    const to = rate.maxOrderCents === null ? null : money(rate.maxOrderCents);
    return from && to
      ? `pedido de ${from} a ${to}`
      : from
        ? `pedido desde ${from}`
        : to
          ? `pedido hasta ${to}`
          : 'cualquier monto';
  }
  return 'siempre';
}
