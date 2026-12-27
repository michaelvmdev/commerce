import type { ProductResponseDto, VariantResponseDto } from '@/generated/erp/model';

export const PRODUCT_STATUS_LABELS: Record<ProductResponseDto['status'], string> = {
  active: 'Activo',
  inactive: 'Inactivo',
  archived: 'Archivado',
};

export const PRODUCT_STATUS_VARIANTS: Record<
  ProductResponseDto['status'],
  'success' | 'secondary' | 'outline'
> = {
  active: 'success',
  inactive: 'secondary',
  archived: 'outline',
};

export const TAX_LABELS: Record<VariantResponseDto['taxCategory'], string> = {
  gravado: 'Gravado (IGV)',
  exonerado: 'Exonerado',
  inafecto: 'Inafecto',
};

/** Rango de precios con IGV de las variantes con precio: «S/ 49.90» o «S/ 49.90 – S/ 59.90». */
export function priceRange(variants: readonly VariantResponseDto[]): { min: number; max: number } | null {
  const prices = variants.flatMap((variant) => (variant.price === null ? [] : [variant.price.priceCents]));
  if (prices.length === 0) return null;
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

/** «Color: Rojo · Talla: M» (el Swagger tipa `optionValues` como objeto libre). */
export function optionLabel(optionValues: unknown): string {
  if (typeof optionValues !== 'object' || optionValues === null) return '';
  return Object.entries(optionValues as Record<string, unknown>)
    .filter(([, value]) => typeof value === 'string' && value !== '')
    .map(([name, value]) => `${name}: ${String(value)}`)
    .join(' · ');
}
