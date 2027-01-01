/**
 * Backend falso de la tienda para el e2e y para revisar las pantallas sin base de datos: imita las
 * rutas de `back-ecommerce` (`/api/v1/...`) que usa el BFF, con los mismos cuerpos, cookies y
 * Problem Details, y sirve un Culqi Checkout y un Culqi 3DS falsos. Sin dependencias:
 *
 *   node e2e/fake-backend.ts            (puerto 4020, o FAKE_BACKEND_PORT)
 *
 * y la tienda con `API_URL=http://localhost:4020/api/v1`,
 * `CULQI_SCRIPT_URL=http://localhost:4020/culqi/checkout.js` y
 * `CULQI_3DS_SCRIPT_URL=http://localhost:4020/culqi/3ds.js`.
 *
 * Cuenta de prueba (contraseña `clave-de-prueba-1`): `rosa@cliente.pe`. El pago con Culqi falso
 * se aprueba al instante; si el correo del pedido contiene `3ds`, el banco pide autenticación 3DS
 * primero. El estado vive en memoria: reiniciar el proceso lo borra.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';

const PORT = Number(process.env.FAKE_BACKEND_PORT ?? 4020);
const PASSWORD = 'clave-de-prueba-1';
const ACCESS_TTL_MS = 15 * 60_000;
const IGV_BASIS_POINTS = 1800;

// --- Utilidades ------------------------------------------------------------------------------

function json(
  response: ServerResponse,
  status: number,
  body?: unknown,
  headers: Record<string, string | string[]> = {},
): void {
  if (body === undefined) {
    response.writeHead(status, headers).end();
    return;
  }
  response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
}

function problem(
  response: ServerResponse,
  status: number,
  code: string,
  detail: string,
  extra: Record<string, unknown> = {},
): void {
  response
    .writeHead(status, { 'content-type': 'application/problem+json' })
    .end(JSON.stringify({ type: `urn:problem:${code}`, title: detail, status, code, detail, ...extra }));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
}

function cookiesOf(request: IncomingMessage): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name) cookies.set(name, decodeURIComponent(value.join('=')));
  }
  return cookies;
}

function page<T>(items: T[], url: URL, defaultSize = 20) {
  const pageNumber = Math.max(1, Number(url.searchParams.get('page') ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? defaultSize)));
  return {
    page: pageNumber,
    pageSize,
    total: items.length,
    items: items.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
  };
}

const now = () => new Date().toISOString();
const isoDate = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** Base imponible e IGV de un precio con IGV incluido. */
const igvOf = (cents: number) => cents - Math.round((cents * 10_000) / (10_000 + IGV_BASIS_POINTS));

// --- Contenido y catálogo --------------------------------------------------------------------

const settings = {
  legal_identity: {
    ruc: '20100070970',
    legalName: 'Comercio de Prueba SAC',
    fiscalAddress: 'Av. Prueba 100, Lima',
  },
  contact: { email: 'ventas@tienda.test', hours: 'Lun a vie de 9:00 a 18:00', phone: null, whatsapp: null },
  store_profile: { name: 'Tienda de Prueba', tagline: null },
};

const menus: Record<string, unknown[]> = {
  header: [
    { label: 'Polos', target: { type: 'category', slug: 'polos' }, children: [] },
    {
      label: 'Ayuda',
      target: null,
      children: [
        {
          label: 'Preguntas frecuentes',
          target: { type: 'page', slug: 'preguntas-frecuentes' },
          children: [],
        },
      ],
    },
  ],
  footer: [],
};

const pages: Record<string, unknown> = {
  'preguntas-frecuentes': {
    slug: 'preguntas-frecuentes',
    title: 'Preguntas frecuentes',
    blocks: [
      { type: 'text', markdown: '## Ayuda\n\nRespondemos en 24 horas.' },
      {
        type: 'faq',
        items: [{ question: '¿Cuánto demora el envío?', answer: 'De 1 a 3 días hábiles en Lima.' }],
      },
    ],
    seo: { title: 'Preguntas frecuentes', description: null },
    updatedAt: '2026-12-20T15:00:00.000Z',
  },
};

const legal: Record<string, { title: string; versions: string[] }> = {
  terms: {
    title: 'Términos y condiciones',
    versions: ['## Términos\n\nVersión anterior.', '## Términos\n\nCompras en la Tienda de Prueba.'],
  },
  privacy: {
    title: 'Política de privacidad',
    versions: ['## Privacidad\n\nTratamos tus datos según la Ley 29733.'],
  },
  returns_policy: { title: 'Cambios y devoluciones', versions: ['## Devoluciones\n\nTienes 30 días.'] },
  shipping_policy: { title: 'Envíos', versions: ['## Envíos\n\nA todo el Perú.'] },
  cookies: { title: 'Cookies', versions: ['## Cookies\n\nSolo las necesarias.'] },
  promo_polos: {
    title: 'Términos del 3x2 en polos',
    versions: ['## 3x2 en polos\n\nVálido en polos de la categoría Polos, hasta agotar 120 unidades.'],
  },
};

/** Promociones de `/store/promotions` (la de cupón solo tiene ficha, no se anuncia). */
const PROMOTION_DEFAULTS = {
  description: null,
  status: 'active',
  startsAt: '2026-12-01T05:00:00.000Z',
  endsAt: '2027-12-31T05:00:00.000Z',
  minimumUnitsAvailable: null,
  conditionLogic: 'all',
  minimumSubtotalCents: null,
  minimumQuantity: null,
  tiers: [],
  requiresAccount: false,
  firstOrderOnly: false,
  restrictedAudience: false,
  restrictedDestinations: false,
  shippingMethodCodes: [],
  usageLimitPerCustomer: null,
  maxApplicationsPerOrder: null,
  maxDiscountCents: null,
  excludeDiscountedItems: true,
  appliesToSelectedProducts: false,
  exclusive: false,
  combinesWithProduct: false,
  combinesWithOrder: true,
  terms: null,
};
const promotions = [
  {
    ...PROMOTION_DEFAULTS,
    id: '01a2bf72-0000-7000-8000-00000000c001',
    name: '3x2 en polos',
    description: 'Lleva 3 polos y paga 2.',
    promotionClass: 'product',
    trigger: 'automatic',
    benefit: '3x2',
    minimumUnitsAvailable: 120,
    appliesToSelectedProducts: true,
    terms: { documentCode: 'promo_polos', title: 'Términos del 3x2 en polos', versionNumber: 1 },
  },
  {
    ...PROMOTION_DEFAULTS,
    id: '01a2bf72-0000-7000-8000-00000000c002',
    name: 'Envío gratis desde S/ 199',
    promotionClass: 'shipping',
    trigger: 'automatic',
    benefit: 'Envío gratis',
    minimumSubtotalCents: 19_900,
    excludeDiscountedItems: false,
    restrictedDestinations: true,
  },
  {
    ...PROMOTION_DEFAULTS,
    id: '01a2bf72-0000-7000-8000-00000000c003',
    name: '10 % con tu cupón',
    promotionClass: 'order',
    trigger: 'coupon',
    benefit: '10 % de descuento en tu pedido',
  },
];

function legalVersion(code: string, index: number) {
  const document = legal[code];
  const body = document?.versions[index];
  if (document === undefined || body === undefined) return null;
  return {
    code,
    type: code,
    title: document.title,
    versionId: `01a2bf72-0000-7000-8000-0000000000${String(index).padStart(2, '0')}`,
    versionNumber: index + 1,
    effectiveFrom: `2026-${String(10 + index).padStart(2, '0')}-01T05:00:00.000Z`,
    body,
    upcoming: null,
  };
}

const categories = [
  {
    id: '01a2b5af-3c61-7277-aa15-ee08ddf97341',
    parentId: null,
    name: 'Polos',
    slug: 'polos',
    path: 'polos',
    depth: 0,
    sortOrder: 0,
    description: 'Polos de algodón peruano.',
    seoTitle: null,
    seoDescription: null,
    status: 'published',
  },
];

interface Variant {
  id: string;
  sku: string;
  size: string;
  priceCents: number;
}

interface Product {
  id: string;
  title: string;
  slug: string;
  description: string;
  variants: Variant[];
}

const products: Product[] = [
  {
    id: '01a2b5ae-5c61-76af-bcb7-fadb0a8e782c',
    title: 'Polo básico de algodón',
    slug: 'polo-basico-de-algodon',
    description: 'Polo de algodón peruano, suave y fresco.',
    variants: [
      { id: '01a2b5ae-5c61-76b0-9f23-21d0a9d0dbda', sku: 'POLO-ALG-M', size: 'M', priceCents: 4990 },
      { id: '01a2b5ae-5c61-76b1-b698-9709a407e6be', sku: 'POLO-ALG-L', size: 'L', priceCents: 4990 },
    ],
  },
  {
    id: '01a2b5ae-5c61-76af-bcb7-fadb0a8e7900',
    title: 'Polo pima manga larga',
    slug: 'polo-pima-manga-larga',
    description: 'Polo de algodón pima, manga larga.',
    variants: [
      { id: '01a2b5ae-5c61-76b2-8000-00000000e001', sku: 'POLO-PIMA-ML-M', size: 'M', priceCents: 7990 },
    ],
  },
];

const priceRange = (product: Product) => {
  const prices = product.variants.map((variant) => variant.priceCents);
  return {
    minCents: Math.min(...prices),
    maxCents: Math.max(...prices),
    compareAtPriceCents: null,
    currency: 'PEN',
  };
};

function productSummary(product: Product) {
  return {
    id: product.id,
    title: product.title,
    slug: product.slug,
    subtitle: null,
    brand: null,
    image: null,
    price: priceRange(product),
    availability: 'in_stock',
    rating: { count: 0, average: null },
  };
}

function productDetail(product: Product) {
  return {
    id: product.id,
    title: product.title,
    slug: product.slug,
    subtitle: null,
    description: product.description,
    brand: null,
    breadcrumb: [{ name: 'Polos', slug: 'polos' }],
    tags: [],
    seo: { title: product.title, description: product.description },
    warranty: { months: 3, terms: null },
    options: [{ name: 'Talla', values: product.variants.map((variant) => variant.size) }],
    variants: product.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      title: `${product.title} - ${variant.size}`,
      optionValues: { Talla: variant.size },
      price: { priceCents: variant.priceCents, compareAtPriceCents: null, currency: 'PEN' },
      availability: { status: 'in_stock', remaining: null },
      purchasable: true,
    })),
    media: [],
    price: priceRange(product),
    availability: 'in_stock',
    rating: { count: 0, average: null, histogram: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, fit: null },
  };
}

function search(url: URL) {
  const q = (url.searchParams.get('q') ?? '').toLowerCase();
  const found = products.filter((product) => q === '' || product.title.toLowerCase().includes(q));
  const prices = found.flatMap((product) => product.variants.map((variant) => variant.priceCents));
  return {
    ...page(found.map(productSummary), url, 24),
    sort: url.searchParams.get('sort') ?? 'relevance',
    facets: {
      brands: [],
      price: {
        minCents: prices.length ? Math.min(...prices) : 0,
        maxCents: prices.length ? Math.max(...prices) : 0,
      },
      inStockCount: found.length,
      onSaleCount: 0,
    },
  };
}

function variantById(variantId: string): { product: Product; variant: Variant } | null {
  for (const product of products) {
    const variant = product.variants.find((candidate) => candidate.id === variantId);
    if (variant !== undefined) return { product, variant };
  }
  return null;
}

// Ubigeo: solo Lima → Lima → Miraflores / San Isidro, y Arequipa (sin cobertura de envío).
const ubigeos = {
  departments: [
    { code: '04', name: 'AREQUIPA' },
    { code: '15', name: 'LIMA' },
  ],
  provinces: { '04': [{ code: '0401', name: 'AREQUIPA' }], '15': [{ code: '1501', name: 'LIMA' }] } as Record<
    string,
    unknown[]
  >,
  districts: {
    '0401': [{ code: '040101', name: 'AREQUIPA' }],
    '1501': [
      { code: '150122', name: 'MIRAFLORES' },
      { code: '150131', name: 'SAN ISIDRO' },
    ],
  } as Record<string, { code: string; name: string }[]>,
};

function ubigeoOf(code: string) {
  const district = ubigeos.districts[code.slice(0, 4)]?.find((candidate) => candidate.code === code);
  if (district === undefined) return null;
  return code.startsWith('15')
    ? { code, department: 'LIMA', province: 'LIMA', district: district.name }
    : { code, department: 'AREQUIPA', province: 'AREQUIPA', district: district.name };
}

const SHIPPING_METHOD = {
  methodId: '01a2b600-0000-7000-8000-00000000a001',
  methodCode: 'standard',
  name: 'Envío a domicilio',
  kind: 'home',
  description: null,
  priceCents: 1000,
};

// --- Clientes y sesión -----------------------------------------------------------------------

interface Address {
  id: string;
  label: string | null;
  recipientName: string;
  phone: string;
  ubigeoCode: string;
  addressLine1: string;
  addressLine2: string | null;
  reference: string | null;
  isDefaultShipping: boolean;
  createdAt: string;
}

interface Customer {
  id: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  document: { type: string; number: string } | null;
  consents: Record<string, boolean>;
  addresses: Address[];
  createdAt: string;
  version: number;
}

const customers: Customer[] = [
  {
    id: '01a2b5a0-0000-7000-8000-00000000c001',
    email: 'rosa@cliente.pe',
    password: PASSWORD,
    firstName: 'Rosa',
    lastName: 'Quispe',
    phone: '+51912345678',
    document: { type: 'dni', number: '12345678' },
    consents: { terms: true, privacy: true, marketing_email: false },
    addresses: [
      {
        id: '01a2c05d-6831-72ba-8cbe-5ad12ace9c0e',
        label: 'Casa',
        recipientName: 'Rosa Quispe',
        phone: '+51912345678',
        ubigeoCode: '150122',
        addressLine1: 'Av. Larco 456',
        addressLine2: null,
        reference: null,
        isDefaultShipping: true,
        createdAt: '2026-12-01T15:00:00.000Z',
      },
    ],
    createdAt: '2026-12-01T15:00:00.000Z',
    version: 1,
  },
];

const accessTokens = new Map<string, { customerId: string; exp: number }>();
const refreshTokens = new Map<string, string>();

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function issueSession(response: ServerResponse, customer: Customer, status = 200): void {
  const exp = Date.now() + ACCESS_TTL_MS;
  // JWT sin firma válida: el BFF solo lee `exp`; aquí se verifica contra el mapa.
  const accessToken = `${base64url({ alg: 'ES256', typ: 'JWT' })}.${base64url({ sub: customer.id, exp: Math.floor(exp / 1000), jti: randomUUID() })}.firma`;
  accessTokens.set(accessToken, { customerId: customer.id, exp });
  const refresh = randomBytes(24).toString('base64url');
  refreshTokens.set(refresh, customer.id);
  const expires = new Date(Date.now() + 30 * 86_400_000).toUTCString();
  json(
    response,
    status,
    {
      accessToken,
      tokenType: 'Bearer',
      accessTokenExpiresAt: new Date(exp).toISOString(),
      customerId: customer.id,
    },
    {
      'set-cookie': [
        `shop_refresh=${refresh}; Path=/api/v1/customers/auth; Expires=${expires}; HttpOnly; SameSite=Strict`,
        `shop_csrf=${randomBytes(16).toString('hex')}; Path=/; Expires=${expires}; SameSite=Strict`,
      ],
    },
  );
}

function customerOf(request: IncomingMessage): Customer | null {
  const token = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
  const entry = accessTokens.get(token);
  if (entry === undefined || entry.exp < Date.now()) return null;
  return customers.find((customer) => customer.id === entry.customerId) ?? null;
}

const CONSENT_PURPOSES = [
  'terms',
  'privacy',
  'marketing_email',
  'marketing_whatsapp',
  'marketing_sms',
  'profiling',
  'analytics_cookies',
  'third_party_sharing',
];

function profileOf(customer: Customer) {
  return {
    id: customer.id,
    email: customer.email,
    emailVerified: true,
    firstName: customer.firstName,
    lastName: customer.lastName,
    phone: customer.phone,
    document: customer.document,
    consents: CONSENT_PURPOSES.map((purpose) => ({
      purpose,
      granted: customer.consents[purpose] ?? false,
      updatedAt: customer.consents[purpose] === undefined ? null : customer.createdAt,
    })),
    createdAt: customer.createdAt,
    version: customer.version,
  };
}

function addressOf(address: Address) {
  return {
    ...address,
    ubigeo: ubigeoOf(address.ubigeoCode),
    latitude: null,
    longitude: null,
    isDefaultBilling: false,
  };
}

// --- Carrito ---------------------------------------------------------------------------------

interface CartState {
  id: string;
  lines: { id: string; variantId: string; quantity: number; addedAt: string }[];
  saved: { id: string; variantId: string; quantity: number; addedAt: string }[];
  ubigeoCode: string | null;
}

const carts = new Map<string, CartState>();

/** Carrito del cliente (por su id) o del invitado (por `X-Cart-Token`). */
function cartKey(request: IncomingMessage): string | null {
  const customer = customerOf(request);
  if (customer !== null) return `customer:${customer.id}`;
  const token = request.headers['x-cart-token'];
  return typeof token === 'string' && token !== '' ? `guest:${token}` : null;
}

function cartLineOf(line: CartState['lines'][number]) {
  const found = variantById(line.variantId);
  const unit = found?.variant.priceCents ?? 0;
  return {
    id: line.id,
    variantId: line.variantId,
    productId: found?.product.id ?? '',
    sku: found?.variant.sku ?? '',
    title: found?.product.title ?? '',
    variantTitle: found?.variant.size ?? null,
    slug: found?.product.slug ?? '',
    imageUrl: null,
    options: [{ name: 'Talla', value: found?.variant.size ?? '' }],
    quantity: line.quantity,
    unitPriceCents: unit,
    compareAtPriceCents: null,
    lineTotalCents: unit * line.quantity,
    discountCents: 0,
    netTotalCents: unit * line.quantity,
    discounts: [],
    taxCategory: 'taxed',
    quantityRules: null,
    isGift: false,
    addedAt: line.addedAt,
    issues: [],
  };
}

function cartView(cart: CartState | undefined) {
  const lines = (cart?.lines ?? []).map(cartLineOf);
  const subtotal = lines.reduce((sum, line) => sum + line.netTotalCents, 0);
  const ubigeo = cart?.ubigeoCode ? ubigeoOf(cart.ubigeoCode) : null;
  const covered = ubigeo !== null && ubigeo.code.startsWith('15');
  const shippingCents = ubigeo === null ? null : covered ? SHIPPING_METHOD.priceCents : null;
  const total = subtotal + (shippingCents ?? 0);
  return {
    id: cart?.id ?? '00000000-0000-7000-8000-000000000000',
    currency: 'PEN',
    lines,
    savedForLater: (cart?.saved ?? []).map(cartLineOf),
    totals: {
      itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
      subtotalCents: subtotal,
      discountCents: 0,
      shippingCents,
      totalCents: total,
      taxableCents: total - igvOf(total),
      igvCents: igvOf(total),
      exoneratedCents: 0,
      unaffectedCents: 0,
    },
    promotions: [],
    coupons: [],
    promotionHints: [],
    shipping:
      ubigeo === null
        ? null
        : {
            ubigeo,
            covered,
            zoneCode: covered ? 'lima' : null,
            options: covered
              ? [
                  {
                    ...SHIPPING_METHOD,
                    discountCents: 0,
                    finalPriceCents: SHIPPING_METHOD.priceCents,
                    delivery: { from: isoDate(2), to: isoDate(5) },
                    promotionId: null,
                    couponCode: null,
                  },
                ]
              : [],
            selectedMethodId: covered ? SHIPPING_METHOD.methodId : null,
          },
    igvRateBasisPoints: IGV_BASIS_POINTS,
    checkoutReady: lines.length > 0 && covered,
  };
}

/** Carrito para modificar: lo crea si hace falta (invitado nuevo → token nuevo). */
function cartForWrite(request: IncomingMessage): { cart: CartState; newToken: string | null } {
  let key = cartKey(request);
  let newToken: string | null = null;
  if (key === null) {
    newToken = randomBytes(24).toString('base64url');
    key = `guest:${newToken}`;
  }
  let cart = carts.get(key);
  if (cart === undefined) {
    cart = { id: randomUUID(), lines: [], saved: [], ubigeoCode: null };
    carts.set(key, cart);
  }
  return { cart, newToken };
}

async function cartRoutes(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
  const method = request.method ?? 'GET';
  if (method === 'GET' && path === '/store/cart') {
    const key = cartKey(request);
    return json(response, 200, cartView(key === null ? undefined : carts.get(key)));
  }
  if (method === 'POST' && path === '/store/cart/merge') {
    const customer = customerOf(request);
    const token = request.headers['x-cart-token'];
    if (customer === null) return problem(response, 401, 'auth.unauthorized', 'Inicia sesión');
    const guest = typeof token === 'string' ? carts.get(`guest:${token}`) : undefined;
    const key = `customer:${customer.id}`;
    const own = carts.get(key) ?? { id: randomUUID(), lines: [], saved: [], ubigeoCode: null };
    for (const line of guest?.lines ?? []) {
      const existing = own.lines.find((candidate) => candidate.variantId === line.variantId);
      if (existing) existing.quantity = Math.min(99, existing.quantity + line.quantity);
      else own.lines.push({ ...line });
    }
    own.ubigeoCode ??= guest?.ubigeoCode ?? null;
    carts.set(key, own);
    if (typeof token === 'string') carts.delete(`guest:${token}`);
    return json(response, 200, { cartToken: null, cart: cartView(own) });
  }

  const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(request);
  const { cart, newToken } = cartForWrite(request);
  const done = () => json(response, 200, { cartToken: newToken, cart: cartView(cart) });

  if (method === 'POST' && path === '/store/cart/items') {
    const variantId = String(body.variantId);
    const quantity = Number(body.quantity ?? 1);
    if (variantById(variantId) === null)
      return problem(response, 404, 'cart.variant_not_found', 'Ese producto ya no está a la venta');
    const existing = cart.lines.find((line) => line.variantId === variantId);
    if (existing) existing.quantity = Math.min(99, existing.quantity + quantity);
    else cart.lines.push({ id: randomUUID(), variantId, quantity, addedAt: now() });
    return done();
  }
  const line = /^\/store\/cart\/lines\/([^/]+)(\/save-for-later|\/move-to-cart)?$/.exec(path);
  if (line !== null) {
    const [, lineId, action] = line;
    const index = cart.lines.findIndex((candidate) => candidate.id === lineId);
    const savedIndex = cart.saved.findIndex((candidate) => candidate.id === lineId);
    if (action === '/move-to-cart' && savedIndex >= 0) {
      cart.lines.push(...cart.saved.splice(savedIndex, 1));
      return done();
    }
    if (index < 0)
      return problem(response, 404, 'cart.line_not_found', 'Ese producto ya no está en tu carrito');
    if (action === '/save-for-later') cart.saved.push(...cart.lines.splice(index, 1));
    else if (method === 'DELETE' || Number(body.quantity) === 0) cart.lines.splice(index, 1);
    else if (cart.lines[index]) cart.lines[index].quantity = Number(body.quantity);
    return done();
  }
  if (path === '/store/cart/shipping') {
    if (method === 'DELETE') {
      cart.ubigeoCode = null;
      return done();
    }
    const code = String(body.ubigeoCode);
    if (ubigeoOf(code) === null)
      return problem(response, 422, 'shipping.ubigeo_not_found', 'No encontramos ese distrito');
    cart.ubigeoCode = code;
    return done();
  }
  if (path.startsWith('/store/cart/coupons')) {
    return problem(response, 422, 'promotions.coupon_not_found', 'El cupón no existe o ya no está vigente');
  }
  return missing(response, method, path);
}

// --- Pedidos y pagos -------------------------------------------------------------------------

interface Order {
  view: Record<string, unknown> & {
    id: string;
    number: number;
    status: string;
    email: string;
    totals: { totalCents: number; [key: string]: number };
  };
  customerId: string | null;
  cartToken: string | null;
}

const orders: Order[] = [];
let nextOrderNumber = 10_001;

/** Enlace firmado del pedido (en el backend real, un HMAC; aquí basta un hash de 40 hex). */
const orderLink = (orderId: string) => createHash('sha1').update(`fake-order-link:${orderId}`).digest('hex');

function orderOwnedBy(order: Order, request: IncomingMessage): boolean {
  const link = request.headers['x-order-token'];
  if (order.customerId === null && typeof link === 'string' && link === orderLink(order.view.id)) return true;
  const customer = customerOf(request);
  if (customer !== null) return order.customerId === customer.id;
  return order.cartToken !== null && order.cartToken === request.headers['x-cart-token'];
}

/** Un despacho en camino para los pedidos pagados (así se ve el seguimiento). */
function shipmentsOf(order: Order): unknown[] {
  if (order.view.status !== 'confirmed') return [];
  return [
    {
      id: `ship-${order.view.number}`,
      number: `DES-${order.view.number}`,
      status: 'dispatched',
      carrier: { code: 'olva', name: 'Olva Courier' },
      trackingNumber: `OLV${order.view.number}`,
      trackingUrl: 'https://tracking.example.com/olva',
      dispatchedAt: now(),
      deliveredAt: null,
      receivedBy: null,
      estimatedFrom: null,
      estimatedTo: null,
      items: [],
    },
  ];
}

async function checkout(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJson(request);
  const customer = customerOf(request);
  const token = request.headers['x-cart-token'];
  const key = cartKey(request);
  const cart = key === null ? undefined : carts.get(key);
  const view = cartView(cart);
  if (cart === undefined || view.lines.length === 0)
    return problem(response, 422, 'checkout.cart_empty', 'Tu carrito está vacío');
  if (!view.checkoutReady)
    return problem(response, 422, 'checkout.shipping_required', 'Elige el distrito de entrega');
  if (body.acceptTerms !== true)
    return problem(response, 422, 'checkout.terms_required', 'Acepta los términos y condiciones');
  if (body.expectedTotalCents !== view.totals.totalCents) {
    return problem(response, 409, 'checkout.total_changed', 'El total de tu pedido cambió', {
      details: { expectedTotalCents: body.expectedTotalCents, totalCents: view.totals.totalCents },
    });
  }
  const contact = (body.contact ?? {}) as Record<string, string>;
  const savedAddress = customer?.addresses.find((address) => address.id === body.shippingAddressId);
  const newAddress = body.shippingAddress as Record<string, string> | undefined;
  const ubigeo = ubigeoOf(savedAddress?.ubigeoCode ?? newAddress?.ubigeoCode ?? '');
  if (ubigeo === null)
    return problem(response, 422, 'checkout.address_required', 'Falta la dirección de entrega');
  const name = customer ? `${customer.firstName} ${customer.lastName}` : (contact.name ?? '');
  const placedAt = now();
  const order: Order = {
    customerId: customer?.id ?? null,
    cartToken: customer ? null : typeof token === 'string' ? token : null,
    view: {
      id: randomUUID(),
      number: nextOrderNumber++,
      status: 'pending_payment',
      paymentStatus: 'pending',
      fulfillmentStatus: 'unfulfilled',
      currency: 'PEN',
      email: customer?.email ?? contact.email ?? '',
      phone: contact.phone ?? customer?.phone ?? null,
      customerName: name,
      lines: view.lines.map((line) => ({
        id: randomUUID(),
        variantId: line.variantId,
        sku: line.sku,
        productTitle: line.title,
        variantTitle: line.variantTitle,
        options: line.options,
        imageUrl: null,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        lineSubtotalCents: line.lineTotalCents,
        discountCents: 0,
        totalCents: line.netTotalCents,
        taxCategory: 'taxed',
        taxCents: igvOf(line.netTotalCents),
        isGift: false,
        discounts: [],
      })),
      shippingAddress: {
        recipientName: savedAddress?.recipientName ?? newAddress?.recipientName ?? name,
        phone: savedAddress?.phone ?? newAddress?.phone ?? '',
        ubigeoCode: ubigeo.code,
        department: ubigeo.department,
        province: ubigeo.province,
        district: ubigeo.district,
        addressLine1: savedAddress?.addressLine1 ?? newAddress?.addressLine1 ?? '',
        addressLine2: savedAddress?.addressLine2 ?? newAddress?.addressLine2 ?? null,
        reference: savedAddress?.reference ?? newAddress?.reference ?? null,
      },
      invoice: { fiscalAddress: null, ...(body.invoice as Record<string, unknown>) },
      shipping: {
        methodCode: 'standard',
        methodName: SHIPPING_METHOD.name,
        priceCents: 1000,
        discountCents: 0,
        finalPriceCents: 1000,
        estimatedFrom: isoDate(2),
        estimatedTo: isoDate(5),
      },
      totals: {
        itemsSubtotalCents: view.totals.subtotalCents,
        itemsDiscountCents: 0,
        orderDiscountCents: 0,
        shippingCents: 1000,
        shippingDiscountCents: 0,
        taxCents: view.totals.igvCents,
        totalCents: view.totals.totalCents,
      },
      promotions: [],
      customerNote: (body.customerNote as string | undefined) ?? null,
      placedAt,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      paidAt: null,
      cancelledAt: null,
      completedAt: null,
      cancelReason: null,
      timeline: [{ type: 'status_changed', toStatus: 'pending_payment', note: null, occurredAt: placedAt }],
      version: 1,
    },
  };
  orders.push(order);
  if (key !== null) carts.delete(key);
  return json(response, 201, order.view);
}

async function pay(request: IncomingMessage, response: ServerResponse, order: Order): Promise<void> {
  const body = await readJson(request);
  if (order.view.status !== 'pending_payment')
    return problem(response, 409, 'payments.order_not_payable', 'Este pedido ya no se puede pagar');
  if (!/^(tkn|ype)_/.test(String(body.sourceId)))
    return problem(response, 422, 'payments.invalid_source', 'El token de pago no es válido');
  const payment = {
    id: randomUUID(),
    status: 'pending',
    method: 'card',
    amountCents: order.view.totals.totalCents,
    refundedCents: 0,
    cardBrand: 'Visa',
    cardLast4: '1111',
    installments: null,
    paidAt: null as string | null,
  };
  if (order.view.email.includes('3ds') && body.authentication3DS === undefined) {
    return json(response, 200, {
      status: 'requires_authentication',
      userMessage: null,
      payment,
      order: order.view,
    });
  }
  const paidAt = now();
  Object.assign(order.view, {
    status: 'confirmed',
    paymentStatus: 'paid',
    paidAt,
    version: (order.view.version as number) + 1,
    timeline: [
      ...(order.view.timeline as unknown[]),
      { type: 'status_changed', toStatus: 'confirmed', note: null, occurredAt: paidAt },
    ],
  });
  return json(response, 200, {
    status: 'succeeded',
    userMessage: null,
    payment: { ...payment, status: 'paid', paidAt },
    order: order.view,
  });
}

async function orderRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  url: URL,
): Promise<void> {
  const method = request.method ?? 'GET';
  if (method === 'POST' && path === '/store/checkout') return checkout(request, response);
  if (method === 'GET' && path === '/store/orders') {
    const customer = customerOf(request);
    if (customer === null) return problem(response, 401, 'auth.unauthorized', 'Inicia sesión');
    const mine = orders.filter((order) => order.customerId === customer.id).reverse();
    return json(
      response,
      200,
      page(
        mine.map(({ view }) => ({
          id: view.id,
          number: view.number,
          status: view.status,
          paymentStatus: view.paymentStatus,
          fulfillmentStatus: view.fulfillmentStatus,
          email: view.email,
          customerName: view.customerName,
          itemCount: (view.lines as { quantity: number }[]).reduce((sum, line) => sum + line.quantity, 0),
          totalCents: view.totals.totalCents,
          placedAt: view.placedAt,
        })),
        url,
        10,
      ),
    );
  }
  if (method === 'POST' && path === '/store/orders/lookup') {
    const body = await readJson(request);
    const number = Number(String(body.number ?? '').replace(/\D/g, ''));
    const email = String(body.email ?? '')
      .trim()
      .toLowerCase();
    const found = orders.find(
      (candidate) => candidate.view.number === number && candidate.view.email === email,
    );
    if (found === undefined)
      return problem(
        response,
        404,
        'orders.lookup_not_found',
        'No encontramos un pedido con ese número y correo',
      );
    if (found.customerId !== null)
      return problem(
        response,
        409,
        'orders.lookup_account_order',
        'Este pedido está en tu cuenta: inicia sesión con ese correo para verlo',
      );
    return json(response, 200, { orderId: found.view.id, accessToken: orderLink(found.view.id) });
  }
  const match = /^\/store\/orders\/([^/]+)(\/.*)?$/.exec(path);
  const order = orders.find((candidate) => candidate.view.id === match?.[1]);
  if (match === null || order === undefined || !orderOwnedBy(order, request))
    return problem(response, 404, 'orders.not_found', 'No encontramos ese pedido');
  const rest = match[2] ?? '';
  if (method === 'GET' && rest === '') return json(response, 200, order.view);
  if (method === 'GET' && rest === '/shipments') return json(response, 200, shipmentsOf(order));
  if (method === 'GET' && ['/documents', '/returns'].includes(rest)) return json(response, 200, []);
  if (method === 'GET' && rest === '/returns/options') {
    return json(response, 200, {
      orderId: order.view.id,
      orderNumber: order.view.number,
      windowDays: 30,
      lines: [],
      reasons: [],
    });
  }
  if (method === 'POST' && rest === '/payments') return pay(request, response, order);
  if (method === 'POST' && rest === '/cancel') {
    if (order.view.status !== 'pending_payment')
      return problem(response, 409, 'orders.not_cancellable', 'Este pedido ya no se puede cancelar');
    const body = await readJson(request);
    Object.assign(order.view, {
      status: 'cancelled',
      cancelledAt: now(),
      cancelReason: (body.reason as string | undefined) ?? 'Cancelado por el cliente',
    });
    return json(response, 200, order.view);
  }
  return missing(response, method, path);
}

// --- Libro de Reclamaciones y atención al cliente --------------------------------------------

const complaints: { code: string; email: string; kind: string; filedAt: string; dueOn: string }[] = [];

interface Ticket {
  id: string;
  code: string;
  token: string;
  customerId: string | null;
  subject: string;
  category: string;
  status: string;
  orderNumber: number | null;
  createdAt: string;
  updatedAt: string;
  messages: { id: string; fromStore: boolean; authorName: string; body: string; createdAt: string }[];
}

const tickets: Ticket[] = [];

function ticketView(ticket: Ticket) {
  const { token: _token, customerId: _customer, updatedAt: _updated, ...view } = ticket;
  return view;
}

async function supportRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  url: URL,
): Promise<void> {
  const method = request.method ?? 'GET';
  const customer = customerOf(request);
  if (method === 'POST' && path === '/store/support/tickets') {
    const body = await readJson(request);
    const name = customer ? `${customer.firstName} ${customer.lastName}` : String(body.name ?? '');
    if (!customer && (name === '' || typeof body.email !== 'string'))
      return problem(response, 422, 'support.contact_required', 'Escribe tu nombre y tu correo');
    const order = orders.find((candidate) => candidate.view.id === body.orderId);
    const createdAt = now();
    const id = randomUUID();
    const ticket: Ticket = {
      id,
      code: `TCK-${String(tickets.length + 1).padStart(6, '0')}`,
      token: `${tickets.length + 1}.${createHash('md5').update(id).digest('hex')}`,
      customerId: customer?.id ?? null,
      subject: String(body.subject),
      category: String(body.category),
      status: 'open',
      orderNumber: order?.view.number ?? null,
      createdAt,
      updatedAt: createdAt,
      messages: [
        { id: randomUUID(), fromStore: false, authorName: name, body: String(body.body), createdAt },
      ],
    };
    tickets.push(ticket);
    return json(response, 201, {
      id: ticket.id,
      code: ticket.code,
      accessToken: customer ? null : ticket.token,
    });
  }
  const guest = /^\/store\/support\/tickets\/access\/([^/]+)(\/messages)?$/.exec(path);
  const own = /^\/customers\/me\/support\/tickets(?:\/([^/]+))?(\/messages)?$/.exec(path);
  if (own !== null && customer === null) return problem(response, 401, 'auth.unauthorized', 'Inicia sesión');
  if (own !== null && own[1] === undefined) {
    const mine = tickets.filter((ticket) => ticket.customerId === customer?.id).reverse();
    return json(
      response,
      200,
      page(
        mine.map(({ id, code, subject, category, status, orderNumber, createdAt, updatedAt }) => ({
          id,
          code,
          subject,
          category,
          status,
          orderNumber,
          createdAt,
          updatedAt,
        })),
        url,
      ),
    );
  }
  const ticket =
    guest !== null
      ? tickets.find((candidate) => candidate.token === guest[1])
      : tickets.find((candidate) => candidate.id === own?.[1] && candidate.customerId === customer?.id);
  if (ticket === undefined)
    return problem(response, 404, 'support.ticket_not_found', 'No encontramos esa consulta');
  if (method === 'GET') return json(response, 200, ticketView(ticket));
  const body = await readJson(request);
  const author = ticket.messages[0]?.authorName ?? 'Cliente';
  ticket.messages.push({
    id: randomUUID(),
    fromStore: false,
    authorName: author,
    body: String(body.body),
    createdAt: now(),
  });
  ticket.status = 'open';
  ticket.updatedAt = now();
  return json(response, 204);
}

// --- Rutas -----------------------------------------------------------------------------------

/** Ruta sin respuesta falsa: 404 y una línea en la consola para saber qué falta. */
// ─── Listas de deseos ─────────────────────────────────────────────────────────

interface FakeWishlist {
  id: string;
  name: string;
  isDefault: boolean;
  shareToken: string | null;
  createdAt: string;
  updatedAt: string;
  items: { variantId: string; priceAtAddCents: number; addedAt: string }[];
}

const wishlists = new Map<string, FakeWishlist[]>();

function wishlistItemOf(item: FakeWishlist['items'][number]) {
  const found = variantById(item.variantId)!;
  return {
    variantId: item.variantId,
    addedAt: item.addedAt,
    priceAtAddCents: item.priceAtAddCents,
    priceDropCents:
      found.variant.priceCents < item.priceAtAddCents
        ? item.priceAtAddCents - found.variant.priceCents
        : null,
    product: {
      productId: found.product.id,
      slug: found.product.slug,
      published: true,
      productTitle: found.product.title,
      variantTitle: null,
      options: [{ name: 'Talla', value: found.variant.size }],
      imageUrl: null,
      imageAlt: null,
      priceCents: found.variant.priceCents,
      compareAtPriceCents: null,
      availability: { status: 'in_stock', remaining: null },
      purchasable: true,
    },
  };
}

function wishlistSummaryOf(list: FakeWishlist) {
  const { items, ...rest } = list;
  return { ...rest, itemCount: items.length, previewImageUrls: [] };
}

const wishlistChange = (wishlistId: string, extra: { added?: boolean; shareToken?: string } = {}) => ({
  wishlistId,
  added: extra.added ?? null,
  shareToken: extra.shareToken ?? null,
});

async function wishlistRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  url: URL,
  customerId: string,
): Promise<void> {
  const method = request.method ?? 'GET';
  const lists = wishlists.get(customerId) ?? [];
  wishlists.set(customerId, lists);
  const notFound = () => problem(response, 404, 'wishlists.not_found', 'La lista no existe');
  const create = (name: string): FakeWishlist => {
    const list: FakeWishlist = {
      id: randomUUID(),
      name,
      isDefault: lists.length === 0,
      shareToken: null,
      createdAt: now(),
      updatedAt: now(),
      items: [],
    };
    lists.push(list);
    return list;
  };

  if (path === '/customers/me/wishlists' && method === 'GET')
    return json(response, 200, lists.map(wishlistSummaryOf));
  if (path === '/customers/me/wishlists' && method === 'POST') {
    const name = String((await readJson(request)).name ?? '').trim();
    if (lists.some((list) => list.name.toLowerCase() === name.toLowerCase()))
      return problem(response, 409, 'wishlists.name_taken', 'Ya tienes una lista con ese nombre');
    return json(response, 201, wishlistChange(create(name).id));
  }
  if (path === '/customers/me/wishlists/saved') {
    const ids = (url.searchParams.get('variantIds') ?? '').split(',');
    return json(response, 200, {
      lists: lists.map(({ id, name, isDefault }) => ({ id, name, isDefault })),
      saved: lists.flatMap((list) =>
        list.items
          .filter((item) => ids.includes(item.variantId))
          .map((item) => ({ wishlistId: list.id, variantId: item.variantId })),
      ),
    });
  }
  if (path === '/customers/me/wishlists/items' && method === 'POST') {
    const body = await readJson(request);
    const found = variantById(String(body.variantId));
    if (found === null)
      return problem(response, 404, 'wishlists.variant_not_found', 'El producto no está disponible');
    const list =
      typeof body.wishlistId === 'string'
        ? lists.find((candidate) => candidate.id === body.wishlistId)
        : (lists.find((candidate) => candidate.isDefault) ?? create('Mi lista'));
    if (list === undefined) return notFound();
    const exists = list.items.some((item) => item.variantId === found.variant.id);
    if (!exists)
      list.items.unshift({
        variantId: found.variant.id,
        priceAtAddCents: found.variant.priceCents,
        addedAt: now(),
      });
    return json(response, 200, wishlistChange(list.id, { added: !exists }));
  }
  const match = /^\/customers\/me\/wishlists\/([^/]+)(\/share|\/items\/([^/]+)(\/move)?)?$/.exec(path);
  const list = lists.find((candidate) => candidate.id === match?.[1]);
  if (match === null || list === undefined) return notFound();
  const [, , suffix, variantId, move] = match;
  if (suffix === undefined) {
    if (method === 'GET')
      return json(response, 200, { ...wishlistSummaryOf(list), items: list.items.map(wishlistItemOf) });
    if (method === 'PATCH') {
      list.name = String((await readJson(request)).name ?? list.name).trim();
      return json(response, 200, wishlistChange(list.id));
    }
    if (method === 'DELETE') {
      if (list.isDefault)
        return problem(
          response,
          409,
          'wishlists.default_not_removable',
          'Tu lista principal no se puede borrar; puedes quitarle los productos',
        );
      lists.splice(lists.indexOf(list), 1);
      return json(response, 204);
    }
  }
  if (suffix === '/share') {
    if (method === 'POST') {
      list.shareToken ??= randomUUID().replaceAll('-', '').padEnd(32, 'x');
      return json(response, 200, wishlistChange(list.id, { shareToken: list.shareToken }));
    }
    list.shareToken = null;
    return json(response, 204);
  }
  const item = list.items.find((candidate) => candidate.variantId === variantId);
  if (item === undefined)
    return problem(response, 404, 'wishlists.item_not_found', 'El producto no está en la lista');
  list.items.splice(list.items.indexOf(item), 1);
  if (move !== undefined) {
    const targetId = String((await readJson(request)).targetWishlistId);
    const target = lists.find((candidate) => candidate.id === targetId);
    if (target === undefined) return notFound();
    if (!target.items.some((candidate) => candidate.variantId === item.variantId)) target.items.unshift(item);
    return json(response, 200, wishlistChange(target.id));
  }
  return json(response, 204);
}

function sharedWishlistOf(token: string) {
  for (const lists of wishlists.values()) {
    const list = lists.find((candidate) => candidate.shareToken === token);
    if (list !== undefined) return { name: list.name, items: list.items.map(wishlistItemOf) };
  }
  return null;
}

function missing(response: ServerResponse, method: string, path: string): void {
  console.error(`[fake] sin ruta: ${method} ${path}`);
  problem(response, 404, 'not_found', `Sin ruta falsa para ${method} ${path}`);
}

async function customerRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  url: URL,
): Promise<void> {
  const method = request.method ?? 'GET';
  if (method === 'POST' && path === '/customers/auth/login') {
    const body = await readJson(request);
    const customer = customers.find(
      (candidate) => candidate.email === body.email && candidate.password === body.password,
    );
    if (customer === undefined)
      return problem(response, 401, 'customers.invalid_credentials', 'Correo o contraseña incorrectos');
    return issueSession(response, customer);
  }
  if (method === 'POST' && path === '/customers/auth/register') {
    const body = await readJson(request);
    if (customers.some((candidate) => candidate.email === body.email))
      return problem(response, 409, 'customers.email_taken', 'Ya existe una cuenta con ese correo');
    const customer: Customer = {
      id: randomUUID(),
      email: String(body.email),
      password: String(body.password),
      firstName: String(body.firstName),
      lastName: String(body.lastName),
      phone: typeof body.phone === 'string' ? body.phone : null,
      document: null,
      consents: {
        terms: body.acceptTerms === true,
        privacy: body.acceptPrivacy === true,
        marketing_email: body.marketingEmail === true,
      },
      addresses: [],
      createdAt: now(),
      version: 1,
    };
    customers.push(customer);
    return issueSession(response, customer, 201);
  }
  if (method === 'POST' && path === '/customers/auth/refresh') {
    const refresh = cookiesOf(request).get('shop_refresh') ?? '';
    const customerId = refreshTokens.get(refresh);
    refreshTokens.delete(refresh);
    const customer = customers.find((candidate) => candidate.id === customerId);
    if (customer === undefined)
      return problem(response, 401, 'customers.invalid_refresh', 'La sesión venció');
    return issueSession(response, customer);
  }
  if (method === 'POST' && path === '/customers/auth/logout') {
    refreshTokens.delete(cookiesOf(request).get('shop_refresh') ?? '');
    return json(response, 204);
  }
  const customer = customerOf(request);
  if (customer === null) return problem(response, 401, 'auth.unauthorized', 'Inicia sesión');
  if (path.startsWith('/customers/me/wishlists'))
    return wishlistRoutes(request, response, path, url, customer.id);
  if (path === '/customers/me' && method === 'GET') return json(response, 200, profileOf(customer));
  if (path === '/customers/me' && method === 'PATCH') {
    const body = await readJson(request);
    if (body.version !== customer.version)
      return problem(
        response,
        409,
        'customers.version_conflict',
        'Tus datos cambiaron. Actualiza la página.',
      );
    Object.assign(customer, {
      firstName: body.firstName ?? customer.firstName,
      lastName: body.lastName ?? customer.lastName,
      phone: body.phone === undefined ? customer.phone : body.phone,
      document: body.document === undefined ? customer.document : body.document,
      version: customer.version + 1,
    });
    return json(response, 200, profileOf(customer));
  }
  if (path === '/customers/me/addresses' && method === 'GET')
    return json(response, 200, customer.addresses.map(addressOf));
  if (path === '/customers/me/addresses' && method === 'POST') {
    const body = await readJson(request);
    if (ubigeoOf(String(body.ubigeoCode)) === null)
      return problem(response, 422, 'customers.ubigeo_not_found', 'No encontramos ese distrito');
    if (body.makeDefaultShipping === true || customer.addresses.length === 0)
      for (const address of customer.addresses) address.isDefaultShipping = false;
    const address: Address = {
      id: randomUUID(),
      label: (body.label as string | null) ?? null,
      recipientName: String(body.recipientName),
      phone: String(body.phone),
      ubigeoCode: String(body.ubigeoCode),
      addressLine1: String(body.addressLine1),
      addressLine2: (body.addressLine2 as string | null) ?? null,
      reference: (body.reference as string | null) ?? null,
      isDefaultShipping: body.makeDefaultShipping === true || customer.addresses.length === 0,
      createdAt: now(),
    };
    customer.addresses.push(address);
    return json(response, 201, addressOf(address));
  }
  if (path === '/customers/me/notification-preferences')
    return json(response, 200, {
      marketingConsent: customer.consents.marketing_email ?? false,
      consentUpdatedAt: null,
      topics: { offers: true, news: true, recommendations: true, surveys: true },
    });
  if (path === '/customers/me/loyalty')
    return json(response, 200, {
      program: {
        active: false,
        name: 'Puntos',
        pointsPerSol: 1,
        centsPerHundredPoints: 100,
        minRedeemPoints: 500,
        maxRedeemPercent: 50,
        expirationMonths: 12,
        couponValidDays: 30,
        options: [],
      },
      balance: 0,
      spendable: 0,
      pending: { points: 0, orders: 0 },
      expiringSoon: [],
      coupons: [],
    });
  if (path.startsWith('/customers/me/loyalty/transactions'))
    return json(response, 200, { page: 1, pageSize: 20, total: 0, items: [] });
  if (
    [
      '/customers/me/product-alerts',
      '/customers/me/reviews',
      '/customers/me/reviews/pending',
      '/customers/me/questions',
    ].includes(path)
  )
    return json(response, 200, []);
  if (path === '/customers/me/data-export')
    return json(response, 200, {
      generatedAt: now(),
      subject: { customerId: customer.id, email: customer.email },
    });
  return missing(response, method, path);
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  url: URL,
): Promise<void> {
  const method = request.method ?? 'GET';
  if (path === '/health') return json(response, 200, { status: 'ok' });

  if (method === 'GET') {
    if (path === '/store/settings') return json(response, 200, settings);
    const menu = /^\/store\/menus\/([a-z]+)$/.exec(path);
    if (menu) return json(response, 200, menus[menu[1] ?? ''] ?? []);
    if (path === '/store/banners') return json(response, 200, []);
    if (path === '/store/promotions')
      return json(
        response,
        200,
        promotions.filter((promotion) => promotion.trigger === 'automatic'),
      );
    const promotionMatch = /^\/store\/promotions\/([^/]+)$/.exec(path);
    if (promotionMatch) {
      const found = promotions.find((promotion) => promotion.id === promotionMatch[1]);
      return found
        ? json(response, 200, found)
        : problem(response, 404, 'promotions.not_found', 'La promoción no existe');
    }
    const pageMatch = /^\/store\/pages\/([^/]+)$/.exec(path);
    if (pageMatch)
      return pages[pageMatch[1] ?? '']
        ? json(response, 200, pages[pageMatch[1] ?? ''])
        : problem(response, 404, 'content.page_not_found', 'Esa página no existe');
    const legalMatch = /^\/store\/legal\/([^/]+)(?:\/versions\/(\d+))?$/.exec(path);
    if (legalMatch) {
      const code = legalMatch[1] ?? '';
      const versions = legal[code]?.versions.length ?? 0;
      const version = legalVersion(
        code,
        legalMatch[2] === undefined ? versions - 1 : Number(legalMatch[2]) - 1,
      );
      return version
        ? json(response, 200, version)
        : problem(response, 404, 'content.legal_version_not_found', 'Ese texto legal no está publicado');
    }
    if (path === '/store/categories') return json(response, 200, categories);
    if (path === '/store/products') return json(response, 200, search(url));
    const product = /^\/store\/products\/([^/]+)(\/reviews|\/questions)?$/.exec(path);
    if (product) {
      const found = products.find((candidate) => candidate.slug === product[1]);
      if (found === undefined)
        return problem(response, 404, 'catalog.product_not_found', 'No encontramos ese producto');
      if (product[2] === '/reviews')
        return json(response, 200, {
          productId: found.id,
          page: 1,
          pageSize: 20,
          total: 0,
          sort: 'helpful',
          summary: {
            count: 0,
            average: null,
            bayesian: null,
            histogram: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
            fit: null,
          },
          items: [],
        });
      if (product[2] === '/questions')
        return json(response, 200, {
          productId: found.id,
          sort: 'recent',
          page: 1,
          pageSize: 20,
          total: 0,
          items: [],
        });
      return json(response, 200, productDetail(found));
    }
    const sharedMatch = /^\/store\/wishlists\/shared\/([^/]+)$/.exec(path);
    if (sharedMatch) {
      const shared = sharedWishlistOf(sharedMatch[1] ?? '');
      return shared
        ? json(response, 200, shared)
        : problem(response, 404, 'wishlists.shared_not_found', 'La lista no existe o ya no se comparte');
    }
    if (path === '/store/ubigeos/departments') return json(response, 200, ubigeos.departments);
    const provinces = /^\/store\/ubigeos\/departments\/(\d{2})\/provinces$/.exec(path);
    if (provinces) return json(response, 200, ubigeos.provinces[provinces[1] ?? ''] ?? []);
    const districts = /^\/store\/ubigeos\/provinces\/(\d{4})\/districts$/.exec(path);
    if (districts) return json(response, 200, ubigeos.districts[districts[1] ?? ''] ?? []);
    if (path === '/store/payments/config')
      return json(response, 200, {
        provider: 'culqi',
        enabled: true,
        publicKey: 'pk_test_fake0000000000',
        currency: 'PEN',
      });
  }

  if (path.startsWith('/store/cart')) return cartRoutes(request, response, path);
  if (path === '/store/checkout' || path.startsWith('/store/orders'))
    return orderRoutes(request, response, path, url);
  if (path.startsWith('/store/support') || path.startsWith('/customers/me/support'))
    return supportRoutes(request, response, path, url);
  if (method === 'POST' && path === '/store/complaints') {
    const body = await readJson(request);
    const consumer = body.consumer as { email: string };
    const complaint = {
      code: `2026-${String(complaints.length + 1).padStart(6, '0')}`,
      email: consumer.email,
      kind: String(body.kind),
      filedAt: now(),
      dueOn: isoDate(21),
    };
    complaints.push(complaint);
    return json(response, 201, {
      code: complaint.code,
      kind: complaint.kind,
      filedAt: complaint.filedAt,
      dueOn: complaint.dueOn,
      acknowledgmentSent: true,
    });
  }
  if (method === 'POST' && path === '/store/complaints/lookup') {
    const body = await readJson(request);
    const complaint = complaints.find(
      (candidate) => candidate.code === body.code && candidate.email === body.email,
    );
    if (complaint === undefined)
      return problem(
        response,
        404,
        'complaints.not_found',
        'No encontramos una hoja con ese número y correo',
      );
    return json(response, 200, {
      code: complaint.code,
      kind: complaint.kind,
      status: 'filed',
      filedAt: complaint.filedAt,
      dueOn: complaint.dueOn,
      response: null,
      respondedAt: null,
    });
  }
  if (path.startsWith('/customers/')) return customerRoutes(request, response, path, url);
  return missing(response, method, path);
}

// --- Culqi falso -----------------------------------------------------------------------------

/** Culqi Checkout: «abre» el formulario y devuelve un token de tarjeta al instante. */
const CULQI_CHECKOUT = `
window.CulqiCheckout = class {
  constructor(publicKey, config) { this.publicKey = publicKey; this.config = config; }
  open() { setTimeout(() => { this.token = { id: 'tkn_test_' + Math.random().toString(36).slice(2, 14), email: this.config.client.email }; this.culqi(); }, 50); }
  close() {}
};`;

/** Culqi 3DS: huella del dispositivo y un reto que se aprueba solo (mensaje al mismo origen). */
const CULQI_3DS = `
window.Culqi3DS = {
  publicKey: '', settings: {}, options: {},
  async generateDevice() { return 'device-fake-0001'; },
  initAuthentication(tokenId) {
    setTimeout(() => window.postMessage({ parameters3DS: { eci: '05', xid: 'xid-fake', cavv: 'cavv-fake', protocolVersion: '2.2.0', directoryServerTransactionId: 'ds-fake' } }, window.location.origin), 50);
  },
  reset() {},
};`;

createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${PORT}`);
  if (url.pathname === '/culqi/checkout.js' || url.pathname === '/culqi/3ds.js') {
    response
      .writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' })
      .end(url.pathname === '/culqi/checkout.js' ? CULQI_CHECKOUT : CULQI_3DS);
    return;
  }
  const match = /^\/api\/v1(\/.*)$/.exec(url.pathname);
  if (match === null) return problem(response, 404, 'not_found', 'Ruta desconocida');
  route(request, response, match[1] ?? '/', url).catch((error: unknown) =>
    problem(response, 500, 'fake.error', String(error)),
  );
}).listen(PORT, () => {
  console.warn(`Backend falso de la tienda en http://localhost:${PORT}`);
});
