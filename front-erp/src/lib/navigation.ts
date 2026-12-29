import { hasPermission } from './permissions';

export type NavIcon =
  | 'home'
  | 'approvals'
  | 'products'
  | 'complaints'
  | 'store'
  | 'orders'
  | 'shipping'
  | 'billing'
  | 'returns'
  | 'inventory'
  | 'purchasing'
  | 'payables'
  | 'treasury'
  | 'receivables'
  | 'accounting'
  | 'reports'
  | 'settings'
  | 'users'
  | 'promotions'
  | 'content'
  | 'customers'
  | 'reviews'
  | 'marketing'
  | 'support'
  | 'marketplaces'
  | 'pos'
  | 'customs'
  | 'imports'
  | 'payments'
  | 'loyalty'
  | 'notifications'
  | 'surveys'
  | 'b2b';

export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: NavIcon;
  /** Basta con uno; sin permiso, visible para todo el personal. */
  readonly permission?: string | readonly string[];
}

export interface NavGroup {
  readonly label: string;
  readonly items: readonly NavItem[];
}

/** Secciones del backoffice (se suman a medida que se construyen sus pantallas). */
export const NAVIGATION: readonly NavGroup[] = [
  {
    label: 'General',
    items: [
      { href: '/', label: 'Inicio', icon: 'home' },
      { href: '/aprobaciones', label: 'Aprobaciones', icon: 'approvals' },
    ],
  },
  {
    label: 'Catálogo',
    items: [
      { href: '/productos', label: 'Productos', icon: 'products', permission: 'erp:products.read' },
      {
        href: '/tienda/catalogo',
        label: 'Catálogo de la tienda',
        icon: 'store',
        permission: ['ecommerce:catalog.write', 'ecommerce:catalog.publish'],
      },
      {
        href: '/tienda/categorias',
        label: 'Categorías de la tienda',
        icon: 'store',
        permission: 'ecommerce:catalog.write',
      },
    ],
  },
  {
    label: 'Inventario',
    items: [
      { href: '/inventario', label: 'Stock', icon: 'inventory', permission: 'erp:inventory.read' },
      {
        href: '/inventario/documentos',
        label: 'Documentos',
        icon: 'inventory',
        permission: 'erp:inventory.read',
      },
      {
        href: '/inventario/movimientos',
        label: 'Kardex',
        icon: 'inventory',
        permission: 'erp:inventory.read',
      },
      {
        href: '/inventario/reservas',
        label: 'Reservas',
        icon: 'inventory',
        permission: 'erp:inventory.read',
      },
      {
        href: '/inventario/almacenes',
        label: 'Almacenes',
        icon: 'inventory',
        permission: 'erp:inventory.read',
      },
    ],
  },
  {
    label: 'Compras',
    items: [
      { href: '/compras', label: 'Órdenes de compra', icon: 'purchasing', permission: 'erp:purchasing.read' },
      {
        href: '/compras/recepciones',
        label: 'Recepciones',
        icon: 'purchasing',
        permission: 'erp:purchasing.read',
      },
      {
        href: '/compras/proveedores',
        label: 'Proveedores',
        icon: 'purchasing',
        permission: 'erp:purchasing.read',
      },
      {
        href: '/importaciones',
        label: 'Importaciones',
        icon: 'customs',
        permission: 'erp:customs.read',
      },
      {
        href: '/cuentas-por-pagar',
        label: 'Facturas de proveedor',
        icon: 'payables',
        permission: 'erp:payables.read',
      },
      {
        href: '/cuentas-por-pagar/saldos',
        label: 'Cuentas por pagar',
        icon: 'payables',
        permission: 'erp:payables.read',
      },
      {
        href: '/cuentas-por-pagar/detracciones',
        label: 'Detracciones',
        icon: 'payables',
        permission: 'erp:payables.read',
      },
    ],
  },
  {
    label: 'Tesorería',
    items: [
      { href: '/tesoreria', label: 'Lotes de pago', icon: 'treasury', permission: 'erp:treasury.read' },
      {
        href: '/tesoreria/cuotas',
        label: 'Cuotas por pagar',
        icon: 'treasury',
        permission: 'erp:treasury.read',
      },
      {
        href: '/tesoreria/pagos',
        label: 'Pagos a proveedores',
        icon: 'treasury',
        permission: 'erp:treasury.read',
      },
      {
        href: '/tesoreria/extractos',
        label: 'Conciliación bancaria',
        icon: 'treasury',
        permission: 'erp:treasury.read',
      },
      {
        href: '/tesoreria/cuentas',
        label: 'Cuentas bancarias',
        icon: 'treasury',
        permission: 'erp:treasury.read',
      },
    ],
  },
  {
    label: 'Cobranzas',
    items: [
      { href: '/cobranzas', label: 'Cartera B2B', icon: 'receivables', permission: 'erp:receivables.read' },
      {
        href: '/cobranzas/cobros',
        label: 'Cobros de clientes',
        icon: 'receivables',
        permission: 'erp:receivables.read',
      },
      {
        href: '/cobranzas/culqi',
        label: 'Cobros con tarjeta',
        icon: 'receivables',
        permission: 'erp:receivables.read',
      },
      {
        href: '/cobranzas/liquidaciones',
        label: 'Liquidaciones',
        icon: 'receivables',
        permission: 'erp:receivables.read',
      },
      {
        href: '/cobranzas/cierres',
        label: 'Cierre diario',
        icon: 'receivables',
        permission: 'erp:receivables.read',
      },
    ],
  },
  {
    label: 'Contabilidad',
    items: [
      { href: '/contabilidad', label: 'Asientos', icon: 'accounting', permission: 'erp:accounting.read' },
      {
        href: '/contabilidad/manuales',
        label: 'Asientos manuales',
        icon: 'accounting',
        permission: 'erp:accounting.read',
      },
      {
        href: '/contabilidad/periodos',
        label: 'Periodos y cierre',
        icon: 'accounting',
        permission: 'erp:accounting.read',
      },
      {
        href: '/contabilidad/balance',
        label: 'Libros y estados',
        icon: 'accounting',
        permission: 'erp:accounting.read',
      },
      {
        href: '/contabilidad/plan',
        label: 'Plan de cuentas y reglas',
        icon: 'accounting',
        permission: 'erp:accounting.read',
      },
    ],
  },
  {
    label: 'Reportes',
    items: [
      { href: '/reportes', label: 'Ventas y margen', icon: 'reports', permission: 'erp:reports.read' },
      {
        href: '/reportes/valorizacion',
        label: 'Valorización',
        icon: 'reports',
        permission: 'erp:reports.read',
      },
      {
        href: '/reportes/sin-movimiento',
        label: 'Sin movimiento',
        icon: 'reports',
        permission: 'erp:reports.read',
      },
      { href: '/reportes/igv', label: 'IGV del periodo', icon: 'reports', permission: 'erp:reports.read' },
      { href: '/reportes/mermas', label: 'Mermas', icon: 'reports', permission: 'erp:reports.read' },
    ],
  },
  {
    label: 'Ventas',
    items: [
      {
        href: '/tienda/pedidos',
        label: 'Pedidos de la tienda',
        icon: 'orders',
        permission: ['ecommerce:orders.read', 'ecommerce:orders.manage'],
      },
      { href: '/ventas', label: 'Pedidos de venta', icon: 'orders', permission: 'erp:sales.read' },
      {
        href: '/marketplaces',
        label: 'Marketplaces',
        icon: 'marketplaces',
        permission: 'erp:marketplaces.read',
      },
      {
        href: '/pos',
        label: 'Punto de venta',
        icon: 'pos',
        permission: 'erp:pos.read',
      },
      { href: '/despachos', label: 'Despachos', icon: 'shipping', permission: 'erp:shipping.write' },
      { href: '/facturacion', label: 'Comprobantes', icon: 'billing', permission: 'erp:billing.read' },
      {
        href: '/tienda/devoluciones',
        label: 'Devoluciones de la tienda',
        icon: 'returns',
        permission: 'ecommerce:orders.read',
      },
      {
        href: '/devoluciones',
        label: 'Recepción de devoluciones',
        icon: 'returns',
        permission: 'erp:sales.read',
      },
      {
        href: '/tienda/contracargos',
        label: 'Contracargos',
        icon: 'payments',
        permission: 'ecommerce:orders.read',
      },
      {
        href: '/tienda/conciliaciones',
        label: 'Conciliación con Culqi',
        icon: 'payments',
        permission: 'ecommerce:payments.refund',
      },
      {
        href: '/ventas/clientes',
        label: 'Clientes de venta directa',
        icon: 'b2b',
        permission: 'erp:sales.read',
      },
      { href: '/ventas/cotizaciones', label: 'Cotizaciones', icon: 'b2b', permission: 'erp:sales.read' },
    ],
  },
  {
    label: 'Tienda',
    items: [
      {
        href: '/tienda/envios',
        label: 'Envíos',
        icon: 'shipping',
        permission: 'ecommerce:shipping_rates.write',
      },
      {
        href: '/tienda/promociones',
        label: 'Promociones',
        icon: 'promotions',
        permission: 'ecommerce:promotions.write',
      },
      {
        href: '/tienda/contenido',
        label: 'Contenido',
        icon: 'content',
        permission: 'ecommerce:content.write',
      },
      {
        href: '/tienda/resenas',
        label: 'Reseñas y preguntas',
        icon: 'reviews',
        permission: 'ecommerce:reviews.moderate',
      },
      {
        href: '/tienda/encuestas',
        label: 'Encuestas',
        icon: 'surveys',
        permission: 'ecommerce:feedback.manage',
      },
      {
        href: '/tienda/clientes',
        label: 'Clientes',
        icon: 'customers',
        permission: [
          'ecommerce:customers.data_requests',
          'ecommerce:customers.read',
          'ecommerce:loyalty.manage',
        ],
      },
      {
        href: '/tienda/marketing',
        label: 'Marketing y correos',
        icon: 'marketing',
        permission: ['ecommerce:marketing.write', 'ecommerce:notifications.manage'],
      },
    ],
  },
  {
    label: 'Atención',
    items: [
      {
        href: '/reclamos',
        label: 'Libro de Reclamaciones',
        icon: 'complaints',
        permission: 'ecommerce:complaints.manage',
      },
      {
        href: '/reclamos/gestion',
        label: 'Gestión de reclamos',
        icon: 'complaints',
        permission: 'erp:complaints.manage',
      },
      {
        href: '/tienda/atencion',
        label: 'Atención al cliente',
        icon: 'support',
        permission: 'ecommerce:support.manage',
      },
    ],
  },
  {
    label: 'Configuración',
    items: [
      {
        href: '/configuracion',
        label: 'Empresa y parámetros',
        icon: 'settings',
        permission: 'erp:settings.manage',
      },
      {
        href: '/configuracion/aprobaciones',
        label: 'Políticas de aprobación',
        icon: 'approvals',
        permission: 'erp:settings.manage',
      },
      {
        href: '/configuracion/usuarios',
        label: 'Usuarios y roles',
        icon: 'users',
        permission: 'erp:users.manage',
      },
    ],
  },
];

export function navigationFor(permissions: readonly string[]): NavGroup[] {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items.filter((item) => hasPermission(permissions, item.permission)),
  })).filter((group) => group.items.length > 0);
}

/** La sección activa: la ruta exacta para Inicio, el prefijo para las demás. */
export function isActive(href: string, pathname: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

/** Entre las secciones que calzan con la ruta, la más específica (`/reclamos/gestion` antes que `/reclamos`). */
export function activeHref(groups: readonly NavGroup[], pathname: string): string | null {
  let best: string | null = null;
  for (const item of groups.flatMap((group) => group.items)) {
    if (isActive(item.href, pathname) && (best === null || item.href.length > best.length)) best = item.href;
  }
  return best;
}
