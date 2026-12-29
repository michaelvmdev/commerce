/**
 * Backends falsos para el e2e y para revisar las pantallas sin base de datos: imita las rutas
 * de `back-erp` (`/erp/api/v1/...`) y de `back-ecommerce` (`/store/api/v1/...`) que usa el
 * backoffice, con los mismos cuerpos, cookies y Problem Details. Sin dependencias:
 *
 *   node e2e/fake-backend.ts            (puerto 4010, o FAKE_BACKEND_PORT)
 *
 * y el front con `ERP_API_URL=http://localhost:4010/erp/api/v1` y
 * `ECOMMERCE_API_URL=http://localhost:4010/store/api/v1`.
 *
 * Cuentas (contraseña `clave-de-prueba-1`): `ana@empresa.pe` (con 2FA, código `123456`),
 * `nuevo@empresa.pe` (contraseña temporal: debe cambiarla y activar el 2FA) y `todo@empresa.pe`
 * (sin 2FA y con todos los permisos, para recorrer cada sección con listas vacías de `FIXTURES`).
 */
import { randomUUID } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';

const PORT = Number(process.env.FAKE_BACKEND_PORT ?? 4010);
const PASSWORD = 'clave-de-prueba-1';
const TOTP_CODE = '123456';
const ACCESS_TTL_MS = 15 * 60_000;

type Step = 'password_change' | 'totp_enrollment';

interface User {
  id: string;
  email: string;
  fullName: string;
  roles: string[];
  permissions: string[];
  password: string;
  totpEnabled: boolean;
  pending: Step[];
}

const ALL_PERMISSIONS = ['erp:approvals.decide', 'erp:products.read', 'ecommerce:catalog.publish'];

const users: User[] = [
  {
    id: '0193f3a8-0000-7000-8000-00000000a001',
    email: 'ana@empresa.pe',
    fullName: 'Ana Pérez Quispe',
    roles: ['admin'],
    permissions: ALL_PERMISSIONS,
    password: PASSWORD,
    totpEnabled: true,
    pending: [],
  },
  {
    id: '0193f3a8-0000-7000-8000-00000000a002',
    email: 'nuevo@empresa.pe',
    fullName: 'Luis Nuevo',
    roles: ['sales'],
    permissions: ['erp:products.read'],
    password: PASSWORD,
    totpEnabled: false,
    pending: ['password_change', 'totp_enrollment'],
  },
];

/** Todos los permisos que usa el backoffice: el recorrido por las secciones los necesita. */
const EVERY_PERMISSION = [
  'ecommerce:catalog.publish',
  'ecommerce:catalog.write',
  'ecommerce:complaints.manage',
  'ecommerce:content.write',
  'ecommerce:customers.data_requests',
  'ecommerce:customers.read',
  'ecommerce:feedback.manage',
  'ecommerce:legal.publish',
  'ecommerce:loyalty.manage',
  'ecommerce:marketing.write',
  'ecommerce:notifications.manage',
  'ecommerce:orders.manage',
  'ecommerce:orders.read',
  'ecommerce:payments.refund',
  'ecommerce:promotions.write',
  'ecommerce:returns.manage',
  'ecommerce:reviews.moderate',
  'ecommerce:shipping_rates.write',
  'ecommerce:support.manage',
  'erp:accounting.close_period',
  'erp:accounting.configure',
  'erp:accounting.post',
  'erp:accounting.read',
  'erp:approvals.decide',
  'erp:billing.issue',
  'erp:billing.read',
  'erp:complaints.manage',
  'erp:customs.manage',
  'erp:customs.pay',
  'erp:customs.read',
  'erp:inventory.adjust',
  'erp:inventory.move',
  'erp:inventory.read',
  'erp:marketplaces.manage',
  'erp:marketplaces.read',
  'erp:payables.read',
  'erp:payables.write',
  'erp:periods.reopen',
  'erp:pos.manage',
  'erp:pos.read',
  'erp:pos.sell',
  'erp:prices.write',
  'erp:products.read',
  'erp:products.write',
  'erp:purchasing.read',
  'erp:purchasing.write',
  'erp:receivables.collect',
  'erp:receivables.read',
  'erp:reports.read',
  'erp:returns.inspect',
  'erp:sales.read',
  'erp:sales.write',
  'erp:settings.manage',
  'erp:shipping.write',
  'erp:suppliers.write',
  'erp:treasury.prepare_payments',
  'erp:treasury.read',
  'erp:treasury.reconcile',
  'erp:users.manage',
];

users.push({
  id: '0193f3a8-0000-7000-8000-00000000a003',
  email: 'todo@empresa.pe',
  fullName: 'Rosa Todo Mendoza',
  roles: ['admin'],
  permissions: EVERY_PERMISSION,
  password: PASSWORD,
  totpEnabled: false,
  pending: [],
});

const refreshTokens = new Map<string, { userId: string; csrf: string }>();
const accessTokens = new Map<string, { userId: string; exp: number }>();

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function issueSession(response: ServerResponse, user: User): void {
  const exp = Date.now() + ACCESS_TTL_MS;
  const accessToken = `${base64url({ alg: 'none' })}.${base64url({ sub: user.id, exp: Math.floor(exp / 1000), jti: randomUUID() })}.x`;
  accessTokens.set(accessToken, { userId: user.id, exp });
  const refresh = randomUUID();
  const csrf = randomUUID();
  refreshTokens.set(refresh, { userId: user.id, csrf });
  const expires = new Date(Date.now() + 7 * 86_400_000).toUTCString();
  response.setHeader('set-cookie', [
    `erp_refresh=${refresh}; Path=/api/v1/auth; Expires=${expires}; HttpOnly; SameSite=Strict`,
    `erp_csrf=${csrf}; Path=/; Expires=${expires}; SameSite=Strict`,
  ]);
  json(response, 200, {
    accessToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(exp).toISOString(),
    pending: user.pending,
  });
}

function json(response: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function problem(response: ServerResponse, status: number, code: string, detail: string): void {
  response
    .writeHead(status, { 'content-type': 'application/problem+json' })
    .end(JSON.stringify({ type: 'about:blank', title: detail, status, code, detail }));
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

function authenticated(request: IncomingMessage): User | null {
  const token = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
  const entry = accessTokens.get(token);
  if (entry === undefined || entry.exp < Date.now()) return null;
  return users.find((user) => user.id === entry.userId) ?? null;
}

// --- Datos de las pantallas ---------------------------------------------------------------

const staff = { userId: users[1]?.id ?? '', name: 'Luis Nuevo' };
let approvalVersion = 2;
const approval = {
  id: '0193f3a8-0000-7000-8000-00000000b001',
  system: 'erp',
  documentType: 'purchase_order',
  documentId: '0193f3a8-0000-7000-8000-00000000c001',
  title: 'OC-000123 · Textiles Andinos S.A.C.',
  amountCents: 1_845_000,
  currency: 'PEN',
  discountPercent: null,
  status: 'pending' as 'pending' | 'approved' | 'rejected' | 'cancelled',
  currentLevel: 1,
  levelCount: 1,
  requestedBy: staff,
  requestedAt: '2026-12-24T15:20:00.000Z',
  decidedAt: null as string | null,
};
const decisions: Record<string, unknown>[] = [];

function approvalDetail(user: User) {
  return {
    ...approval,
    documentVersion: 1,
    summary: [
      { label: 'Proveedor', value: 'Textiles Andinos S.A.C. (RUC 20512345678)' },
      { label: 'Entrega', value: '05/01/2027 en Almacén Lima' },
    ],
    policy: { id: '0193f3a8-0000-7000-8000-00000000d001', name: 'Compras mayores a S/ 10 000' },
    levels: [{ level: 1, roles: ['admin', 'finance'] }],
    requires2fa: false,
    decisions,
    cancelReason: null,
    automatic: false,
    canDecide:
      approval.status === 'pending' &&
      user.permissions.includes('erp:approvals.decide') &&
      user.id !== staff.userId,
    version: approvalVersion,
  };
}

const products = [
  {
    id: '0193f3a8-0000-7000-8000-00000000e001',
    name: 'Polo básico de algodón pima',
    kind: 'variant',
    description: 'Polo de algodón pima peruano, corte clásico.',
    category: { id: '0193f3a8-0000-7000-8000-00000000f001', name: 'Polos' },
    brand: { id: '0193f3a8-0000-7000-8000-00000000f101', name: 'Andes' },
    status: 'active',
    variants: ['S', 'M', 'L'].map((size, index) => ({
      id: `0193f3a8-0000-7000-8000-0000000e100${index}`,
      sku: `POLO-PIMA-BL-${size}`,
      name: `Blanco ${size}`,
      optionValues: { Color: 'Blanco', Talla: size },
      barcode: `775000000000${index}`,
      baseUomCode: 'NIU',
      taxCategory: 'gravado',
      isSellable: true,
      weightGrams: 180,
      status: 'active',
      price: {
        priceCents: size === 'L' ? 5990 : 4990,
        compareAtPriceCents: 6990,
        minimumPriceCents: null,
        currency: 'PEN',
      },
    })),
    createdAt: '2026-11-02T14:00:00.000Z',
    updatedAt: '2026-12-20T16:30:00.000Z',
    version: 3,
  },
  {
    id: '0193f3a8-0000-7000-8000-00000000e002',
    name: 'Casaca impermeable',
    kind: 'simple',
    description: null,
    category: null,
    brand: null,
    status: 'inactive',
    variants: [
      {
        id: '0193f3a8-0000-7000-8000-0000000e2001',
        sku: 'CASACA-IMP',
        name: 'Casaca impermeable',
        optionValues: {},
        barcode: null,
        baseUomCode: 'NIU',
        taxCategory: 'gravado',
        isSellable: false,
        weightGrams: null,
        status: 'inactive',
        price: null,
      },
    ],
    createdAt: '2026-12-01T14:00:00.000Z',
    updatedAt: '2026-12-01T14:00:00.000Z',
    version: 1,
  },
];

function page<T>(items: T[], url: URL) {
  const pageNumber = Math.max(1, Number(url.searchParams.get('page') ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 20)));
  return {
    page: pageNumber,
    pageSize,
    total: items.length,
    items: items.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
  };
}

// --- Rutas ---------------------------------------------------------------------------------

async function erp(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  url: URL,
): Promise<void> {
  const method = request.method ?? 'GET';

  if (path === '/health') return json(response, 200, { status: 'ok' });
  if (method === 'POST' && path === '/auth/login') {
    const body = await readJson(request);
    const user = users.find(
      (candidate) => candidate.email === body.email && candidate.password === body.password,
    );
    if (user === undefined)
      return problem(response, 401, 'iam.invalid_credentials', 'Correo o contraseña incorrectos');
    if (user.totpEnabled && body.totpCode === undefined) {
      return problem(response, 401, 'iam.totp_required', 'Ingresa el código de tu app autenticadora');
    }
    if (user.totpEnabled && body.totpCode !== TOTP_CODE)
      return problem(response, 401, 'iam.invalid_totp', 'Código inválido');
    return issueSession(response, user);
  }
  if (method === 'POST' && (path === '/auth/refresh' || path === '/auth/logout')) {
    const cookies = cookiesOf(request);
    const csrf = cookies.get('erp_csrf');
    if (csrf === undefined || request.headers['x-csrf-token'] !== csrf) {
      return problem(response, 403, 'auth.csrf_mismatch', 'CSRF inválido');
    }
    const entry = refreshTokens.get(cookies.get('erp_refresh') ?? '');
    if (entry === undefined || entry.csrf !== csrf)
      return problem(response, 401, 'iam.invalid_refresh_token', 'Sesión inválida');
    refreshTokens.delete(cookies.get('erp_refresh') ?? '');
    if (path === '/auth/logout') return json(response, 204);
    const user = users.find((candidate) => candidate.id === entry.userId);
    return user === undefined
      ? problem(response, 401, 'iam.user_not_found', 'No existe')
      : issueSession(response, user);
  }

  const user = authenticated(request);
  if (user === null) return problem(response, 401, 'auth.unauthenticated', 'Sesión requerida');

  if (method === 'GET' && path === '/auth/me') {
    const { password: _password, ...me } = user;
    return json(response, 200, { ...me, status: 'active' });
  }
  if (method === 'POST' && path === '/auth/password') {
    const body = await readJson(request);
    if (body.currentPassword !== user.password)
      return problem(response, 422, 'iam.wrong_current_password', 'Contraseña actual incorrecta');
    user.password = String(body.newPassword);
    user.pending = user.pending.filter((step) => step !== 'password_change');
    return issueSession(response, user);
  }
  if (method === 'POST' && path === '/auth/totp/enrollment') {
    return json(response, 200, {
      secret: 'JBSWY3DPEHPK3PXP',
      otpauthUri: `otpauth://totp/Commerce:${user.email}?secret=JBSWY3DPEHPK3PXP&issuer=Commerce`,
    });
  }
  if (method === 'POST' && path === '/auth/totp/enrollment/confirm') {
    const body = await readJson(request);
    if (body.code !== TOTP_CODE) return problem(response, 422, 'iam.invalid_totp', 'Código inválido');
    user.totpEnabled = true;
    user.pending = user.pending.filter((step) => step !== 'totp_enrollment');
    return json(response, 204);
  }

  if (method === 'GET' && path === '/staff-alerts') {
    const alerts =
      approval.status === 'pending' && user.permissions.includes('erp:approvals.decide')
        ? [
            {
              code: 'approvals.to_decide',
              system: 'erp',
              severity: 'warning',
              permission: 'erp:approvals.decide',
              title: 'Solicitudes de aprobación por decidir',
              count: 1,
              oldestAt: approval.requestedAt,
              items: [{ id: approval.id, label: approval.title, at: approval.requestedAt }],
            },
          ]
        : [];
    return json(response, 200, { generatedAt: new Date().toISOString(), alerts });
  }
  if (method === 'GET' && (path === '/approvals/requests' || path === '/approvals/mine')) {
    const mine = path === '/approvals/mine';
    const scope = url.searchParams.get('scope');
    const status = url.searchParams.get('status');
    const items = [approval].filter(
      (item) =>
        (mine ? item.requestedBy.userId === user.id : true) &&
        (scope === 'to_decide' ? item.status === 'pending' && user.id !== staff.userId : true) &&
        (status === null || item.status === status),
    );
    return json(response, 200, page(items, url));
  }
  const approvalMatch = /^\/approvals\/requests\/([^/]+)(?:\/(approve|reject|cancel))?$/.exec(path);
  if (approvalMatch !== null) {
    if (approvalMatch[1] !== approval.id) return problem(response, 404, 'approvals.not_found', 'No existe');
    if (method === 'GET' && approvalMatch[2] === undefined) return json(response, 200, approvalDetail(user));
    if (method === 'POST' && approvalMatch[2] !== undefined) {
      const body = await readJson(request);
      if (body.version !== approvalVersion) {
        return problem(
          response,
          409,
          'approvals.version_mismatch',
          'La solicitud cambió desde que la abriste; recárgala',
        );
      }
      const action = approvalMatch[2];
      approval.status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'cancelled';
      approval.decidedAt = new Date().toISOString();
      approvalVersion += 1;
      if (action !== 'cancel') {
        decisions.push({
          level: 1,
          decidedBy: { userId: user.id, name: user.fullName },
          decision: action === 'approve' ? 'approved' : 'rejected',
          comment: typeof body.comment === 'string' ? body.comment : null,
          decidedAt: approval.decidedAt,
        });
      }
      return json(response, 200, { id: approval.id, status: approval.status, version: approvalVersion });
    }
  }
  if (method === 'GET' && path === '/products') {
    const q = url.searchParams.get('q')?.toLowerCase();
    const status = url.searchParams.get('status');
    const items = products.filter(
      (product) =>
        (q === undefined ||
          product.name.toLowerCase().includes(q) ||
          product.variants.some((variant) => variant.sku.toLowerCase().includes(q))) &&
        (status === null || product.status === status),
    );
    return json(response, 200, page(items, url));
  }
  const productMatch = /^\/products\/([^/]+)$/.exec(path);
  if (method === 'GET' && productMatch !== null) {
    const product = products.find((candidate) => candidate.id === productMatch[1]);
    return product === undefined
      ? problem(response, 404, 'products.not_found', 'No existe')
      : json(response, 200, product);
  }
  const fixture = fixtureOf('erp', method, path, url);
  if (fixture !== undefined) return json(response, 200, fixture);
  return missing(response, 'erp', method, path);
}

function store(request: IncomingMessage, response: ServerResponse, path: string, url: URL): void {
  if (authenticated(request) === null)
    return problem(response, 401, 'auth.unauthenticated', 'Sesión requerida');
  if (request.method === 'GET' && path === '/backoffice/staff-alerts') {
    return json(response, 200, {
      generatedAt: new Date().toISOString(),
      alerts: [
        {
          code: 'complaints.due_soon',
          system: 'ecommerce',
          severity: 'critical',
          permission: 'ecommerce:complaints.manage',
          title: 'Reclamos por vencer',
          count: 2,
          oldestAt: '2026-12-10T14:00:00.000Z',
          items: [
            { id: 'r1', label: 'Reclamo 2026-000041', at: '2026-12-10T14:00:00.000Z' },
            { id: 'r2', label: 'Reclamo 2026-000044', at: '2026-12-12T09:00:00.000Z' },
          ],
        },
      ],
    });
  }
  const fixture = fixtureOf('store', request.method ?? 'GET', path, url);
  if (fixture !== undefined) return json(response, 200, fixture);
  return missing(response, 'store', request.method ?? 'GET', path);
}

// --- Listas vacías de cada sección -----------------------------------------------------------

type Fixture = (url: URL) => unknown;
const empty: Fixture = (url) => page([], url);
const none: Fixture = () => [];

/**
 * Respuestas de lectura con la forma real y sin datos, para recorrer cada sección del menú con
 * `todo@empresa.pe`. La primera expresión que calza con `GET <ruta>` gana.
 */
const salesFigures = {
  orders: 0,
  units: 0,
  giftUnits: 0,
  returnedUnits: 0,
  listCents: 0,
  discountCents: 0,
  totalCents: 0,
  igvCents: 0,
  shippedNetCents: 0,
  costCents: 0,
  unitsPendingCost: 0,
  netCents: 0,
  marginCents: 0,
  marginPercent: null,
  discountPercent: null,
};
const aging = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0, totalCents: 0 };
const today = () => new Date().toISOString().slice(0, 10);

const FIXTURES: Record<'erp' | 'store', [RegExp, Fixture][]> = {
  erp: [
    [
      /^\/(inventory\/warehouses|treasury\/bank-accounts|roles|product-categories|brands|approvals\/policies)$/,
      none,
    ],
    [/^\/(pos\/registers|marketplaces\/accounts|payables\/aging|accounting\/periods)$/, none],
    [
      /^\/settings\/company$/,
      () => ({
        ruc: '20123456789',
        legalName: 'Empresa de Prueba S.A.C.',
        tradeName: null,
        fiscalAddress: 'Av. Lima 123',
        email: null,
        phone: null,
        website: null,
      }),
    ],
    [
      /^\/reports\/sales$/,
      (url) => ({
        from: url.searchParams.get('from') ?? today(),
        to: url.searchParams.get('to') ?? today(),
        groupBy: url.searchParams.get('groupBy') ?? 'day',
        rows: [],
        totals: {
          ...salesFigures,
          shippingCents: 0,
          orderTotalCents: 0,
          averageOrderCents: null,
          unitsPerOrder: null,
        },
      }),
    ],
    [/^\/reports\/dead-stock$/, (url) => ({ days: 90, cutoff: today(), valueCents: 0, ...page([], url) })],
    [
      /^\/reports\/inventory-valuation$/,
      () => ({
        date: null,
        groupBy: 'category',
        rows: [],
        total: { key: 'total', label: 'Total', skus: 0, units: 0, valueCents: 0 },
      }),
    ],
    [
      /^\/reports\/igv$/,
      () => ({
        period: today().slice(0, 7),
        from: today(),
        to: today(),
        sales: [],
        purchases: [],
        settlement: {
          salesTaxableCents: 0,
          debitCents: 0,
          purchasesTaxableCents: 0,
          creditCents: 0,
          igvPayableCents: 0,
          creditBalanceCents: 0,
        },
        importPerceptionsCents: 0,
        pendingSunat: 0,
      }),
    ],
    [
      /^\/reports\/losses$/,
      () => ({
        year: new Date().getFullYear(),
        rows: [],
        totalValueCents: 0,
        desmedroLimitCents: null,
        desmedroValueCents: 0,
        notaryRequired: null,
      }),
    ],
    [/^\/receivables\/b2b-aging$/, () => ({ date: today(), customers: [], totals: aging })],
    [
      /^\/accounting\/trial-balance$/,
      (url) => ({
        period: url.searchParams.get('period') ?? today().slice(0, 7),
        rows: [],
        totals: { debitCents: 0, creditCents: 0 },
      }),
    ],
    // Listas paginadas de cada sección.
    [/^\/(purchasing\/(orders|suppliers|receipts)|payables(\/invoices|\/detractions)?)$/, empty],
    [
      /^\/(treasury\/(installments|statements|payments|batches)|sales\/(customers|shipments|quotes|orders))$/,
      empty,
    ],
    [/^\/(returns|complaints|customs\/files|billing\/invoices|users)$/, empty],
    [/^\/receivables(\/(settlements|receipts|closings|b2b))?$/, empty],
    [/^\/inventory\/(stock|reservations|movements|documents)$/, empty],
    [/^\/accounting\/(manual-entries|entries|accounts)$/, empty],
  ],
  store: [
    [
      /^\/backoffice\/(catalog\/(categories|brands)|shipping\/(methods|zones)|content\/legal-documents)$/,
      none,
    ],
    [/^\/backoffice\/(notifications\/templates|marketing\/flows|feedback\/surveys)$/, none],
    [
      /^\/backoffice\/marketing\/settings$/,
      () => ({ weeklyCap: 3, version: 0, updatedAt: new Date().toISOString() }),
    ],
    [
      /^\/backoffice\/(segments|promotions|support\/tickets|reviews|returns|payment-reconciliations|orders)$/,
      empty,
    ],
    [/^\/backoffice\/(disputes|data-requests|complaints|catalog\/products)$/, empty],
  ],
};

function fixtureOf(api: 'erp' | 'store', method: string, path: string, url: URL): unknown {
  if (method !== 'GET') return undefined;
  const entry = FIXTURES[api].find(([pattern]) => pattern.test(path));
  return entry?.[1](url);
}

/** Ruta sin respuesta falsa: 404 y una línea en la consola para saber qué falta. */
function missing(response: ServerResponse, api: string, method: string, path: string): void {
  console.error(`[fake] sin ruta: ${api} ${method} ${path}`);
  problem(response, 404, 'not_found', `Sin ruta falsa para ${method} ${path}`);
}

createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${PORT}`);
  const match = /^\/(erp|store)\/api\/v1(\/.*)$/.exec(url.pathname);
  if (match === null) return problem(response, 404, 'not_found', 'Ruta desconocida');
  const [, system, path = '/'] = match;
  const handle =
    system === 'erp'
      ? erp(request, response, path, url)
      : Promise.resolve(store(request, response, path, url));
  handle.catch((error: unknown) => problem(response, 500, 'fake.error', String(error)));
}).listen(PORT, () => {
  console.log(`Backend falso en http://localhost:${PORT} (erp y store)`);
});
