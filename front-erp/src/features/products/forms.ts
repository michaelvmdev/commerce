import type { FieldOption, FieldSpec } from '@/components/action/fields';
import type { LabelMap } from '@/lib/labels';

export interface Reference {
  readonly id: string;
  readonly name: string;
  readonly isActive?: boolean;
  readonly code?: string;
}

export const TAX_OPTIONS: FieldOption[] = [
  { value: 'gravado', label: 'Gravado (IGV)' },
  { value: 'exonerado', label: 'Exonerado' },
  { value: 'inafecto', label: 'Inafecto' },
];

export const STATUS_MAP: LabelMap = {
  active: ['Activo', 'success'],
  inactive: ['Inactivo', 'secondary'],
  archived: ['Archivado', 'outline'],
};

export const KIND_OPTIONS: FieldOption[] = [
  { value: 'simple', label: 'Simple (una sola variante)' },
  { value: 'variant', label: 'Con variantes (talla, color…)' },
];

export const STATUS_OPTIONS: FieldOption[] = [
  { value: 'active', label: 'Activo' },
  { value: 'inactive', label: 'Inactivo' },
  { value: 'archived', label: 'Archivado (no se puede reactivar)' },
];

export function referenceOptions(items: readonly Reference[]): FieldOption[] {
  return items
    .filter((item) => item.isActive !== false)
    .map((item) => ({ value: item.id, label: item.code ? `${item.name} (${item.code})` : item.name }));
}

/** Campos de una variante (también las filas del alta del producto). */
export function variantFields(defaults: Partial<Record<string, unknown>> = {}, withSku = true): FieldSpec[] {
  return [
    ...(withSku
      ? [
          {
            name: 'sku',
            label: 'SKU',
            required: true,
            maxLength: 64,
            defaultValue: (defaults.sku as string) ?? null,
          },
        ]
      : []),
    { name: 'name', label: 'Nombre', maxLength: 200, defaultValue: (defaults.name as string) ?? null },
    ...(withSku
      ? [{ name: 'optionValues', label: 'Opciones', kind: 'pairs' as const, defaultValue: null }]
      : []),
    {
      name: 'barcode',
      label: 'Código de barras',
      maxLength: 64,
      defaultValue: (defaults.barcode as string) ?? null,
    },
    {
      name: 'taxCategory',
      label: 'IGV',
      kind: 'select',
      options: TAX_OPTIONS,
      defaultValue: (defaults.taxCategory as string) ?? 'gravado',
    },
    {
      name: 'weightGrams',
      label: 'Peso (g)',
      kind: 'integer',
      min: 0,
      defaultValue: (defaults.weightGrams as number) ?? null,
    },
  ];
}

export function productFields(
  categories: readonly Reference[],
  brands: readonly Reference[],
  defaults: {
    name?: string;
    description?: string | null;
    categoryId?: string | null;
    brandId?: string | null;
  } = {},
): FieldSpec[] {
  return [
    {
      name: 'name',
      label: 'Nombre',
      required: true,
      maxLength: 200,
      wide: true,
      defaultValue: defaults.name ?? null,
    },
    {
      name: 'categoryId',
      label: 'Categoría',
      kind: 'select',
      options: referenceOptions(categories),
      defaultValue: defaults.categoryId ?? null,
    },
    {
      name: 'brandId',
      label: 'Marca',
      kind: 'select',
      options: referenceOptions(brands),
      defaultValue: defaults.brandId ?? null,
    },
    {
      name: 'description',
      label: 'Descripción interna',
      kind: 'textarea',
      maxLength: 4000,
      defaultValue: defaults.description ?? null,
    },
  ];
}

export function newProductFields(
  categories: readonly Reference[],
  brands: readonly Reference[],
): FieldSpec[] {
  return [
    ...productFields(categories, brands),
    {
      name: 'kind',
      label: 'Tipo',
      kind: 'select',
      required: true,
      options: KIND_OPTIONS,
      defaultValue: 'simple',
    },
    {
      name: 'variants',
      label: 'Variantes',
      kind: 'lines',
      required: true,
      help: 'Un producto simple lleva una sola. Opciones como «Talla: M, Color: Rojo».',
      fields: variantFields().map((field) => ({ ...field, required: field.name === 'sku' })),
    },
  ];
}

export function priceFields(
  current: { priceCents?: number; compareAtPriceCents?: number | null } | null,
): FieldSpec[] {
  return [
    {
      name: 'priceCents',
      label: 'Precio con IGV',
      kind: 'money',
      required: true,
      min: 0,
      defaultValue: current?.priceCents ?? null,
    },
    {
      name: 'compareAtPriceCents',
      label: 'Precio «antes»',
      kind: 'money',
      min: 0,
      help: 'Opcional: se muestra tachado en la tienda.',
      defaultValue: current?.compareAtPriceCents ?? null,
    },
    {
      name: 'minimumPriceCents',
      label: 'Precio mínimo',
      kind: 'money',
      min: 0,
      help: 'Tope para descuentos manuales.',
    },
    { name: 'reason', label: 'Motivo del cambio', maxLength: 200 },
  ];
}
