/** Reportes del ERP (`/reports`): tipos de las respuestas y pestañas de la sección. */

export const SALES_GROUPS = [
  { value: 'day', label: 'Día' },
  { value: 'month', label: 'Mes' },
  { value: 'product', label: 'Producto' },
  { value: 'category', label: 'Categoría' },
] as const;

export const VALUATION_GROUPS = [
  { value: 'category', label: 'Categoría' },
  { value: 'warehouse', label: 'Almacén' },
] as const;

interface SalesFigures {
  readonly orders: number;
  readonly units: number;
  readonly giftUnits: number;
  readonly returnedUnits: number;
  readonly listCents: number;
  readonly discountCents: number;
  readonly totalCents: number;
  readonly igvCents: number;
  readonly shippedNetCents: number;
  readonly costCents: number;
  readonly unitsPendingCost: number;
  readonly netCents: number;
  readonly marginCents: number;
  readonly marginPercent: number | null;
  readonly discountPercent: number | null;
}

export interface SalesReport {
  readonly from: string;
  readonly to: string;
  readonly groupBy: string;
  readonly rows: readonly (SalesFigures & { readonly key: string; readonly label: string })[];
  readonly totals: SalesFigures & {
    readonly shippingCents: number;
    readonly orderTotalCents: number;
    readonly averageOrderCents: number | null;
    readonly unitsPerOrder: number | null;
  };
}

interface ValuationFigures {
  readonly key: string;
  readonly label: string;
  readonly skus: number;
  readonly units: number;
  readonly valueCents: number;
}

export interface ValuationReport {
  readonly date: string | null;
  readonly groupBy: string;
  readonly rows: readonly (ValuationFigures & { readonly sharePercent: number | null })[];
  readonly total: ValuationFigures;
}

export interface DeadStockReport {
  readonly days: number;
  readonly cutoff: string;
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly valueCents: number;
  readonly items: readonly {
    readonly variantId: string;
    readonly sku: string;
    readonly description: string;
    readonly category: string | null;
    readonly units: number;
    readonly valueCents: number;
    readonly lastSaleAt: string | null;
    readonly firstEntryAt: string;
  }[];
}

export interface TaxBucket {
  readonly key: string;
  readonly documents: number;
  readonly taxableCents: number;
  readonly igvCents: number;
  readonly otherCents: number;
  readonly totalCents: number;
}

export interface IgvReport {
  readonly period: string;
  readonly from: string;
  readonly to: string;
  readonly sales: readonly TaxBucket[];
  readonly purchases: readonly TaxBucket[];
  readonly settlement: {
    readonly salesTaxableCents: number;
    readonly debitCents: number;
    readonly purchasesTaxableCents: number;
    readonly creditCents: number;
    readonly igvPayableCents: number;
    readonly creditBalanceCents: number;
  };
  readonly importPerceptionsCents: number;
  readonly pendingSunat: number;
}

export interface LossReport {
  readonly year: number;
  readonly rows: readonly {
    readonly kind: string;
    readonly label: string;
    readonly documents: number;
    readonly units: number;
    readonly valueCents: number;
  }[];
  readonly totalValueCents: number;
  readonly desmedroLimitCents: number | null;
  readonly desmedroValueCents: number;
  readonly notaryRequired: boolean | null;
}

/** Comprobante de venta (o moneda de las compras) de cada fila del IGV. */
export const TAX_BUCKET: Readonly<Record<string, string>> = {
  factura: 'Facturas',
  boleta: 'Boletas',
  nota_credito: 'Notas de crédito',
  nota_debito: 'Notas de débito',
  PEN: 'Compras en soles',
  USD: 'Compras en dólares (en soles)',
  DAM: 'Importaciones (DAM)',
};

const TABS = [
  { href: '/reportes', label: 'Ventas y margen' },
  { href: '/reportes/valorizacion', label: 'Valorización' },
  { href: '/reportes/sin-movimiento', label: 'Sin movimiento' },
  { href: '/reportes/igv', label: 'IGV del periodo' },
  { href: '/reportes/mermas', label: 'Mermas' },
] as const;

export const reportTabs = (active: (typeof TABS)[number]['href']) =>
  TABS.map((tab) => ({ ...tab, active: tab.href === active }));

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Fecha `YYYY-MM-DD` de la URL, o nada (el backend valida el rango y lo demás). */
export const dateParam = (value: string | undefined): string | undefined =>
  value !== undefined && DATE.test(value) ? value : undefined;
