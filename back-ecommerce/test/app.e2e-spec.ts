import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  approvalDecidedV1,
  approvalPoliciesChangedV1,
  approvalWithdrawnV1,
  companyProfileChangedV1,
  createIntegrationEvent,
  integrationWebhookHeaders,
  invoiceIssuedV1,
  returnInspectedV1,
  settingsChangedV1,
  shipmentDeliveredV1,
  shipmentDispatchedV1,
  parseIntegrationEvent,
  verifyIntegrationWebhook,
  staffAlertSchema,
  staffAlertsReportedV1,
} from '@commerce/contracts';
import { DeleteFile, GetFileContent, UploadFile } from '@commerce/files';
import { UUID_PATTERN, unwrap } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';
import { configureApp } from '../src/app.setup';
import {
  type ChargeLookup,
  type ChargeRequest,
  type ChargeResult,
  PAYMENT_GATEWAY,
  type PaymentGateway,
  type RefundResult,
} from '../src/modules/payments/application/ports';
import { type GatewayCharge, type GatewayRefund } from '../src/modules/payments/domain/reconciliation';
import { INBOUND_EMAIL_READER } from '../src/modules/support/application/ports';
import { type InboundEmail } from '../src/modules/support/domain/inbound-email';
import { EMAIL_SENDER, type EmailMessage } from '../src/shared/application/email';
import { STORE_POLICIES, type StorePolicies } from '../src/shared/application/store-policies';
import { signSvix } from '../src/modules/notifications/infrastructure/http/resend-webhook';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service';
import { startTestDatabase, type TestDatabase } from './support/database';
import {
  PRODUCT_ID,
  VARIANT_L,
  VARIANT_M,
  nextEventId,
  priceChanged,
  productCreated,
  productUpdated,
  stockUpdated,
} from './support/erp-events';
import { startEventReceiver } from './support/event-receiver';
import { startJwksServer, TEST_ISSUER, TestStaffTokenIssuer } from './support/staff-tokens';

const EVENTS_SECRET = 'e2e-integration-secret-0123456789abcdef';
const CUSTOMER_TOKEN_SECRET = 'e2e-customer-token-secret-0123456789abcdef';
const CRON_SECRET = 'e2e-cron-secret-0123456789';
const BFF_PROXY_SECRET = 'e2e-bff-proxy-secret-0123456789abcdef';
const RESEND_WEBHOOK_SECRET = `whsec_${Buffer.from('e2e-resend-webhook-secret-01').toString('base64')}`;

/** Culqi simulado: las pruebas dicen qué responde cada cargo (la API real nunca se llama). */
class ScriptedCulqi implements PaymentGateway {
  readonly enabled = true;
  readonly publicKey = 'pk_test_e2e';
  readonly charges: ChargeRequest[] = [];
  readonly refunds: { chargeId: string; amountCents: number; reason: string }[] = [];
  readonly lookups = new Map<string, ChargeLookup>();
  next: ChargeResult[] = [];

  charge(request: ChargeRequest): Promise<ChargeResult> {
    this.charges.push(request);
    return Promise.resolve(this.next.shift() ?? { kind: 'unavailable', message: 'sin guion' });
  }

  getCharge(chargeId: string): Promise<ChargeLookup> {
    return Promise.resolve(this.lookups.get(chargeId) ?? { kind: 'not_found' });
  }

  refund(input: { chargeId: string; amountCents: number; reason: string }): Promise<RefundResult> {
    this.refunds.push(input);
    return Promise.resolve({ kind: 'succeeded', refundId: `ref_test_${this.refunds.length}` });
  }

  /** Lo que Culqi listaría para la conciliación diaria (`null` = Culqi caído). */
  listedCharges: GatewayCharge[] | null = [];
  listedRefunds: GatewayRefund[] = [];

  listCharges(): Promise<GatewayCharge[]> {
    return this.listedCharges === null
      ? Promise.reject(new Error('Culqi caído'))
      : Promise.resolve(this.listedCharges);
  }

  listRefunds(): Promise<GatewayRefund[]> {
    return Promise.resolve(this.listedRefunds);
  }
}

/** Respuesta de back-erp a una reserva exitosa (el adaptador solo valida el contrato). */
const STOCK_RESERVED = {
  status: 'reserved',
  expiresAt: '2030-01-01T00:15:00.000Z',
  reservations: [
    {
      orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0011',
      reservationId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0012',
    },
  ],
};

describe('E-commerce API (e2e con PostgreSQL real)', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let storageDir: string;
  let issuer: TestStaffTokenIssuer;
  let jwksServer: Awaited<ReturnType<typeof startJwksServer>>;
  /** Hace de endpoint de eventos de back-erp (el relay le entrega el outbox). */
  let erpReceiver: Awaited<ReturnType<typeof startEventReceiver>>;
  /** Hace de `POST /stock-reservations` de back-erp (reserva antes de cobrar). */
  let stockErp: Awaited<ReturnType<typeof startEventReceiver>>;
  /** Correos que la API habría enviado (el proveedor real se reemplaza en las pruebas). */
  const sentEmails: EmailMessage[] = [];
  /** Simula una caída del proveedor de correo. */
  let failEmails = false;
  const culqi = new ScriptedCulqi();
  /** Correos que «recibió» el buzón de soporte (lo que Resend devolvería al pedirlos). */
  const inboundEmails = new Map<string, InboundEmail>();

  beforeAll(async () => {
    db = await startTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'ecommerce-files-'));
    // El JWKS lo publicaría el iam de back-erp; aquí un emisor de prueba con el mismo contrato.
    issuer = await TestStaffTokenIssuer.create();
    jwksServer = await startJwksServer(() => ({ status: 200, body: { keys: [issuer.jwk] } }));
    erpReceiver = await startEventReceiver();
    stockErp = await startEventReceiver();
    stockErp.respondWith(200, STOCK_RESERVED);
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: db.url,
      LOG_LEVEL: 'silent',
      FILE_STORAGE_LOCAL_DIR: storageDir,
      ERP_JWKS_URL: jwksServer.url.href,
      STAFF_TOKEN_ISSUER: TEST_ISSUER,
      INTEGRATION_EVENTS_SECRET: EVENTS_SECRET,
      CUSTOMER_TOKEN_SECRET,
      CUSTOMER_COOKIE_SECURE: 'false',
      STOREFRONT_URL: 'https://tienda.test',
      EMAIL_TRANSPORT: 'log',
      RESEND_WEBHOOK_SECRET,
      CRON_SECRET,
      ERP_EVENTS_URL: erpReceiver.url.href,
      ERP_STOCK_RESERVATIONS_URL: stockErp.url.href,
      // Las pruebas revisan el outbox antes de publicar: solo publica el Cron.
      OUTBOX_RELAY_AFTER_REQUEST: 'false',
      // Supertest llega por loopback (exento); el límite por IP se prueba con la IP que informa el BFF.
      BFF_PROXY_SECRET,
      RATE_LIMIT_ALLOWLIST: '127.0.0.1,::1',
      SUPPORT_INBOUND_ADDRESS: 'soporte@inbound.tienda.test',
    });
    // Import dinámico: ConfigModule.forRoot valida el entorno al cargar AppModule,
    // así que debe ocurrir después de apuntar DATABASE_URL al contenedor.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EMAIL_SENDER)
      .useValue({
        provider: 'resend',
        send: async (message: EmailMessage) => {
          if (failEmails) throw new Error('Resend caído');
          sentEmails.push(message);
          return { messageId: `em_${sentEmails.length}_${message.idempotencyKey ?? 'x'}` };
        },
      })
      .overrideProvider(PAYMENT_GATEWAY)
      .useValue(culqi)
      .overrideProvider(INBOUND_EMAIL_READER)
      .useValue({ enabled: true, read: async (id: string) => inboundEmails.get(id) ?? null })
      .compile();
    app = moduleRef.createNestApplication({ bufferLogs: true, rawBody: true });
    configureApp(app, 'Commerce E-commerce API');
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await db?.stop();
    await jwksServer?.close();
    await erpReceiver?.close();
    await stockErp?.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

  /** Lo que envía el relay del ERP: POST firmado sobre el cuerpo crudo. */
  async function deliverFromErp(event: object, status: number) {
    const body = JSON.stringify(event);
    const headers = await integrationWebhookHeaders({
      id: (event as { eventId: string }).eventId,
      timestamp: Math.floor(Date.now() / 1000),
      body,
      secret: EVENTS_SECRET,
    });
    return http()
      .post('/api/v1/integration/erp-events')
      .set(headers)
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(status);
  }

  /** Foto de las políticas de aprobación de promociones que publicaría el ERP. */
  const promotionPolicies = (version: number, minDiscountPercent: number | null) =>
    createIntegrationEvent(
      approvalPoliciesChangedV1,
      { eventId: nextEventId(), occurredAt: new Date() },
      {
        documentType: 'ecommerce_promotion',
        policies:
          minDiscountPercent === null
            ? []
            : [
                {
                  policyId: '0193a1b2-c3d4-7e5f-8a6b-00000000f001',
                  name: `Descuento desde ${minDiscountPercent} %`,
                  conditions: { minDiscountPercent },
                  priority: 10,
                  validFrom: null,
                  validTo: null,
                },
              ],
        version,
      },
    );

  it('GET /health responde ok con correlation id y cabeceras de seguridad', async () => {
    const res = await http().get('/api/v1/health').expect(200);
    expect(res.body.info.database.status).toBe('up');
    expect(res.headers['x-correlation-id']).toMatch(UUID_PATTERN);
    expect(res.headers['x-frame-options']).toBeDefined();
  });

  it('rutas inexistentes responden 404 en Problem Details', async () => {
    const res = await http().get('/api/v1/no-existe').expect(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.correlationId).toMatch(UUID_PATTERN);
  });

  it('publica el documento OpenAPI', async () => {
    const res = await http().get('/api/docs-json').expect(200);
    expect(res.body.info.title).toBe('Commerce E-commerce API');
  });

  it('guarda archivos subidos por un cliente y por el personal', async () => {
    const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const customerId = '0193a1b2-c3d4-7e5f-8a6b-000000000001';
    const photo = unwrap(
      await app.get(UploadFile).execute({
        originalName: 'producto dañado.png',
        contentType: 'image/png',
        content: image,
        classification: 'private',
        owner: { type: 'return_request', id: 'rr-1' },
        uploadedBy: { type: 'customer', id: customerId },
      }),
    );
    const row = await app.get(PrismaService).fileObject.findUniqueOrThrow({ where: { id: photo.id } });
    expect(row.uploadedByType).toBe('customer');
    expect(row.uploadedById).toBe(customerId);

    const read = unwrap(await app.get(GetFileContent).execute(photo.id));
    expect(read.file.uploadedBy).toEqual({ type: 'customer', id: customerId });
    expect(Array.from(read.content)).toEqual(Array.from(image));

    const banner = unwrap(
      await app.get(UploadFile).execute({
        originalName: 'banner.webp',
        contentType: 'image/webp',
        content: image,
        classification: 'public',
        uploadedBy: { type: 'user', id: '0193a1b2-c3d4-7e5f-8a6b-000000000201' },
      }),
    );
    const bannerRow = await app.get(PrismaService).fileObject.findUniqueOrThrow({ where: { id: banner.id } });
    expect(bannerRow.uploadedByType).toBe('staff');
    expect(unwrap(await app.get(GetFileContent).execute(banner.id)).file.owner).toBeNull();

    unwrap(await app.get(DeleteFile).execute(photo.id));
    const missing = await app.get(GetFileContent).execute(photo.id);
    expect(missing.ok ? null : missing.error.code).toBe('file.not_found');
  });

  describe('personal del backoffice (JWT del iam del ERP verificado con su JWKS)', () => {
    it('sin token responde 401 con WWW-Authenticate: Bearer', async () => {
      const res = await http().get('/api/v1/backoffice/me').expect(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
      expect(res.body.code).toBe('auth.missing_token');
    });

    it('con un token válido devuelve la identidad y solo los permisos ecommerce:', async () => {
      const res = await http()
        .get('/api/v1/backoffice/me')
        .set('Authorization', `Bearer ${await issuer.sign()}`)
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000aa',
        email: 'ana@empresa.pe',
        name: 'Ana Torres',
        amr: ['pwd', 'otp'],
        permissions: ['ecommerce:catalog.publish'],
      });
    });

    it('rechaza tokens emitidos solo para el ERP o vencidos', async () => {
      for (const overrides of [{ aud: 'erp' }, { ttlSeconds: -60 }]) {
        const res = await http()
          .get('/api/v1/backoffice/me')
          .set('Authorization', `Bearer ${await issuer.sign(overrides)}`)
          .expect(401);
        expect(res.body.code).toBe('auth.invalid_token');
      }
    });

    it('con pasos pendientes (contraseña temporal) responde 403', async () => {
      const res = await http()
        .get('/api/v1/backoffice/me')
        .set('Authorization', `Bearer ${await issuer.sign({ pending: ['password_change'] })}`)
        .expect(403);
      expect(res.body.code).toBe('auth.pending_steps');
    });

    it('health sigue siendo público', async () => {
      await http().get('/api/v1/health').expect(200);
    });
  });
  describe('clientes: cuenta, sesión y consentimientos', () => {
    const prisma = () => app.get(PrismaService);
    const PASSWORD = 'lluvia en miraflores';
    const registration = {
      email: 'Ana.Torres@Correo.pe',
      password: PASSWORD,
      firstName: 'Ana',
      lastName: 'Torres',
      phone: '987654321',
      acceptTerms: true,
      acceptPrivacy: true,
    };
    let privacyVersionId: string;
    let accessToken: string;
    let cookies: Record<string, string>;
    let customerId: string;

    /** Cookies `nombre=valor` de las cabeceras Set-Cookie. */
    function cookiesFrom(res: request.Response): Record<string, string> {
      const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
      return Object.fromEntries(
        (raw ?? []).map((cookie) => cookie.split(';')[0]!.split('=') as [string, string]),
      );
    }
    const cookieHeader = (jar: Record<string, string>) =>
      Object.entries(jar)
        .map(([name, value]) => `${name}=${value}`)
        .join('; ');
    const linkToken = (message: EmailMessage) =>
      new URL(/https:\/\/\S+/.exec(message.text)![0]).searchParams.get('token')!;
    const login = (password = PASSWORD) =>
      http().post('/api/v1/customers/auth/login').send({ email: 'ana.torres@correo.pe', password });

    beforeAll(async () => {
      const privacy = await prisma().legalDocument.findUniqueOrThrow({ where: { code: 'privacy' } });
      privacyVersionId = (
        await prisma().legalDocumentVersion.create({
          data: {
            legalDocumentId: privacy.id,
            versionNumber: 1,
            body: 'Política de privacidad v1',
            effectiveFrom: new Date('2026-01-01T00:00:00Z'),
            publishedAt: new Date('2026-01-01T00:00:00Z'),
          },
        })
      ).id;
    });

    it('registra con consentimientos versionados, envía la verificación y abre sesión con cookies', async () => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .set('User-Agent', 'e2e')
        .send(registration)
        .expect(201);
      expect(res.body).toMatchObject({
        tokenType: 'Bearer',
        customerId: expect.stringMatching(UUID_PATTERN),
      });
      ({ accessToken, customerId } = res.body);
      cookies = cookiesFrom(res);
      expect(Object.keys(cookies).sort()).toEqual(['shop_csrf', 'shop_refresh']);
      const refreshCookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('shop_refresh='),
      );
      expect(refreshCookie).toMatch(/HttpOnly/);
      expect(refreshCookie).toMatch(/Path=\/api\/v1\/customers\/auth/);
      expect(refreshCookie).toMatch(/SameSite=Strict/);

      const row = await prisma().customer.findUniqueOrThrow({
        where: { id: customerId },
        include: { credential: true },
      });
      expect(row).toMatchObject({
        email: 'ana.torres@correo.pe',
        emailNormalized: 'ana.torres@correo.pe',
        phone: '+51987654321',
        emailVerifiedAt: null,
      });
      expect(row.credential?.passwordHash).toMatch(/^\$argon2id\$/);
      const consents = await prisma().consent.findMany({
        where: { customerId },
        orderBy: { purpose: 'asc' },
      });
      expect(
        consents.map((c) => [c.purpose, c.action, c.legalDocumentVersionId, c.channel, c.userAgent]),
      ).toEqual([
        ['terms', 'granted', null, 'web_registration', 'e2e'],
        ['privacy', 'granted', privacyVersionId, 'web_registration', 'e2e'],
      ]);
      expect(sentEmails.at(-1)).toMatchObject({ to: 'ana.torres@correo.pe', subject: 'Confirma tu correo' });
      expect(sentEmails.at(-1)!.text).toContain('https://tienda.test/cuenta/verificar-correo?token=');
    });

    it('rechaza correos repetidos, sin consentimiento o con contraseñas débiles', async () => {
      const duplicate = await http()
        .post('/api/v1/customers/auth/register')
        .send({ ...registration, email: 'ANA.TORRES@correo.pe' })
        .expect(409);
      expect(duplicate.body.code).toBe('customers.email_taken');
      const noPrivacy = await http()
        .post('/api/v1/customers/auth/register')
        .send({ ...registration, email: 'otra@correo.pe', acceptPrivacy: false })
        .expect(422);
      expect(noPrivacy.body.code).toBe('request.validation');
      const weak = await http()
        .post('/api/v1/customers/auth/register')
        .send({ ...registration, email: 'otra@correo.pe', password: 'torres1234' })
        .expect(422);
      expect(weak.body.code).toBe('customers.password_contains_personal_data');
    });

    it('el perfil exige el token del cliente (no sirve el del personal, ni al revés)', async () => {
      expect((await http().get('/api/v1/customers/me').expect(401)).body.code).toBe(
        'customers.missing_token',
      );
      const staff = await http()
        .get('/api/v1/customers/me')
        .set('Authorization', `Bearer ${await issuer.sign()}`)
        .expect(401);
      expect(staff.body.code).toBe('customers.invalid_token');
      await http().get('/api/v1/backoffice/me').set('Authorization', `Bearer ${accessToken}`).expect(401);

      const res = await http()
        .get('/api/v1/customers/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect(res.body).toMatchObject({
        id: customerId,
        email: 'ana.torres@correo.pe',
        emailVerified: false,
        firstName: 'Ana',
        phone: '+51987654321',
        document: null,
        version: 0,
      });
      expect(
        res.body.consents
          .filter((c: { granted: boolean }) => c.granted)
          .map((c: { purpose: string }) => c.purpose),
      ).toEqual(['terms', 'privacy']);
    });

    it('verifica el correo con el enlace una sola vez', async () => {
      const token = linkToken(sentEmails.at(-1)!);
      await http().post('/api/v1/customers/auth/verify-email').send({ token }).expect(204);
      const again = await http().post('/api/v1/customers/auth/verify-email').send({ token }).expect(422);
      expect(again.body.code).toBe('customers.link_expired');
      const row = await prisma().customer.findUniqueOrThrow({ where: { id: customerId } });
      expect(row.emailVerifiedAt).not.toBeNull();
      expect(row.version).toBe(0);
    });

    it('login: credenciales inválidas sin revelar si la cuenta existe, y registro de intentos', async () => {
      expect((await login('equivocada').expect(401)).body.code).toBe('customers.invalid_credentials');
      const unknown = await http()
        .post('/api/v1/customers/auth/login')
        .send({ email: 'nadie@correo.pe', password: PASSWORD })
        .expect(401);
      expect(unknown.body.code).toBe('customers.invalid_credentials');
      const ok = await login().expect(200);
      expect(ok.body.customerId).toBe(customerId);
      const attempts = await prisma().customerLoginAttempt.findMany({ orderBy: { attemptedAt: 'asc' } });
      expect(attempts.map((a) => [a.email, a.succeeded, a.reason])).toEqual([
        ['ana.torres@correo.pe', false, 'invalid_password'],
        ['nadie@correo.pe', false, 'unknown_email'],
        ['ana.torres@correo.pe', true, null],
      ]);
      const credential = await prisma().customerCredential.findUniqueOrThrow({ where: { customerId } });
      expect(credential).toMatchObject({ failedAttempts: 0, lockedUntil: null });
    });

    it('refresh exige CSRF, rota el token y detecta la reutilización', async () => {
      const noCsrf = await http()
        .post('/api/v1/customers/auth/refresh')
        .set('Cookie', cookieHeader(cookies))
        .expect(403);
      expect(noCsrf.body.code).toBe('customers.csrf_mismatch');

      const rotated = await http()
        .post('/api/v1/customers/auth/refresh')
        .set('Cookie', cookieHeader(cookies))
        .set('X-CSRF-Token', cookies.shop_csrf!)
        .expect(200);
      const next = cookiesFrom(rotated);
      expect(next.shop_refresh).not.toBe(cookies.shop_refresh);

      const reused = await http()
        .post('/api/v1/customers/auth/refresh')
        .set('Cookie', cookieHeader(cookies))
        .set('X-CSRF-Token', cookies.shop_csrf!)
        .expect(401);
      expect(reused.body.code).toBe('customers.session_reused');
      // Toda la familia quedó revocada: el sucesor tampoco sirve.
      const successor = await http()
        .post('/api/v1/customers/auth/refresh')
        .set('Cookie', cookieHeader(next))
        .set('X-CSRF-Token', next.shop_csrf!)
        .expect(401);
      expect(successor.body.code).toBe('customers.invalid_session');

      const fresh = await login().expect(200);
      ({ accessToken } = fresh.body);
      cookies = cookiesFrom(fresh);
    });

    it('actualiza el perfil (DNI/RUC) con control de versión', async () => {
      const res = await http()
        .patch('/api/v1/customers/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ version: 0, lastName: 'Torres Díaz', document: { type: 'ruc', number: '20131312955' } })
        .expect(200);
      expect(res.body).toMatchObject({
        lastName: 'Torres Díaz',
        document: { type: 'ruc', number: '20131312955' },
        version: 1,
      });
      const row = await prisma().customer.findUniqueOrThrow({ where: { id: customerId } });
      expect(row).toMatchObject({
        documentType: 'ruc',
        documentNumber: '20131312955',
        customerType: 'company',
      });

      const stale = await http()
        .patch('/api/v1/customers/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ version: 0, firstName: 'Anita' })
        .expect(409);
      expect(stale.body.code).toBe('customers.version_mismatch');
      const invalid = await http()
        .patch('/api/v1/customers/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ version: 1, document: { type: 'dni', number: '123' } })
        .expect(422);
      expect(invalid.body.code).toBe('dni.invalid_format');
      await http()
        .patch('/api/v1/customers/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ version: 1, document: null, phone: null })
        .expect(200);
    });

    it('da y retira el consentimiento de marketing como hechos nuevos', async () => {
      const auth = { Authorization: `Bearer ${accessToken}` };
      const granted = await http()
        .put('/api/v1/customers/me/consents/marketing_email')
        .set(auth)
        .send({ granted: true })
        .expect(200);
      expect(granted.body.find((c: { purpose: string }) => c.purpose === 'marketing_email')).toMatchObject({
        granted: true,
      });
      await http()
        .put('/api/v1/customers/me/consents/marketing_email')
        .set(auth)
        .send({ granted: false })
        .expect(200);
      await http().put('/api/v1/customers/me/consents/terms').set(auth).send({ granted: false }).expect(422);
      const facts = await prisma().consent.findMany({
        where: { customerId, purpose: 'marketing_email' },
        orderBy: { occurredAt: 'asc' },
      });
      expect(facts.map((f) => [f.action, f.channel, f.legalDocumentVersionId])).toEqual([
        ['granted', 'web_account', privacyVersionId],
        ['revoked', 'web_account', privacyVersionId],
      ]);
      const list = await http().get('/api/v1/customers/me/consents').set(auth).expect(200);
      expect(list.body.find((c: { purpose: string }) => c.purpose === 'marketing_email').granted).toBe(false);
    });

    it('recupera la contraseña: 202 siempre, enlace de un solo uso y cierre de todas las sesiones', async () => {
      const before = sentEmails.length;
      await http()
        .post('/api/v1/customers/auth/password/forgot')
        .send({ email: 'nadie@correo.pe' })
        .expect(202);
      await http()
        .post('/api/v1/customers/auth/password/forgot')
        .send({ email: 'ana.torres@correo.pe' })
        .expect(202);
      expect(sentEmails.slice(before).map((m) => [m.to, m.subject])).toEqual([
        ['ana.torres@correo.pe', 'Restablece tu contraseña'],
      ]);
      const token = linkToken(sentEmails.at(-1)!);
      await http()
        .post('/api/v1/customers/auth/password/reset')
        .send({ token, newPassword: 'nueva clave segura' })
        .expect(204);
      await http()
        .post('/api/v1/customers/auth/password/reset')
        .send({ token, newPassword: 'otra clave segura' })
        .expect(422);
      expect(await prisma().customerRefreshToken.count({ where: { customerId, revokedAt: null } })).toBe(0);
      await login().expect(401);
      const fresh = await login('nueva clave segura').expect(200);
      ({ accessToken } = fresh.body);
      cookies = cookiesFrom(fresh);
    });

    it('cambia la contraseña autenticado y cierra sesión (idempotente)', async () => {
      const changed = await http()
        .post('/api/v1/customers/me/password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: 'nueva clave segura', newPassword: PASSWORD })
        .expect(200);
      cookies = cookiesFrom(changed);
      expect(await prisma().customerRefreshToken.count({ where: { customerId, revokedAt: null } })).toBe(1);

      const logout = await http()
        .post('/api/v1/customers/auth/logout')
        .set('Cookie', cookieHeader(cookies))
        .set('X-CSRF-Token', cookies.shop_csrf!)
        .expect(204);
      expect(cookiesFrom(logout)).toEqual({ shop_refresh: '', shop_csrf: '' });
      expect(await prisma().customerRefreshToken.count({ where: { customerId, revokedAt: null } })).toBe(0);
      await http()
        .post('/api/v1/customers/auth/logout')
        .set('Cookie', cookieHeader(cookies))
        .set('X-CSRF-Token', cookies.shop_csrf!)
        .expect(204);
    });
  });

  describe('contenido: textos legales, páginas, banners, menús y datos de la tienda', () => {
    const prisma = () => app.get(PrismaService);
    const BASE = '/api/v1/backoffice/content';
    let writer: string;
    let publisher: string;
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });

    beforeAll(async () => {
      writer = await issuer.sign({ permissions: ['ecommerce:content.write'] });
      publisher = await issuer.sign({ permissions: ['ecommerce:content.write', 'ecommerce:legal.publish'] });
    });

    it('exige el JWT del personal y los permisos de contenido', async () => {
      await http().get(`${BASE}/legal-documents`).expect(401);
      const outsider = await issuer.sign({ permissions: ['ecommerce:catalog.write'] });
      await http().get(`${BASE}/legal-documents`).set(as(outsider)).expect(403);
      const list = await http().get(`${BASE}/legal-documents`).set(as(writer)).expect(200);
      expect(list.body.map((d: { code: string }) => d.code)).toEqual(
        expect.arrayContaining(['terms', 'privacy', 'returns_policy', 'complaints_book_info']),
      );
    });

    it('redacta y publica textos legales inmutables; los consentimientos guardan la versión vigente', async () => {
      await http().get('/api/v1/store/legal/terms').expect(404);
      const draft = await http()
        .post(`${BASE}/legal-documents/terms/versions`)
        .set(as(writer))
        .send({ body: '# Términos v1', effectiveFrom: '2026-01-01T00:00:00Z' })
        .expect(201);
      expect(draft.body).toMatchObject({ versionNumber: 1, publishedAt: null });
      const second = await http()
        .post(`${BASE}/legal-documents/terms/versions`)
        .set(as(writer))
        .send({ body: 'otro' })
        .expect(409);
      expect(second.body.code).toBe('content.legal_draft_exists');

      const v1 = draft.body.id as string;
      await http().post(`${BASE}/legal-documents/terms/versions/${v1}/publish`).set(as(writer)).expect(403);
      const published = await http()
        .post(`${BASE}/legal-documents/terms/versions/${v1}/publish`)
        .set(as(publisher))
        .expect(200);
      // Su vigencia ya había pasado: rige desde la publicación, nunca con efecto retroactivo.
      expect(new Date(published.body.effectiveFrom).getTime()).toBeGreaterThan(
        Date.parse('2026-01-01T00:00:00Z'),
      );
      const edit = await http()
        .patch(`${BASE}/legal-documents/terms/versions/${v1}`)
        .set(as(writer))
        .send({ body: 'cambio' })
        .expect(404);
      expect(edit.body.code).toBe('content.legal_draft_not_found');
      // El trigger de la BD protege la versión publicada aunque alguien salte la aplicación.
      await expect(
        prisma().$executeRaw`UPDATE legal_document_versions SET body = 'manipulado' WHERE id = ${v1}::uuid`,
      ).rejects.toThrow();
      expect((await prisma().legalDocumentVersion.findUniqueOrThrow({ where: { id: v1 } })).body).toBe(
        '# Términos v1',
      );

      const future = new Date(Date.now() + 30 * 86_400_000).toISOString();
      const v2 = await http()
        .post(`${BASE}/legal-documents/terms/versions`)
        .set(as(writer))
        .send({ body: '# Términos v2', summaryOfChanges: 'Nuevos plazos', effectiveFrom: future })
        .expect(201);
      await http()
        .post(`${BASE}/legal-documents/terms/versions/${v2.body.id}/publish`)
        .set(as(publisher))
        .expect(200);

      const current = await http().get('/api/v1/store/legal/terms').expect(200);
      expect(current.body).toMatchObject({
        code: 'terms',
        versionId: v1,
        versionNumber: 1,
        body: '# Términos v1',
        upcoming: { versionNumber: 2, effectiveFrom: future },
      });
      await http().get('/api/v1/store/legal/terms/versions/1').expect(200);
      await http().get('/api/v1/store/legal/terms/versions/2').expect(404);
      const summary = (await http().get(`${BASE}/legal-documents`).set(as(writer)).expect(200)).body.find(
        (d: { code: string }) => d.code === 'terms',
      );
      expect(summary).toMatchObject({
        current: { versionNumber: 1 },
        scheduled: { versionNumber: 2 },
        draft: null,
      });

      const registered = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: 'luis@correo.pe',
          password: 'lluvia en miraflores',
          firstName: 'Luis',
          lastName: 'Quispe',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      const consent = await prisma().consent.findFirstOrThrow({
        where: { customerId: registered.body.customerId, purpose: 'terms' },
      });
      expect(consent.legalDocumentVersionId).toBe(v1);

      const created = await http()
        .post(`${BASE}/legal-documents`)
        .set(as(publisher))
        .send({ code: 'promo_cyber', type: 'promotion_terms', title: 'T&C Cyber' })
        .expect(201);
      expect(created.body).toEqual({ code: 'promo_cyber' });
      await http()
        .post(`${BASE}/legal-documents`)
        .set(as(publisher))
        .send({ code: 'promo_cyber', type: 'promotion_terms', title: 'x' })
        .expect(409);
      const discard = await http()
        .post(`${BASE}/legal-documents/promo_cyber/versions`)
        .set(as(writer))
        .send({ body: 'borrador' })
        .expect(201);
      await http()
        .delete(`${BASE}/legal-documents/promo_cyber/versions/${discard.body.id}`)
        .set(as(writer))
        .expect(204);
      expect(
        (await http().get(`${BASE}/legal-documents/promo_cyber`).set(as(writer)).expect(200)).body.versions,
      ).toEqual([]);
    });

    it('páginas: bloques, publicación, versión y redirección 301 al cambiar el slug', async () => {
      const created = await http()
        .post(`${BASE}/pages`)
        .set(as(writer))
        .send({ slug: 'preguntas', title: 'Preguntas frecuentes' })
        .expect(201);
      const id = created.body.id as string;
      const empty = await http()
        .post(`${BASE}/pages/${id}/publish`)
        .set(as(writer))
        .send({ version: 0 })
        .expect(422);
      expect(empty.body.code).toBe('content.page_empty');
      const invalid = await http()
        .patch(`${BASE}/pages/${id}`)
        .set(as(writer))
        .send({ version: 0, blocks: [{ type: 'video' }] })
        .expect(422);
      expect(invalid.body.code).toBe('content.invalid_block');
      await http()
        .patch(`${BASE}/pages/${id}`)
        .set(as(writer))
        .send({
          version: 0,
          blocks: [
            { type: 'text', markdown: '## Envíos' },
            {
              type: 'faq',
              items: [{ question: '¿Hacen envíos a provincia?', answer: 'Sí, a todo el Perú.' }],
            },
          ],
          seoDescription: 'Respuestas rápidas',
        })
        .expect(200);
      await http().post(`${BASE}/pages/${id}/publish`).set(as(writer)).send({ version: 1 }).expect(200);

      const page = await http().get('/api/v1/store/pages/preguntas').expect(200);
      expect(page.headers['cache-control']).toContain('s-maxage=60');
      expect(page.body).toMatchObject({
        slug: 'preguntas',
        title: 'Preguntas frecuentes',
        seo: { title: 'Preguntas frecuentes', description: 'Respuestas rápidas' },
      });
      expect(page.body.blocks).toHaveLength(2);

      const stale = await http()
        .patch(`${BASE}/pages/${id}`)
        .set(as(writer))
        .send({ version: 1, title: 'x' })
        .expect(409);
      expect(stale.body.code).toBe('content.version_mismatch');
      await http()
        .patch(`${BASE}/pages/${id}`)
        .set(as(writer))
        .send({ version: 2, slug: 'preguntas-frecuentes' })
        .expect(200);
      const moved = await http().get('/api/v1/store/pages/preguntas').expect(301);
      expect(moved.headers.location).toBe('/api/v1/store/pages/preguntas-frecuentes');

      const other = await http()
        .post(`${BASE}/pages`)
        .set(as(writer))
        .send({ slug: 'envios', title: 'Envíos' });
      const taken = await http()
        .patch(`${BASE}/pages/${other.body.id}`)
        .set(as(writer))
        .send({ version: 0, slug: 'preguntas-frecuentes' })
        .expect(409);
      expect(taken.body.code).toBe('content.slug_taken');

      await http().post(`${BASE}/pages/${id}/hide`).set(as(writer)).send({ version: 3 }).expect(200);
      await http().get('/api/v1/store/pages/preguntas-frecuentes').expect(404);
      await http().get('/api/v1/store/pages/preguntas').expect(404);
      const detail = await http().get(`${BASE}/pages/${id}`).set(as(writer)).expect(200);
      expect(detail.body).toMatchObject({ status: 'hidden', version: 4 });
      expect((await http().get(`${BASE}/pages`).set(as(writer)).expect(200)).body).toHaveLength(2);
    });

    it('banners con imagen subida, publicación y vigencia', async () => {
      const image = await http()
        .post(`${BASE}/images`)
        .set(as(writer))
        .attach('file', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), {
          filename: 'cyber.png',
          contentType: 'image/png',
        })
        .expect(201);
      expect(image.body.url).toBe(`/api/v1/files/${image.body.fileId}`);
      await http().get(image.body.url).expect(200);

      const banner = await http()
        .post(`${BASE}/banners`)
        .set(as(writer))
        .send({ placement: 'home_hero', imageUrl: image.body.url, altText: 'Cyber Wow', linkUrl: '/ofertas' })
        .expect(201);
      expect(banner.body.status).toBe('draft');
      expect((await http().get('/api/v1/store/banners?placement=home_hero').expect(200)).body).toEqual([]);
      await http().post(`${BASE}/banners/${banner.body.id}/publish`).set(as(writer)).expect(200);
      expect((await http().get('/api/v1/store/banners?placement=home_hero').expect(200)).body).toEqual([
        {
          id: banner.body.id,
          title: null,
          imageUrl: image.body.url,
          altText: 'Cyber Wow',
          linkUrl: '/ofertas',
        },
      ]);
      const unsafe = await http()
        .put(`${BASE}/banners/${banner.body.id}`)
        .set(as(writer))
        .send({
          placement: 'home_hero',
          imageUrl: image.body.url,
          altText: 'x',
          linkUrl: 'javascript:alert(1)',
        })
        .expect(422);
      expect(unsafe.body.code).toBe('content.invalid_link');
      await http()
        .put(`${BASE}/banners/${banner.body.id}`)
        .set(as(writer))
        .send({
          placement: 'home_hero',
          imageUrl: image.body.url,
          altText: 'Cyber Wow',
          startsAt: '2026-01-01T00:00:00Z',
          endsAt: '2026-01-02T00:00:00Z',
        })
        .expect(200);
      expect((await http().get('/api/v1/store/banners?placement=home_hero').expect(200)).body).toEqual([]);
      await http().get('/api/v1/store/banners').expect(422);
      expect(
        (await http().get(`${BASE}/banners?placement=home_hero`).set(as(writer)).expect(200)).body,
      ).toHaveLength(1);
      await http().delete(`${BASE}/banners/${banner.body.id}`).set(as(writer)).expect(204);
      await http().delete(`${BASE}/banners/${banner.body.id}`).set(as(writer)).expect(404);
    });

    it('menús: árbol con categorías, páginas y enlaces; la tienda omite lo oculto', async () => {
      const visible = await prisma().category.create({
        data: { name: 'Menú polos', slug: 'menu-polos', path: 'menu-polos' },
      });
      const hidden = await prisma().category.create({
        data: { name: 'Menú oculta', slug: 'menu-oculta', path: 'menu-oculta', status: 'hidden' },
      });
      const page = await http()
        .post(`${BASE}/pages`)
        .set(as(writer))
        .send({ slug: 'nosotros', title: 'Nosotros' });
      await http()
        .patch(`${BASE}/pages/${page.body.id}`)
        .set(as(writer))
        .send({ version: 0, blocks: [{ type: 'text', markdown: 'Somos una tienda peruana' }] });
      await http()
        .post(`${BASE}/pages/${page.body.id}/publish`)
        .set(as(writer))
        .send({ version: 1 })
        .expect(200);

      const items = [
        {
          label: 'Ropa',
          children: [
            { label: 'Polos', target: { type: 'category', categoryId: visible.id } },
            { label: 'Oculta', target: { type: 'category', categoryId: hidden.id } },
          ],
        },
        { label: 'Nosotros', target: { type: 'page', pageId: page.body.id } },
        { label: 'Ofertas', target: { type: 'url', url: '/ofertas' } },
      ];
      const saved = await http()
        .put(`${BASE}/menus/header/items`)
        .set(as(writer))
        .send({ items })
        .expect(200);
      expect(saved.body.items.map((i: { label: string }) => i.label)).toEqual([
        'Ropa',
        'Nosotros',
        'Ofertas',
      ]);

      const store = await http().get('/api/v1/store/menus/header').expect(200);
      expect(store.body).toEqual([
        {
          label: 'Ropa',
          target: null,
          children: [{ label: 'Polos', target: { type: 'category', slug: 'menu-polos' }, children: [] }],
        },
        { label: 'Nosotros', target: { type: 'page', slug: 'nosotros' }, children: [] },
        { label: 'Ofertas', target: { type: 'url', url: '/ofertas' }, children: [] },
      ]);

      const missing = await http()
        .put(`${BASE}/menus/header/items`)
        .set(as(writer))
        .send({
          items: [{ label: 'X', target: { type: 'page', pageId: '0193a1b2-c3d4-7e5f-8a6b-00000000dead' } }],
        })
        .expect(422);
      expect(missing.body.code).toBe('content.menu_target_not_found');
      await http()
        .put(`${BASE}/menus/header/items`)
        .set(as(writer))
        .send({ items: [{ label: 'X', target: { type: 'category' } }] })
        .expect(422);
      await http().get('/api/v1/store/menus/no-existe').expect(422);
      await http().get('/api/v1/store/menus/sidebar').expect(404);
      expect((await http().get(`${BASE}/menus/header`).set(as(writer)).expect(200)).body.items).toHaveLength(
        3,
      );
    });

    it('datos de la tienda: la identidad legal exige legal.publish y un RUC válido', async () => {
      const identity = {
        legalName: 'Comercial Andina S.A.C.',
        ruc: '20131312955',
        fiscalAddress: 'Av. Arequipa 123, Lima',
      };
      const denied = await http()
        .put(`${BASE}/settings/legal_identity`)
        .set(as(writer))
        .send({ value: identity })
        .expect(403);
      expect(denied.body.code).toBe('auth.missing_permissions');
      const badRuc = await http()
        .put(`${BASE}/settings/legal_identity`)
        .set(as(publisher))
        .send({ value: { ...identity, ruc: '20131312956' } })
        .expect(422);
      expect(badRuc.body.code).toBe('ruc.invalid_check_digit');
      await http()
        .put(`${BASE}/settings/legal_identity`)
        .set(as(publisher))
        .send({ value: identity })
        .expect(200);
      await http()
        .put(`${BASE}/settings/contact`)
        .set(as(writer))
        .send({ value: { email: 'hola@tienda.pe', whatsapp: '987654321' } })
        .expect(200);
      await http().put(`${BASE}/settings/otra`).set(as(writer)).send({ value: {} }).expect(422);

      const settings = await http().get('/api/v1/store/settings').expect(200);
      expect(settings.body).toEqual({
        legal_identity: identity,
        contact: { email: 'hola@tienda.pe', phone: null, whatsapp: '987654321', hours: null },
      });
      const row = await prisma().storeSetting.findUniqueOrThrow({ where: { key: 'legal_identity' } });
      expect(row.updatedByStaffId).toBe('0193a1b2-c3d4-7e5f-8a6b-0000000000aa');
    });
  });

  describe('integration (eventos del ERP firmados → catálogo)', () => {
    const prisma = () => app.get(PrismaService);

    async function deliver(
      event: object,
      status: number,
      options: { secret?: string; tamper?: boolean } = {},
    ) {
      const body = JSON.stringify(event);
      const headers = await integrationWebhookHeaders({
        id: (event as { eventId: string }).eventId,
        timestamp: Math.floor(Date.now() / 1000),
        body,
        secret: options.secret ?? EVENTS_SECRET,
      });
      return http()
        .post('/api/v1/integration/erp-events')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(options.tamper ? body.replace('Polo', 'Pol0') : body)
        .expect(status);
    }

    it('rechaza envíos sin firma o con firma inválida', async () => {
      const event = productCreated();
      const unsigned = await http()
        .post('/api/v1/integration/erp-events')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify(event))
        .expect(401);
      expect(unsigned.body.detail).toContain('missing_headers');
      await deliver(event, 401, { secret: 'otro-secreto-de-32-caracteres-xxxxxx' });
      await deliver(event, 401, { tamper: true });
      expect(await prisma().product.count({ where: { id: PRODUCT_ID } })).toBe(0);
    });

    it('un precio que llega antes que su producto pide reintento (409) sin registrarse', async () => {
      const early = priceChanged();
      const res = await deliver(early, 409);
      expect(res.body.code).toBe('catalog.variant_not_synced');
      expect(await prisma().processedEvent.count({ where: { eventId: early.eventId } })).toBe(0);
    });

    it('ProductCreated crea la ficha en borrador con variantes y opciones; repetido = duplicate', async () => {
      const created = productCreated();
      expect((await deliver(created, 200)).body).toEqual({
        eventId: created.eventId,
        eventType: 'ProductCreated',
        outcome: 'applied',
      });
      expect((await deliver(created, 200)).body).toEqual({
        eventId: created.eventId,
        eventType: 'ProductCreated',
        outcome: 'duplicate',
      });

      const product = await prisma().product.findUniqueOrThrow({
        where: { id: PRODUCT_ID },
        include: {
          options: { include: { values: true }, orderBy: { position: 'asc' } },
          variants: {
            include: { optionValues: { include: { optionValue: { include: { option: true } } } } },
            orderBy: { position: 'asc' },
          },
        },
      });
      expect(product).toMatchObject({
        title: 'Polo Niño Algodón',
        slug: 'polo-nino-algodon',
        kind: 'variant',
        publicationStatus: 'draft',
        erpStatus: 'active',
        isSellable: true,
        sourceVersion: 0n,
      });
      expect(
        product.options.map((option) => [option.name, option.values.map((v) => v.value).sort()]),
      ).toEqual([
        ['Talla', ['L', 'M']],
        ['Color', ['Rojo']],
      ]);
      expect(product.variants.map((variant) => [variant.id, variant.sku, variant.weightGrams])).toEqual([
        [VARIANT_M, 'POLO-NINO-M', 180],
        [VARIANT_L, 'POLO-NINO-L', 200],
      ]);
      const optionsOfM = Object.fromEntries(
        product.variants[0]!.optionValues.map((link) => [
          link.optionValue.option.name,
          link.optionValue.value,
        ]),
      );
      expect(optionsOfM).toEqual({ Talla: 'M', Color: 'Rojo' });
    });

    it('PriceChanged guarda el precio con IGV; una versión atrasada se ignora', async () => {
      await deliver(priceChanged({ version: 2, priceCents: 4590 }), 200);
      const stale = await deliver(priceChanged({ version: 1, priceCents: 9990 }), 200);
      expect(stale.body.outcome).toBe('stale');

      const price = await prisma().variantPrice.findUniqueOrThrow({
        where: { variantId_priceListCode: { variantId: VARIANT_M, priceListCode: 'DEFAULT' } },
      });
      expect(price).toMatchObject({
        priceCents: 4590n,
        compareAtPriceCents: 5990n,
        currency: 'PEN',
        taxCategory: 'gravado',
        sourceVersion: 2n,
      });
    });

    it('ProductUpdated actualiza lo que es del ERP y respeta lo que es de la tienda; archivar oculta', async () => {
      await prisma().product.update({
        where: { id: PRODUCT_ID },
        data: { title: 'Polo para niño 100% algodón', publicationStatus: 'published' },
      });
      const variants = productUpdated().payload.variants;
      const renamed = productUpdated({
        version: 1,
        name: 'Polo Niño (nuevo nombre ERP)',
        variants: [{ ...variants[0]!, isSellable: false }, variants[1]!],
      });
      await deliver(renamed, 200);
      let product = await prisma().product.findUniqueOrThrow({ where: { id: PRODUCT_ID } });
      expect(product).toMatchObject({
        title: 'Polo para niño 100% algodón',
        publicationStatus: 'published',
        sourceVersion: 1n,
      });
      expect(await prisma().variant.findUniqueOrThrow({ where: { id: VARIANT_M } })).toMatchObject({
        isSellable: false,
      });

      const archived = productUpdated({
        version: 3,
        status: 'archived',
        variants: variants.map((variant) => ({ ...variant, status: 'archived' as const })),
      });
      await deliver(archived, 200);
      // Llega tarde una versión intermedia: se descarta.
      const late = await deliver(productUpdated({ version: 2 }), 200);
      expect(late.body.outcome).toBe('stale');

      product = await prisma().product.findUniqueOrThrow({ where: { id: PRODUCT_ID } });
      expect(product).toMatchObject({
        erpStatus: 'archived',
        publicationStatus: 'hidden',
        isSellable: false,
        sourceVersion: 3n,
      });
    });

    it('rechaza eventos sin consumidor o que no cumplen el contrato (422)', async () => {
      // Un evento que produce la tienda no tiene consumidor aquí.
      const foreign = createIntegrationEvent(
        approvalWithdrawnV1,
        { eventId: nextEventId(), occurredAt: new Date() },
        {
          requestId: nextEventId(),
          documentType: 'ecommerce_promotion',
          documentId: 'promo-1',
          withdrawnBy: { userId: nextEventId(), name: 'Ana' },
          reason: null,
          withdrawnAt: new Date().toISOString(),
        },
      );
      const unsupported = await deliver(foreign, 422);
      expect(unsupported.body.code).toBe('integration.unsupported_event');
      const invalid = await deliver({ ...productCreated(), payload: { productId: 'x' } }, 422);
      expect(invalid.body.code).toBe('integration.invalid_event');
    });

    describe('configuración del ERP (SettingsChanged y CompanyProfileChanged; doc 17 §3.6)', () => {
      const policies = () => app.get<StorePolicies>(STORE_POLICIES);
      const settingsAt = (
        occurredAt: Date,
        changes: { key: string; value: unknown; validFrom: string; validTo?: string | null }[],
      ) =>
        createIntegrationEvent(
          settingsChangedV1,
          { eventId: nextEventId(), occurredAt },
          {
            changes: changes.map((c) => ({
              kind:
                c.key === 'igv_rate' || c.key === 'uit'
                  ? ('tax_parameter' as const)
                  : ('business_policy' as const),
              key: c.key,
              value: c.value as never,
              validFrom: c.validFrom,
              validTo: c.validTo ?? null,
            })),
          },
        );
      const rows = (key: string) =>
        prisma().syncedParameter.findMany({ where: { key }, orderBy: { validFrom: 'asc' } });

      it('reemplaza cada clave por versión, con vigencias inclusivas, e ignora las que no usa', async () => {
        const today = limaDate(new Date());
        const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        const t1 = new Date(Date.now() - 60_000);
        const first = settingsAt(t1, [
          { key: 'igv_rate', value: '0.18', validFrom: '2011-03-01' },
          { key: 'return_window_days', value: 7, validFrom: '2000-01-01', validTo: today },
          { key: 'return_window_days', value: 14, validFrom: tomorrow },
          { key: 'pending_payment_expiry_minutes', value: 45, validFrom: '2000-01-01' },
          { key: 'uit', value: '5500', validFrom: '2026-01-01' },
        ]);
        expect((await deliver(first, 200)).body.outcome).toBe('applied');
        expect((await deliver(first, 200)).body.outcome).toBe('duplicate');
        expect((await rows('return_window_days')).map((r) => [r.value, r.sourceVersion])).toEqual([
          [7, BigInt(t1.getTime())],
          [14, BigInt(t1.getTime())],
        ]);
        expect(await rows('uit')).toEqual([]);
        // El último día de una versión todavía rige (validTo inclusivo); al día siguiente, la nueva.
        expect(await policies().returnWindowDays(new Date())).toBe(7);
        expect(await policies().returnWindowDays(new Date(`${tomorrow}T17:00:00Z`))).toBe(14);
        expect(await policies().paymentWindowMinutes(new Date())).toBe(45);

        // Una foto más vieja no pisa la actual; un valor inválido se rechaza sin tocar nada.
        const older = settingsAt(new Date(t1.getTime() - 60_000), [
          { key: 'return_window_days', value: 60, validFrom: '2000-01-01' },
        ]);
        expect((await deliver(older, 200)).body.outcome).toBe('stale');
        const invalid = await deliver(
          settingsAt(new Date(), [{ key: 'igv_rate', value: '1.18', validFrom: '2030-01-01' }]),
          422,
        );
        expect(invalid.body.code).toBe('settings.invalid_synced_value');
        expect(await rows('igv_rate')).toHaveLength(1);

        // Vuelve a la configuración de la semilla para el resto de las pruebas.
        const restore = settingsAt(new Date(), [
          { key: 'return_window_days', value: 30, validFrom: '2000-01-01' },
          { key: 'pending_payment_expiry_minutes', value: 30, validFrom: '2000-01-01' },
        ]);
        expect((await deliver(restore, 200)).body.outcome).toBe('applied');
        expect(await policies().returnWindowDays(new Date())).toBe(30);
        expect(await policies().paymentWindowMinutes(new Date())).toBe(30);
      });

      it('CompanyProfileChanged fija la identidad legal de la tienda y deja de editarse a mano', async () => {
        const profile = {
          ruc: '20131312955',
          legalName: 'Comercial Andina S.A.C.',
          tradeName: 'Andina',
          fiscalAddress: 'Av. Arequipa 123, Lima',
          email: 'facturas@andina.pe',
          phone: null,
          website: null,
        };
        const company = (version: number, overrides: Partial<typeof profile> = {}) =>
          createIntegrationEvent(
            companyProfileChangedV1,
            { eventId: nextEventId(), occurredAt: new Date() },
            { ...profile, ...overrides, version },
          );
        const invalid = await deliver(company(1, { ruc: '20131312956' }), 422);
        expect(invalid.body.code).toBe('settings.invalid_synced_value');

        const event = company(Date.now());
        expect((await deliver(event, 200)).body.outcome).toBe('applied');
        expect((await deliver(event, 200)).body.outcome).toBe('duplicate');
        expect((await deliver(company(1, { legalName: 'Vieja S.A.C.' }), 200)).body.outcome).toBe('stale');

        const settings = await http().get('/api/v1/store/settings').expect(200);
        expect(settings.body.legal_identity).toEqual({
          legalName: 'Comercial Andina S.A.C.',
          ruc: '20131312955',
          fiscalAddress: 'Av. Arequipa 123, Lima',
        });
        const row = await prisma().storeSetting.findUniqueOrThrow({ where: { key: 'legal_identity' } });
        expect(row.updatedByStaffId).toBeNull();

        const publisher = await issuer.sign({
          permissions: ['ecommerce:content.write', 'ecommerce:legal.publish'],
        });
        const locked = await http()
          .put('/api/v1/backoffice/content/settings/legal_identity')
          .set({ Authorization: `Bearer ${publisher}` })
          .send({ value: settings.body.legal_identity })
          .expect(409);
        expect(locked.body.code).toBe('content.legal_identity_synced');
      });
    });

    it('otro producto con el mismo nombre recibe un slug distinto', async () => {
      const otherId = '0193a1b2-c3d4-7e5f-8a6b-00000000a002';
      const twin = productCreated({
        productId: otherId,
        variants: [
          {
            ...productCreated().payload.variants[0]!,
            variantId: '0193a1b2-c3d4-7e5f-8a6b-00000000b003',
            sku: 'POLO-NINO-M-2',
          },
        ],
      });
      await deliver(twin, 200);
      const product = await prisma().product.findUniqueOrThrow({ where: { id: otherId } });
      expect(product.slug).toBe('polo-nino-algodon-0000a002');
    });

    it('StockUpdated proyecta el disponible online con guarda de versión; variante desconocida = 409', async () => {
      const twinM = '0193a1b2-c3d4-7e5f-8a6b-00000000b003';
      const item = (onlineAvailable: number, version: number) => ({
        variantId: twinM,
        onlineAvailable,
        status: onlineAvailable === 0 ? ('out_of_stock' as const) : ('in_stock' as const),
        version,
      });
      expect((await deliver(stockUpdated([item(40, 3)]), 200)).body.outcome).toBe('applied');
      expect((await deliver(stockUpdated([item(0, 2)]), 200)).body.outcome).toBe('stale');
      expect(
        await prisma().variantAvailability.findUniqueOrThrow({ where: { variantId: twinM } }),
      ).toMatchObject({
        availableQuantity: 40,
        status: 'in_stock',
        sourceVersion: 3n,
      });
      const unknown = '0193a1b2-c3d4-7e5f-8a6b-00000000b0ff';
      const early = stockUpdated([item(7, 4), { ...item(5, 1), variantId: unknown }]);
      const res = await deliver(early, 409);
      expect(res.body).toMatchObject({
        code: 'catalog.variant_not_synced',
        details: { variantIds: [unknown] },
      });
      expect(await prisma().processedEvent.count({ where: { eventId: early.eventId } })).toBe(0);
      expect(
        (await prisma().variantAvailability.findUniqueOrThrow({ where: { variantId: twinM } }))
          .availableQuantity,
      ).toBe(7);
    });

    describe('ficha editable, publicación y tienda', () => {
      const JACKET = '0193a1b2-c3d4-7e5f-8a6b-00000000a010';
      const JACKET_M = '0193a1b2-c3d4-7e5f-8a6b-00000000b010';
      const JACKET_L = '0193a1b2-c3d4-7e5f-8a6b-00000000b011';
      const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
      let writer: string;
      let publisher: string;
      let version: number;
      const ids: Record<string, string> = {};

      const backoffice = (token: string) => ({
        get: (path: string) =>
          http().get(`/api/v1/backoffice/catalog${path}`).set('Authorization', `Bearer ${token}`),
        post: (path: string) =>
          http().post(`/api/v1/backoffice/catalog${path}`).set('Authorization', `Bearer ${token}`),
        patch: (path: string) =>
          http().patch(`/api/v1/backoffice/catalog${path}`).set('Authorization', `Bearer ${token}`),
        put: (path: string) =>
          http().put(`/api/v1/backoffice/catalog${path}`).set('Authorization', `Bearer ${token}`),
        delete: (path: string) =>
          http().delete(`/api/v1/backoffice/catalog${path}`).set('Authorization', `Bearer ${token}`),
      });

      beforeAll(async () => {
        writer = await issuer.sign({ permissions: ['ecommerce:catalog.write'] });
        publisher = await issuer.sign({
          permissions: ['ecommerce:catalog.write', 'ecommerce:catalog.publish'],
        });
        const base = productCreated().payload.variants[0]!;
        await deliver(
          productCreated({
            productId: JACKET,
            name: 'Casaca Impermeable',
            variants: [
              {
                ...base,
                variantId: JACKET_M,
                sku: 'CASACA-M',
                name: 'Casaca M',
                optionValues: { Talla: 'M', Color: 'Azul' },
              },
              {
                ...base,
                variantId: JACKET_L,
                sku: 'CASACA-L',
                name: 'Casaca L',
                optionValues: { Talla: 'L', Color: 'Azul' },
              },
            ],
          }),
          200,
        );
        await deliver(
          priceChanged({ variantId: JACKET_M, priceCents: 15990, compareAtPriceCents: null }),
          200,
        );
        await deliver(
          priceChanged({ variantId: JACKET_L, priceCents: 19990, compareAtPriceCents: 21990 }),
          200,
        );
      });

      it('exige ecommerce:catalog.write para leer y editar, y catalog.publish para publicar', async () => {
        const outsider = await issuer.sign({ permissions: ['erp:users.manage'] });
        await backoffice(outsider).get('/products').expect(403);
        await backoffice(writer).post(`/products/${JACKET}/publish`).send({ version: 0 }).expect(403);
      });

      it('crea marcas y categorías en árbol', async () => {
        ids.brand = (
          await backoffice(writer).post('/brands').send({ name: 'Andes Outdoor' }).expect(201)
        ).body.id;
        await backoffice(writer).post('/brands').send({ name: 'Andes Outdoor' }).expect(409);
        ids.ropa = (
          await backoffice(writer).post('/categories').send({ name: 'Ropa', sortOrder: 1 }).expect(201)
        ).body.id;
        ids.casacas = (
          await backoffice(writer)
            .post('/categories')
            .send({ name: 'Casacas', parentId: ids.ropa })
            .expect(201)
        ).body.id;
        const categories = (await backoffice(writer).get('/categories').expect(200)).body;
        expect(categories).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: ids.casacas, path: 'ropa/casacas', depth: 1, parentId: ids.ropa }),
          ]),
        );
        const unknownParent = await backoffice(writer)
          .post('/categories')
          .send({ name: 'X', parentId: '0193a1b2-c3d4-7e5f-8a6b-0000000000ff' })
          .expect(422);
        expect(unknownParent.body.code).toBe('catalog.unknown_category');
      });

      it('el detalle del backoffice dice qué falta para publicar', async () => {
        const list = await backoffice(writer).get('/products?text=casaca-m&status=draft').expect(200);
        expect(list.body).toMatchObject({
          total: 1,
          items: [{ id: JACKET, title: 'Casaca Impermeable', variantCount: 2 }],
        });

        const detail = (await backoffice(writer).get(`/products/${JACKET}`).expect(200)).body;
        version = detail.version;
        expect(detail).toMatchObject({
          publicationStatus: 'draft',
          missingRequirements: ['image', 'description', 'primary_category'],
          variants: [
            {
              id: JACKET_M,
              sku: 'CASACA-M',
              optionValues: { Talla: 'M', Color: 'Azul' },
              price: { priceCents: 15990, currency: 'PEN' },
            },
            { id: JACKET_L, price: { priceCents: 19990, compareAtPriceCents: 21990 } },
          ],
        });

        const refused = await backoffice(publisher)
          .post(`/products/${JACKET}/publish`)
          .send({ version })
          .expect(422);
        expect(refused.body).toMatchObject({
          code: 'catalog.publish_requirements',
          details: { missing: ['image', 'description', 'primary_category'] },
        });
      });

      it('edita textos, SEO, garantía y categorías con control de versión', async () => {
        const res = await backoffice(writer)
          .patch(`/products/${JACKET}`)
          .send({
            version,
            title: 'Casaca impermeable con capucha',
            description: 'Resiste lluvia ligera. Ideal para Lima en invierno.',
            brandId: ids.brand,
            tags: ['Invierno', 'lluvia'],
            seoTitle: 'Casaca impermeable | Andes Outdoor',
            warrantyMonths: 6,
          })
          .expect(200);
        expect(res.body).toEqual({ id: JACKET, version: version + 1 });
        await backoffice(writer).patch(`/products/${JACKET}`).send({ version, subtitle: 'x' }).expect(409);
        await backoffice(writer)
          .patch(`/products/${JACKET}`)
          .send({ version: version + 1, color: 'rojo' })
          .expect(422);
        version += 1;

        const categories = await backoffice(writer)
          .put(`/products/${JACKET}/categories`)
          .send({ version, primaryCategoryId: ids.casacas, secondaryCategoryIds: [] })
          .expect(200);
        version = categories.body.version;
      });

      it('sube imágenes (archivo público), las ordena y las sirve con caché inmutable', async () => {
        const first = await backoffice(writer)
          .post(`/products/${JACKET}/media`)
          .field('version', String(version))
          .field('altText', 'Casaca azul talla M, vista frontal')
          .field('variantId', JACKET_M)
          .attach('file', PNG, { filename: 'casaca-m.png', contentType: 'image/png' })
          .expect(201);
        expect(first.body.url).toMatch(/^\/api\/v1\/files\//);
        ids.mediaM = first.body.mediaId;
        version = first.body.version;

        const second = await backoffice(writer)
          .post(`/products/${JACKET}/media`)
          .field('version', String(version))
          .field('altText', 'Casaca azul con capucha')
          .attach('file', PNG, { filename: 'casaca.png', contentType: 'image/png' })
          .expect(201);
        ids.mediaMain = second.body.mediaId;
        ids.mainUrl = second.body.url;
        version = second.body.version;

        const pdf = await backoffice(writer)
          .post(`/products/${JACKET}/media`)
          .field('version', String(version))
          .field('altText', 'Ficha técnica')
          .attach('file', Buffer.from('%PDF-1.7'), { filename: 'ficha.pdf', contentType: 'application/pdf' })
          .expect(422);
        expect(pdf.body.code).toBe('file.type_not_allowed');

        const order = await backoffice(writer)
          .put(`/products/${JACKET}/media/order`)
          .send({ version, mediaIds: [ids.mediaMain, ids.mediaM] })
          .expect(200);
        version = order.body.version;

        const image = await http().get(ids.mainUrl!).expect(200);
        expect(image.headers['content-type']).toBe('image/png');
        expect(image.headers['cache-control']).toBe('public, max-age=31536000, immutable');
        expect(image.headers['cross-origin-resource-policy']).toBe('cross-origin');
        expect(Buffer.compare(image.body as Buffer, PNG)).toBe(0);

        const internal = unwrap(
          await app.get(UploadFile).execute({
            originalName: 'factura.png',
            contentType: 'image/png',
            content: PNG,
            classification: 'private',
            uploadedBy: { type: 'system', id: null },
          }),
        );
        await http().get(`/api/v1/files/${internal.id}`).expect(404);
      });

      it('publica cuando cumple las condiciones y la tienda la muestra con precio con IGV', async () => {
        const published = await backoffice(publisher)
          .post(`/products/${JACKET}/publish`)
          .send({ version })
          .expect(200);
        version = published.body.version;

        const page = await http().get('/api/v1/store/products?category=ropa').expect(200);
        expect(page.headers['cache-control']).toContain('s-maxage=60');
        expect(page.body).toEqual({
          page: 1,
          pageSize: 20,
          total: 1,
          sort: 'newest',
          items: [
            {
              id: JACKET,
              title: 'Casaca impermeable con capucha',
              slug: 'casaca-impermeable',
              subtitle: null,
              brand: 'Andes Outdoor',
              image: { url: ids.mainUrl, altText: 'Casaca azul con capucha' },
              price: { minCents: 15990, maxCents: 19990, compareAtPriceCents: null, currency: 'PEN' },
              availability: 'in_stock',
              rating: { count: 0, average: null },
            },
          ],
          facets: {
            brands: [{ slug: 'andes-outdoor', name: 'Andes Outdoor', count: 1 }],
            price: { minCents: 15990, maxCents: 15990 },
            inStockCount: 1,
            onSaleCount: 1,
          },
        });
        await http().get('/api/v1/store/products?category=no-existe').expect(404);
        // La faceta de marcas se cuenta sin su propio filtro: así se puede cambiar de marca.
        const otherBrand = (await http().get('/api/v1/store/products?brand=otra-marca').expect(200)).body;
        expect(otherBrand).toMatchObject({
          total: 0,
          items: [],
          facets: { brands: [{ slug: 'andes-outdoor' }] },
        });
        const byBrand = (
          await http().get('/api/v1/store/products?brand=otra-marca,andes-outdoor&onSale=true')
        ).body;
        expect(byBrand).toMatchObject({ total: 1, items: [{ id: JACKET }] });
        expect((await http().get('/api/v1/store/products?q=lluvia').expect(200)).body.total).toBe(1);
        expect((await http().get('/api/v1/store/products?q=andes').expect(200)).body.total).toBe(1);
        const invalid = await http().get('/api/v1/store/products?minPrice=9000&maxPrice=1000').expect(422);
        expect(invalid.body.code).toBe('catalog.invalid_price_range');
        await http().get('/api/v1/store/products?sort=popular').expect(422);

        const detail = (await http().get('/api/v1/store/products/casaca-impermeable').expect(200)).body;
        expect(detail).toMatchObject({
          breadcrumb: [
            { name: 'Ropa', slug: 'ropa' },
            { name: 'Casacas', slug: 'casacas' },
          ],
          brand: { name: 'Andes Outdoor', slug: 'andes-outdoor' },
          tags: ['invierno', 'lluvia'],
          seo: {
            title: 'Casaca impermeable | Andes Outdoor',
            description: 'Resiste lluvia ligera. Ideal para Lima en invierno.',
          },
          warranty: { months: 6, terms: null },
          options: [
            { name: 'Talla', values: ['M', 'L'] },
            { name: 'Color', values: ['Azul'] },
          ],
          variants: [
            {
              id: JACKET_M,
              sku: 'CASACA-M',
              purchasable: true,
              price: { priceCents: 15990 },
              availability: { status: 'in_stock', remaining: null },
            },
            { id: JACKET_L, purchasable: true, price: { priceCents: 19990, compareAtPriceCents: 21990 } },
          ],
          availability: 'in_stock',
          media: [
            { id: ids.mediaMain, position: 0, variantId: null },
            { id: ids.mediaM, position: 1, variantId: JACKET_M },
          ],
        });
        // El producto del bloque anterior sigue oculto (el ERP lo archivó): no aparece.
        expect((await http().get('/api/v1/store/products').expect(200)).body.total).toBe(1);
      });

      it('una ficha publicada no puede quedar incompleta; cambiar el slug deja una redirección 301', async () => {
        const incomplete = await backoffice(writer)
          .patch(`/products/${JACKET}`)
          .send({ version, description: null })
          .expect(422);
        expect(incomplete.body).toMatchObject({
          code: 'catalog.published_listing_incomplete',
          details: { missing: ['description'] },
        });

        const renamed = await backoffice(writer)
          .patch(`/products/${JACKET}`)
          .send({ version, slug: 'casaca-impermeable-capucha' })
          .expect(200);
        version = renamed.body.version;
        const moved = await http().get('/api/v1/store/products/casaca-impermeable').expect(301);
        expect(moved.headers.location).toBe('/api/v1/store/products/casaca-impermeable-capucha');
        await http().get('/api/v1/store/products/casaca-impermeable-capucha').expect(200);
        await http().get('/api/v1/store/products/no-existe').expect(404);
      });

      it('ocultar la categoría la saca de la navegación; ocultar la ficha la saca de la tienda', async () => {
        await backoffice(writer).patch(`/categories/${ids.ropa}`).send({ status: 'hidden' }).expect(204);
        const visible = (await http().get('/api/v1/store/categories').expect(200)).body as { id: string }[];
        expect(visible.map((category) => category.id)).not.toEqual(expect.arrayContaining([ids.ropa]));
        expect(visible.map((category) => category.id)).not.toContain(ids.casacas);
        await http().get('/api/v1/store/products?category=casacas').expect(404);

        const hidden = await backoffice(publisher)
          .post(`/products/${JACKET}/hide`)
          .send({ version })
          .expect(200);
        version = hidden.body.version;
        await http().get('/api/v1/store/products/casaca-impermeable-capucha').expect(404);
        await http().get('/api/v1/store/products/casaca-impermeable').expect(404);
      });

      it('quitar una imagen borra su archivo', async () => {
        const removed = await backoffice(writer)
          .delete(`/products/${JACKET}/media/${ids.mediaMain}?version=${version}`)
          .expect(200);
        expect(removed.body.version).toBe(version + 1);
        await http().get(ids.mainUrl!).expect(404);
        expect(await prisma().productMedia.count({ where: { productId: JACKET } })).toBe(1);
      });
    });
  });

  describe('carrito: invitado, cliente, fusión y purga', () => {
    const prisma = () => app.get(PrismaService);
    const MUG = '0193a1b2-c3d4-7e5f-8a6b-00000000c001';
    const MUG_BLUE = '0193a1b2-c3d4-7e5f-8a6b-00000000d001';
    const MUG_RED = '0193a1b2-c3d4-7e5f-8a6b-00000000d002';
    const BOOK = '0193a1b2-c3d4-7e5f-8a6b-00000000c002';
    const BOOK_V = '0193a1b2-c3d4-7e5f-8a6b-00000000d003';
    let guestToken: string;
    let customerToken: string;

    async function deliver(event: { eventId: string }) {
      const body = JSON.stringify(event);
      const headers = await integrationWebhookHeaders({
        id: event.eventId,
        timestamp: Math.floor(Date.now() / 1000),
        body,
        secret: EVENTS_SECRET,
      });
      await http()
        .post('/api/v1/integration/erp-events')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(200);
    }

    const cart = (token?: string) => {
      const withToken = (req: request.Test) => (token === undefined ? req : req.set('X-Cart-Token', token));
      return {
        get: () => withToken(http().get('/api/v1/store/cart')),
        add: (variantId: string, quantity: number) =>
          withToken(http().post('/api/v1/store/cart/items')).send({ variantId, quantity }),
        patch: (lineId: string, quantity: number) =>
          withToken(http().patch(`/api/v1/store/cart/lines/${lineId}`)).send({ quantity }),
        post: (path: string) => withToken(http().post(`/api/v1/store/cart${path}`)),
        delete: (path = '') => withToken(http().delete(`/api/v1/store/cart${path}`)),
      };
    };
    const asCustomer = (req: request.Test) => req.set('Authorization', `Bearer ${customerToken}`);

    beforeAll(async () => {
      const base = productCreated().payload.variants[0]!;
      await deliver(
        productCreated({
          productId: MUG,
          name: 'Taza de cerámica',
          variants: [
            {
              ...base,
              variantId: MUG_BLUE,
              sku: 'TAZA-AZUL',
              name: 'Taza azul',
              optionValues: { Color: 'Azul' },
            },
            {
              ...base,
              variantId: MUG_RED,
              sku: 'TAZA-ROJA',
              name: 'Taza roja',
              optionValues: { Color: 'Rojo' },
            },
          ],
        }),
      );
      await deliver(
        productCreated({
          productId: BOOK,
          name: 'Libro de cocina peruana',
          kind: 'simple',
          variants: [
            {
              ...base,
              variantId: BOOK_V,
              sku: 'LIBRO-COCINA',
              name: 'Libro',
              optionValues: {},
              taxCategory: 'exonerado',
            },
          ],
        }),
      );
      await deliver(priceChanged({ variantId: MUG_BLUE, priceCents: 2950, compareAtPriceCents: null }));
      await deliver(priceChanged({ variantId: MUG_RED, priceCents: 2950, compareAtPriceCents: null }));
      await deliver(
        priceChanged({
          variantId: BOOK_V,
          priceCents: 8000,
          compareAtPriceCents: null,
          taxCategory: 'exonerado',
        }),
      );
      // La publicación tiene su propia prueba: aquí se publica directo.
      await prisma().product.updateMany({
        where: { id: { in: [MUG, BOOK] } },
        data: { publicationStatus: 'published' },
      });
      await prisma().variant.update({ where: { id: MUG_RED }, data: { maxPerOrder: 3 } });

      const registered = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: 'rosa.quispe@correo.pe',
          password: 'cafe con leche en barranco',
          firstName: 'Rosa',
          lastName: 'Quispe',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      customerToken = registered.body.accessToken;
    });

    it('la tienda busca sin tildes, con prefijos, errores de tipeo y SKU; ordena y deja los agotados al final', async () => {
      const store = async (query: string) =>
        (await http().get(`/api/v1/store/products?${query}`).expect(200)).body;
      const ids = (body: { items: { id: string }[] }) => body.items.map((item) => item.id);

      expect(ids(await store('q=ceramica'))).toEqual([MUG]);
      expect(ids(await store('q=cer'))).toEqual([MUG]);
      expect(ids(await store('q=Cocina%20PERUANA'))).toEqual([BOOK]);
      expect(ids(await store('q=cocna'))).toEqual([BOOK]);
      expect(ids(await store('q=taza-roja'))).toEqual([MUG]);
      expect(await store('q=mochila')).toMatchObject({ total: 0, items: [], sort: 'relevance' });
      expect(ids(await store('sort=price_asc'))).toEqual([MUG, BOOK]);
      expect(ids(await store('sort=price_desc'))).toEqual([BOOK, MUG]);
      expect(ids(await store('sort=name'))).toEqual([BOOK, MUG]);
      const expensive = await store('minPrice=5000');
      expect(ids(expensive)).toEqual([BOOK]);
      expect(expensive.facets).toEqual({
        brands: [],
        price: { minCents: 2950, maxCents: 8000 },
        inStockCount: 1,
        onSaleCount: 0,
      });
      expect(await store('onSale=true')).toMatchObject({ total: 0, facets: { onSaleCount: 0 } });
      expect(await store('page=2&pageSize=1&sort=price_asc')).toMatchObject({
        total: 2,
        items: [{ id: BOOK }],
      });

      // Stock del ERP (StockUpdated): la roja agotada y la azul con pocas unidades.
      await prisma().variantAvailability.createMany({
        data: [
          { variantId: MUG_RED, availableQuantity: 0, status: 'out_of_stock' },
          { variantId: MUG_BLUE, availableQuantity: 2, status: 'low_stock' },
        ],
      });
      const low = (await http().get('/api/v1/store/products/taza-de-ceramica').expect(200)).body;
      expect(low).toMatchObject({
        availability: 'low_stock',
        price: { minCents: 2950, maxCents: 2950 },
        variants: [
          { id: MUG_BLUE, purchasable: true, availability: { status: 'low_stock', remaining: 2 } },
          { id: MUG_RED, purchasable: false, availability: { status: 'out_of_stock', remaining: null } },
        ],
      });
      await prisma().variantAvailability.update({
        where: { variantId: MUG_BLUE },
        data: { availableQuantity: 0, status: 'out_of_stock' },
      });
      const sorted = await store('sort=price_asc');
      expect(ids(sorted)).toEqual([BOOK, MUG]);
      expect(sorted.items[1]).toMatchObject({ availability: 'out_of_stock', price: { minCents: 2950 } });
      expect(await store('inStock=true')).toMatchObject({
        total: 1,
        items: [{ id: BOOK }],
        facets: { inStockCount: 1 },
      });
      await prisma().variantAvailability.deleteMany({ where: { variantId: { in: [MUG_BLUE, MUG_RED] } } });
    });

    it('sin carrito responde vacío; el primer producto crea el carrito del invitado con su token', async () => {
      const empty = await cart().get().expect(200);
      expect(empty.headers['cache-control']).toBe('no-store');
      expect(empty.body).toMatchObject({
        id: null,
        lines: [],
        checkoutReady: false,
        igvRateBasisPoints: 1800,
      });

      const created = await cart('token-inventado').add(MUG_BLUE, 2).expect(200);
      guestToken = created.body.cartToken;
      expect(guestToken).toMatch(/^[\w-]{43}$/);
      expect(created.body.cart).toMatchObject({
        id: expect.stringMatching(UUID_PATTERN),
        lines: [
          {
            variantId: MUG_BLUE,
            sku: 'TAZA-AZUL',
            title: 'Taza de cerámica',
            slug: 'taza-de-ceramica',
            options: [{ name: 'Color', value: 'Azul' }],
            quantity: 2,
            unitPriceCents: 2950,
            lineTotalCents: 5900,
            taxCategory: 'gravado',
            issues: [],
          },
        ],
        totals: { itemCount: 2, subtotalCents: 5900, totalCents: 5900, taxableCents: 5000, igvCents: 900 },
        checkoutReady: true,
      });
      // En la BD solo queda el hash del token.
      const row = await prisma().cart.findUniqueOrThrow({ where: { id: created.body.cart.id } });
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.tokenHash).not.toBe(guestToken);
      expect(row.customerId).toBeNull();

      const again = await cart(guestToken).add(MUG_BLUE, 1).expect(200);
      expect(again.body.cartToken).toBeNull();
      expect(again.body.cart.lines[0].quantity).toBe(3);

      const book = await cart(guestToken).add(BOOK_V, 1).expect(200);
      expect(book.body.cart.totals).toMatchObject({
        itemCount: 4,
        subtotalCents: 16850,
        taxableCents: 7500,
        igvCents: 1350,
        exoneratedCents: 8000,
      });
    });

    it('valida la cantidad, la disponibilidad y el cuerpo', async () => {
      const tooMany = await cart(guestToken).add(MUG_RED, 4).expect(422);
      expect(tooMany.body).toMatchObject({ code: 'cart.quantity_above_max', details: { max: 3 } });
      const unknown = await cart(guestToken).add('0193a1b2-c3d4-7e5f-8a6b-00000000dfff', 1).expect(422);
      expect(unknown.body.code).toBe('cart.variant_unavailable');
      await cart(guestToken).add(MUG_RED, 0).expect(422);
      await cart(guestToken).add('no-es-uuid', 1).expect(422);
      await cart(guestToken).patch('no-es-uuid', 1).expect(422);
      const missing = await cart(guestToken).patch('0193a1b2-c3d4-7e5f-8a6b-00000000dfff', 1).expect(404);
      expect(missing.body.code).toBe('cart.line_not_found');
    });

    it('cambia cantidades, guarda para después, devuelve y quita', async () => {
      const current = (await cart(guestToken).get().expect(200)).body;
      const mugLine = current.lines.find((line: { variantId: string }) => line.variantId === MUG_BLUE).id;
      const bookLine = current.lines.find((line: { variantId: string }) => line.variantId === BOOK_V).id;

      expect((await cart(guestToken).patch(mugLine, 1).expect(200)).body.cart.lines[0].quantity).toBe(1);
      const saved = await cart(guestToken).post(`/lines/${bookLine}/save-for-later`).expect(200);
      expect(saved.body.cart.lines).toHaveLength(1);
      expect(saved.body.cart.savedForLater).toEqual([expect.objectContaining({ variantId: BOOK_V })]);
      expect(saved.body.cart.totals.subtotalCents).toBe(2950);

      const back = await cart(guestToken).post(`/lines/${bookLine}/move-to-cart`).expect(200);
      expect(back.body.cart.savedForLater).toEqual([]);
      const removed = await cart(guestToken).delete(`/lines/${bookLine}`).expect(200);
      expect(removed.body.cart.lines.map((line: { variantId: string }) => line.variantId)).toEqual([
        MUG_BLUE,
      ]);
    });

    it('avisa si el precio cambió o el producto dejó de venderse', async () => {
      await deliver(
        priceChanged({ variantId: MUG_BLUE, priceCents: 2500, compareAtPriceCents: 2950, version: 2 }),
      );
      const changed = (await cart(guestToken).get().expect(200)).body;
      expect(changed.lines[0]).toMatchObject({
        unitPriceCents: 2500,
        compareAtPriceCents: 2950,
        issues: [{ code: 'price_changed', previousCents: 2950, currentCents: 2500 }],
      });
      expect(changed.checkoutReady).toBe(true);

      await prisma().product.update({ where: { id: MUG }, data: { publicationStatus: 'hidden' } });
      const hidden = (await cart(guestToken).get().expect(200)).body;
      expect(hidden.lines[0]).toMatchObject({ unitPriceCents: null, issues: [{ code: 'unavailable' }] });
      expect(hidden.totals.subtotalCents).toBe(0);
      expect(hidden.checkoutReady).toBe(false);
      expect((await cart(guestToken).add(MUG_BLUE, 1).expect(422)).body.code).toBe(
        'cart.variant_unavailable',
      );
      await prisma().product.update({ where: { id: MUG }, data: { publicationStatus: 'published' } });
    });

    it('el cliente usa su JWT; al iniciar sesión fusiona el carrito del invitado', async () => {
      await asCustomer(cart().get()).set('Authorization', 'Bearer no-es-un-jwt').expect(401);
      const own = await asCustomer(cart().add(MUG_RED, 2)).expect(200);
      expect(own.body.cartToken).toBeNull();
      await cart(guestToken).add(MUG_RED, 2).expect(200);

      await cart(guestToken).post('/merge').expect(401);
      expect((await asCustomer(cart().post('/merge')).expect(422)).body.code).toBe('cart.missing_token');

      const merged = await asCustomer(cart(guestToken).post('/merge')).expect(200);
      expect(merged.body.merge).toEqual({ cappedVariantIds: [MUG_RED], skippedVariantIds: [] });
      expect(
        merged.body.cart.lines.map((line: { variantId: string; quantity: number }) => [
          line.variantId,
          line.quantity,
        ]),
      ).toEqual([
        [MUG_RED, 3],
        [MUG_BLUE, 1],
      ]);
      // El carrito del invitado quedó fusionado: su token ya no trae nada y repetir no duplica.
      expect((await cart(guestToken).get().expect(200)).body.id).toBeNull();
      const repeated = await asCustomer(cart(guestToken).post('/merge')).expect(200);
      expect(repeated.body.cart.lines).toHaveLength(2);
      // Con JWT, el token del invitado se ignora en el resto de endpoints.
      expect((await asCustomer(cart('otro').get()).expect(200)).body.id).toBe(own.body.cart.id);

      const cleared = await asCustomer(cart().delete()).expect(200);
      expect(cleared.body.cart.lines).toEqual([]);
    });

    it('la purga del Cron borra los carritos de invitados sin actividad hace más de 30 días', async () => {
      const stale = await cart().add(BOOK_V, 1).expect(200);
      await prisma().cart.update({
        where: { id: stale.body.cart.id },
        data: { lastActivityAt: new Date(Date.now() - 31 * 86_400_000) },
      });
      // Vencido: ya no se muestra aunque siga en la BD.
      expect((await cart(stale.body.cartToken).get().expect(200)).body.id).toBeNull();

      await http().get('/api/v1/internal/carts/purge').expect(401);
      await http()
        .get('/api/v1/internal/carts/purge')
        .set('Authorization', 'Bearer otro-token-cualquiera')
        .expect(401);
      const purged = await http()
        .get('/api/v1/internal/carts/purge')
        .set('Authorization', `Bearer ${CRON_SECRET}`)
        .expect(200);
      expect(purged.body).toEqual({ deleted: 1 });
      expect(await prisma().cart.count({ where: { id: stale.body.cart.id } })).toBe(0);
      // El carrito fusionado del invitado sigue (tiene actividad reciente).
      expect(await prisma().cart.count({ where: { status: 'merged' } })).toBe(1);
    });

    describe('promociones y cupones', () => {
      const BASE = '/api/v1/backoffice/promotions';
      const DAY = 86_400_000;
      let writer: string;
      let termsVersionId: string;
      const as = (token: string) => ({ Authorization: `Bearer ${token}` });
      const window = () => ({
        startsAt: new Date(Date.now() - DAY).toISOString(),
        endsAt: new Date(Date.now() + 30 * DAY).toISOString(),
      });

      beforeAll(async () => {
        writer = await issuer.sign({ permissions: ['ecommerce:promotions.write'] });
        // Categoría con subcategoría: el filtro por «menaje» alcanza a las tazas.
        const menaje = await prisma().category.create({
          data: { name: 'Menaje', slug: 'menaje-promo', path: 'menaje-promo' },
        });
        const tazas = await prisma().category.create({
          data: {
            name: 'Tazas',
            slug: 'tazas-promo',
            path: 'menaje-promo/tazas-promo',
            depth: 1,
            parentId: menaje.id,
          },
        });
        await prisma().product.update({ where: { id: MUG }, data: { primaryCategoryId: tazas.id } });
        // T&C publicados (los publica la prueba de contenido).
        const terms = await prisma().legalDocumentVersion.findFirstOrThrow({
          where: { publishedAt: { not: null } },
        });
        termsVersionId = terms.id;
        // Estas pruebas no tratan la aprobación: el ERP «quita» la política de la semilla (≥ 30 %).
        expect((await deliverFromErp(promotionPolicies(1, null), 200)).body.outcome).toBe('applied');
      });

      it('el backoffice exige el permiso, valida la definición y administra el ciclo de vida', async () => {
        await http().get(BASE).expect(401);
        const outsider = await issuer.sign({ permissions: ['ecommerce:catalog.write'] });
        await http().get(BASE).set(as(outsider)).expect(403);

        const coupon = {
          code: 'verano-10',
          name: 'Verano 10 %',
          publicName: '10 % en tu compra',
          promotionClass: 'order',
          trigger: 'coupon',
          ...window(),
          action: { type: 'percentage_off_order', percent: 10 },
        };
        const invalid = await http()
          .post(BASE)
          .set(as(writer))
          .send({ ...coupon, action: { type: 'percentage_off_order', percent: 150 } })
          .expect(422);
        expect(invalid.body.code).toBe('promotions.invalid_action');
        await http()
          .post(BASE)
          .set(as(writer))
          .send({ ...coupon, action: undefined })
          .expect(422);

        const created = await http().post(BASE).set(as(writer)).send(coupon).expect(201);
        expect(created.body).toEqual({
          id: expect.stringMatching(UUID_PATTERN),
          version: 0,
          status: 'draft',
        });
        const taken = await http().post(BASE).set(as(writer)).send(coupon).expect(409);
        expect(taken.body.code).toBe('promotions.code_taken');

        const code = await http()
          .post(`${BASE}/${created.body.id}/coupon-codes`)
          .set(as(writer))
          .send({ code: 'verano 10' })
          .expect(201);
        expect(code.body.code).toBe('VERANO10');
        await http()
          .post(`${BASE}/${created.body.id}/coupon-codes`)
          .set(as(writer))
          .send({ code: 'VERANO10' })
          .expect(409);

        const activated = await http()
          .post(`${BASE}/${created.body.id}/activate`)
          .set(as(writer))
          .send({ version: 0 })
          .expect(200);
        expect(activated.body.version).toBe(1);
        const stale = await http()
          .post(`${BASE}/${created.body.id}/pause`)
          .set(as(writer))
          .send({ version: 0 })
          .expect(409);
        expect(stale.body.code).toBe('promotions.version_mismatch');
        const locked = await http()
          .put(`${BASE}/${created.body.id}`)
          .set(as(writer))
          .send({ ...coupon, version: 1 })
          .expect(409);
        expect(locked.body.code).toBe('promotions.not_editable');

        // 3x2 automático en toda la categoría «menaje» (incluye las tazas).
        const bundle = {
          code: 'TAZAS-3X2',
          name: '3x2 en menaje',
          publicName: '3x2 en tazas',
          promotionClass: 'product',
          trigger: 'automatic',
          ...window(),
          action: { type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 },
          targets: [
            {
              kind: 'category',
              refId: (await prisma().category.findUniqueOrThrow({ where: { slug: 'menaje-promo' } })).id,
            },
          ],
        };
        const auto = await http().post(BASE).set(as(writer)).send(bundle).expect(201);
        const missing = await http()
          .post(`${BASE}/${auto.body.id}/activate`)
          .set(as(writer))
          .send({ version: 0 })
          .expect(422);
        expect(missing.body.code).toBe('promotions.activation_requirements');
        expect(missing.body.details).toEqual({ missing: ['terms'] });
        const badTerms = await http()
          .put(`${BASE}/${auto.body.id}`)
          .set(as(writer))
          .send({ ...bundle, termsVersionId: '0193a1b2-c3d4-7e5f-8a6b-0000000000ff', version: 0 })
          .expect(422);
        expect(badTerms.body.code).toBe('promotions.terms_not_found');
        await http()
          .put(`${BASE}/${auto.body.id}`)
          .set(as(writer))
          .send({ ...bundle, termsVersionId, version: 0 })
          .expect(200);
        await http()
          .post(`${BASE}/${auto.body.id}/activate`)
          .set(as(writer))
          .send({ version: 1 })
          .expect(200);

        const list = await http().get(BASE).query({ text: 'tazas' }).set(as(writer)).expect(200);
        expect(list.body).toMatchObject({
          total: 1,
          page: 1,
          items: [{ code: 'TAZAS-3X2', status: 'active' }],
        });
        const detail = await http().get(`${BASE}/${created.body.id}`).set(as(writer)).expect(200);
        expect(detail.body).toMatchObject({
          code: 'VERANO-10',
          effectiveStatus: 'active',
          action: { type: 'percentage_off_order', percent: 10 },
          couponCodes: [{ code: 'VERANO10', kind: 'generic', isActive: true }],
        });
        await http().get(`${BASE}/0193a1b2-c3d4-7e5f-8a6b-0000000000ff`).set(as(writer)).expect(404);
      });

      it('la tienda anuncia las automáticas vigentes y muestra la ficha con sus T&C (DL 1044)', async () => {
        const terms = await prisma().legalDocumentVersion.findUniqueOrThrow({
          where: { id: termsVersionId },
          include: { legalDocument: true },
        });
        const list = await http().get('/api/v1/store/promotions').expect(200);
        expect(list.headers['cache-control']).toContain('s-maxage=60');
        // Solo la automática: la de cupón no se anuncia (no hay código que mostrar).
        expect(list.body.map((p: { name: string }) => p.name)).toEqual(['3x2 en tazas']);
        const [bundle] = list.body;
        expect(bundle).toMatchObject({
          id: expect.stringMatching(UUID_PATTERN),
          name: '3x2 en tazas',
          benefit: '3x2',
          status: 'active',
          trigger: 'automatic',
          appliesToSelectedProducts: true,
          terms: {
            documentCode: terms.legalDocument.code,
            title: terms.legalDocument.title,
            versionNumber: terms.versionNumber,
          },
        });
        expect(bundle).not.toHaveProperty('code');
        expect(bundle).not.toHaveProperty('budgetCents');

        const detail = await http().get(`/api/v1/store/promotions/${bundle.id}`).expect(200);
        expect(detail.body).toEqual(bundle);
        // La de cupón tiene ficha (se enlaza desde el carrito) pero sin sus códigos.
        const coupon = await prisma().promotion.findUniqueOrThrow({ where: { code: 'VERANO-10' } });
        const couponDetail = await http().get(`/api/v1/store/promotions/${coupon.id}`).expect(200);
        expect(couponDetail.body).toMatchObject({
          name: '10 % en tu compra',
          benefit: '10 % de descuento en tu pedido',
          trigger: 'coupon',
          terms: null,
        });
        expect(JSON.stringify(couponDetail.body)).not.toContain('VERANO10');

        // Un borrador nunca se publicó: no tiene ficha.
        const draft = await http()
          .post(BASE)
          .set(as(writer))
          .send({
            code: 'BORRADOR-TIENDA',
            name: 'Borrador',
            publicName: 'Borrador',
            promotionClass: 'order',
            trigger: 'automatic',
            ...window(),
            action: { type: 'percentage_off_order', percent: 5 },
          })
          .expect(201);
        const hidden = await http().get(`/api/v1/store/promotions/${draft.body.id}`).expect(404);
        expect(hidden.body.code).toBe('promotions.not_found');
        await http().get('/api/v1/store/promotions/no-es-uuid').expect(422);
      });

      it('el carrito aplica la automática y el cupón, prorratea y desglosa el IGV de lo que se paga', async () => {
        // (La taza azul quedó rebajada con precio tachado en otra prueba: no entra en promociones.)
        const created = await cart().add(MUG_RED, 3).expect(200);
        const token = created.body.cartToken as string;
        // 3 tazas de S/ 29.50: una gratis, repartida entre las tres.
        expect(created.body.cart.promotions).toEqual([
          expect.objectContaining({ name: '3x2 en tazas', couponCode: null, discountCents: 2950 }),
        ]);
        expect(created.body.cart.lines[0]).toMatchObject({
          lineTotalCents: 8850,
          discountCents: 2950,
          netTotalCents: 5900,
          discounts: [expect.objectContaining({ name: '3x2 en tazas', amountCents: 2950 })],
        });
        expect(created.body.cart.totals).toMatchObject({
          subtotalCents: 8850,
          discountCents: 2950,
          totalCents: 5900,
          taxableCents: 5000,
          igvCents: 900,
        });

        await cart(token).add(BOOK_V, 1).expect(200);
        const unknown = await cart(token).post('/coupons').send({ code: 'NOEXISTE' }).expect(422);
        expect(unknown.body).toMatchObject({
          code: 'promotions.code_not_found',
          detail: 'El código no existe',
        });
        // El 3x2 no combina con cupones de pedido: el 10 % va solo sobre el libro.
        const applied = await cart(token).post('/coupons').send({ code: 'verano10' }).expect(200);
        expect(applied.body.cart.coupons).toEqual([
          { code: 'VERANO10', status: 'applied', reason: null, message: null, details: null },
        ]);
        expect(applied.body.cart.totals).toMatchObject({
          subtotalCents: 16850,
          discountCents: 3750,
          totalCents: 13100,
          exoneratedCents: 7200,
        });
        const row = await prisma().cart.findUniqueOrThrow({
          where: { id: applied.body.cart.id },
          include: { coupons: true },
        });
        expect(row.coupons.map((c) => c.code)).toEqual(['VERANO10']);

        const removed = await cart(token).delete('/coupons/verano10').expect(200);
        expect(removed.body.cart.coupons).toEqual([]);
        expect(removed.body.cart.totals.discountCents).toBe(2950);
        await cart(token).delete('/coupons/VERANO10').expect(404);

        // Un código desactivado ya no se acepta.
        const promotion = await prisma().promotion.findUniqueOrThrow({
          where: { code: 'VERANO-10' },
          include: { coupons: { include: { codes: true } } },
        });
        const codeId = promotion.coupons[0]!.codes[0]!.id;
        await http()
          .patch(`${BASE}/${promotion.id}/coupon-codes/${codeId}`)
          .set(as(writer))
          .send({ isActive: false })
          .expect(204);
        const inactive = await cart(token).post('/coupons').send({ code: 'VERANO10' }).expect(422);
        expect(inactive.body.code).toBe('promotions.inactive');

        // Pausar la automática la quita del recálculo.
        const auto = await prisma().promotion.findUniqueOrThrow({ where: { code: 'TAZAS-3X2' } });
        await http()
          .post(`${BASE}/${auto.id}/pause`)
          .set(as(writer))
          .send({ version: auto.version })
          .expect(200);
        const paused = await cart(token).get().expect(200);
        expect(paused.body.totals.discountCents).toBe(0);
      });

      it('guarda y relee la definición completa; editar reemplaza condiciones, filtros y elegibilidad', async () => {
        const rosa = await prisma().customer.findFirstOrThrow({ where: { email: 'rosa.quispe@correo.pe' } });
        const full = {
          code: 'escalonada-navidad',
          name: 'Navidad escalonada',
          publicName: 'Hasta S/ 60 de descuento',
          description: 'Más compras, más ahorras',
          promotionClass: 'order',
          trigger: 'coupon',
          priority: 7,
          ...window(),
          exclusive: true,
          stopFurtherRules: true,
          usageLimitTotal: 500,
          usageLimitPerCustomer: 2,
          maxDiscountCents: 6000,
          budgetCents: 300000,
          minimumUnitsAvailable: 50,
          excludeDiscountedItems: false,
          conditionLogic: 'any',
          conditions: [
            { type: 'min_subtotal', amountCents: 10000 },
            { type: 'min_quantity', quantity: 3 },
          ],
          action: {
            type: 'tiered_order',
            tiers: [
              { minSubtotalCents: 10000, amountCents: 2000 },
              { minSubtotalCents: 30000, amountCents: 6000 },
            ],
          },
          targets: [
            { kind: 'product', refId: MUG },
            { kind: 'variant', refId: BOOK_V, exclude: true },
            { kind: 'tag', refId: 'Navidad' },
          ],
          eligibility: { firstOrderOnly: true, customerIds: [rosa.id] },
        };
        const created = await http().post(BASE).set(as(writer)).send(full).expect(201);
        const detail = await http().get(`${BASE}/${created.body.id}`).set(as(writer)).expect(200);
        expect(detail.body).toMatchObject({
          code: 'ESCALONADA-NAVIDAD',
          status: 'draft',
          effectiveStatus: 'draft',
          description: 'Más compras, más ahorras',
          priority: 7,
          exclusive: true,
          stopFurtherRules: true,
          usageLimitTotal: 500,
          usageLimitPerCustomer: 2,
          maxDiscountCents: 6000,
          budgetCents: 300000,
          minimumUnitsAvailable: 50,
          excludeDiscountedItems: false,
          conditionLogic: 'any',
          conditions: full.conditions,
          action: {
            type: 'tiered_order',
            tiers: [
              { minSubtotalCents: 10000, amountCents: 2000, percent: null },
              { minSubtotalCents: 30000, amountCents: 6000, percent: null },
            ],
          },
          targets: [
            { role: 'apply', kind: 'product', refId: MUG, exclude: false },
            { role: 'apply', kind: 'variant', refId: BOOK_V, exclude: true },
            { role: 'apply', kind: 'tag', refId: 'navidad', exclude: false },
          ],
          eligibility: { requiresAccount: true, firstOrderOnly: true, customerIds: [rosa.id] },
          couponCodes: [],
        });

        // Editar reemplaza los hijos; cambiar el código a uno usado responde 409.
        const taken = await http()
          .put(`${BASE}/${created.body.id}`)
          .set(as(writer))
          .send({ ...full, code: 'VERANO-10', version: 0 })
          .expect(409);
        expect(taken.body.code).toBe('promotions.code_taken');
        const bxgy = {
          ...full,
          promotionClass: 'product',
          exclusive: false,
          stopFurtherRules: false,
          maxApplicationsPerOrder: 1,
          conditions: [],
          action: { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 50 },
          targets: [
            { role: 'buy', kind: 'product', refId: BOOK },
            { role: 'get', kind: 'product', refId: MUG },
          ],
          eligibility: {},
        };
        await http()
          .put(`${BASE}/${created.body.id}`)
          .set(as(writer))
          .send({ ...bxgy, version: 0 })
          .expect(200);
        const edited = await http().get(`${BASE}/${created.body.id}`).set(as(writer)).expect(200);
        expect(edited.body).toMatchObject({
          version: 1,
          maxApplicationsPerOrder: 1,
          conditions: [],
          action: { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 50 },
          targets: [
            { role: 'buy', kind: 'product', refId: BOOK, exclude: false },
            { role: 'get', kind: 'product', refId: MUG, exclude: false },
          ],
          eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [] },
        });

        // Estado que solo existe en la BD: programada → activa.
        await prisma().promotion.update({ where: { id: created.body.id }, data: { status: 'scheduled' } });
        expect((await http().get(`${BASE}/${created.body.id}`).set(as(writer)).expect(200)).body.status).toBe(
          'active',
        );

        await http()
          .post(`${BASE}/${created.body.id}/archive`)
          .set(as(writer))
          .send({ version: 1 })
          .expect(200);
        const archived = await http().get(BASE).query({ status: 'archived' }).set(as(writer)).expect(200);
        expect(archived.body.items.map((p: { code: string }) => p.code)).toEqual(['ESCALONADA-NAVIDAD']);
        const noCodes = await http()
          .post(`${BASE}/${created.body.id}/coupon-codes`)
          .set(as(writer))
          .send({ code: 'NAVIDAD' })
          .expect(409);
        expect(noCodes.body.code).toBe('promotions.archived');
        await http()
          .patch(`${BASE}/${created.body.id}/coupon-codes/0193a1b2-c3d4-7e5f-8a6b-0000000000ff`)
          .set(as(writer))
          .send({ isActive: true })
          .expect(404);
      });

      it('códigos personales y avisos de las automáticas de pedido', async () => {
        const rosa = await prisma().customer.findFirstOrThrow({ where: { email: 'rosa.quispe@correo.pe' } });
        const personal = await http()
          .post(BASE)
          .set(as(writer))
          .send({
            code: 'COMPENSACION-ROSA',
            name: 'Compensación por retraso',
            publicName: 'S/ 15 de compensación',
            promotionClass: 'order',
            trigger: 'coupon',
            ...window(),
            usageLimitPerCustomer: 1,
            action: { type: 'amount_off_order', amountCents: 1500 },
          })
          .expect(201);
        await http()
          .post(`${BASE}/${personal.body.id}/coupon-codes`)
          .set(as(writer))
          .send({ code: 'PERDON-ROSA', customerId: rosa.id, usageLimitPerCode: 1 })
          .expect(201);
        await http()
          .post(`${BASE}/${personal.body.id}/activate`)
          .set(as(writer))
          .send({ version: 0 })
          .expect(200);

        const hint = await http()
          .post(BASE)
          .set(as(writer))
          .send({
            code: 'ENVIO-500',
            name: 'S/ 50 desde S/ 500',
            publicName: 'S/ 50 de descuento',
            promotionClass: 'order',
            trigger: 'automatic',
            combinesWithOrder: true,
            ...window(),
            termsVersionId,
            conditions: [{ type: 'min_subtotal', amountCents: 50000 }],
            action: { type: 'amount_off_order', amountCents: 5000 },
          })
          .expect(201);
        await http()
          .post(`${BASE}/${hint.body.id}/activate`)
          .set(as(writer))
          .send({ version: 0 })
          .expect(200);

        const guestCart = await cart().add(BOOK_V, 1).expect(200);
        const guest = await cart(guestCart.body.cartToken)
          .post('/coupons')
          .send({ code: 'PERDON-ROSA' })
          .expect(422);
        expect(guest.body.code).toBe('promotions.login_required');
        expect(guestCart.body.cart.promotionHints).toEqual([
          expect.objectContaining({ name: 'S/ 50 de descuento', missingCents: 42000 }),
        ]);

        await asCustomer(cart().add(BOOK_V, 1)).expect(200);
        const own = await asCustomer(http().post('/api/v1/store/cart/coupons'))
          .send({ code: 'perdon-rosa' })
          .expect(200);
        expect(own.body.cart.coupons[0]).toMatchObject({ code: 'PERDONROSA', status: 'applied' });
        expect(own.body.cart.promotions).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: 'S/ 15 de compensación', discountCents: 1500 }),
          ]),
        );
      });

      it('aprobación: un descuento alto espera al ERP, el relay se lo envía firmado y la decisión la activa', async () => {
        const STAFF = '0193a1b2-c3d4-7e5f-8a6b-0000000000aa';
        expect((await deliverFromErp(promotionPolicies(2, 30), 200)).body.outcome).toBe('applied');
        expect((await deliverFromErp(promotionPolicies(1, null), 200)).body.outcome).toBe('stale');
        const approver = await issuer.sign({ sub: STAFF, permissions: ['ecommerce:promotions.write'] });

        const definitionOf = (code: string, percent: number) => ({
          code,
          name: `Mega ${percent} %`,
          publicName: `${percent} % en todo`,
          promotionClass: 'order',
          trigger: 'coupon',
          ...window(),
          action: { type: 'percentage_off_order', percent },
        });
        const mega = await http().post(BASE).set(as(approver)).send(definitionOf('MEGA-40', 40)).expect(201);
        const pending = await http()
          .post(`${BASE}/${mega.body.id}/activate`)
          .set(as(approver))
          .send({ version: 0 })
          .expect(200);
        expect(pending.body).toEqual({ id: mega.body.id, version: 1, status: 'pending_approval' });
        const waiting = await http().get(`${BASE}/${mega.body.id}`).set(as(approver)).expect(200);
        expect(waiting.body).toMatchObject({
          status: 'pending_approval',
          effectiveStatus: 'pending_approval',
          approval: { status: 'pending', decidedBy: null },
        });
        const requestId = waiting.body.approval.requestId as string;

        // El relay (Cron) entrega ApprovalRequested al ERP, firmado.
        await http().get('/api/v1/internal/outbox/relay').expect(401);
        erpReceiver.received.length = 0;
        const relayed = await http()
          .get('/api/v1/internal/outbox/relay')
          .set('Authorization', `Bearer ${CRON_SECRET}`)
          .expect(200);
        expect(relayed.body).toMatchObject({ published: relayed.body.claimed, failed: 0 });
        const delivered = [];
        for (const { headers, body } of erpReceiver.received) {
          await expect(
            verifyIntegrationWebhook({
              id: headers['webhook-id'],
              timestamp: headers['webhook-timestamp'],
              signature: headers['webhook-signature'],
              body,
              secrets: [EVENTS_SECRET],
              now: new Date(),
            }),
          ).resolves.toEqual({ ok: true });
          const parsed = parseIntegrationEvent(JSON.parse(body));
          if (parsed.ok) delivered.push(parsed.event);
        }
        expect(delivered).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              eventType: 'ApprovalRequested',
              producer: 'ecommerce',
              payload: expect.objectContaining({
                requestId,
                documentId: mega.body.id,
                documentVersion: 1,
                facts: { amountCents: null, currency: 'PEN', discountPercent: 40 },
              }),
            }),
          ]),
        );
        expect(await prisma().outboxEvent.count({ where: { publishedAt: null } })).toBe(0);

        const decision = (id: string, outcome: 'approved' | 'rejected', comment: string | null) =>
          createIntegrationEvent(
            approvalDecidedV1,
            { eventId: nextEventId(), occurredAt: new Date() },
            {
              requestId: id,
              documentType: 'ecommerce_promotion',
              documentId: mega.body.id,
              documentVersion: 1,
              outcome,
              automatic: false,
              decidedBy: { userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000bb', name: 'Gina Gerente' },
              comment,
              decidedAt: new Date().toISOString(),
            },
          );
        const approved = decision(requestId, 'approved', 'Adelante');
        expect((await deliverFromErp(approved, 200)).body.outcome).toBe('applied');
        expect((await deliverFromErp(decision(requestId, 'approved', null), 200)).body.outcome).toBe('stale');
        const active = await http().get(`${BASE}/${mega.body.id}`).set(as(approver)).expect(200);
        expect(active.body).toMatchObject({
          status: 'active',
          version: 2,
          approval: { requestId, status: 'approved', comment: 'Adelante', decidedBy: 'Gina Gerente' },
        });

        // Retirar la solicitud la cancela en el ERP; una decisión que llega después se ignora.
        const other = await http().post(BASE).set(as(approver)).send(definitionOf('MEGA-50', 50)).expect(201);
        await http()
          .post(`${BASE}/${other.body.id}/activate`)
          .set(as(approver))
          .send({ version: 0 })
          .expect(200);
        const withdrawn = await http()
          .post(`${BASE}/${other.body.id}/approval/withdraw`)
          .set(as(approver))
          .send({ version: 1, reason: 'Mejor el 40 %' })
          .expect(200);
        expect(withdrawn.body).toEqual({ id: other.body.id, version: 2, status: 'draft' });
        const [message] = await prisma().outboxEvent.findMany({
          where: { aggregateId: other.body.id, eventType: 'ApprovalWithdrawn' },
        });
        expect(message!.payload).toMatchObject({ reason: 'Mejor el 40 %', withdrawnBy: { userId: STAFF } });
        const late = decision((message!.payload as { requestId: string }).requestId, 'rejected', 'No');
        expect((await deliverFromErp(late, 200)).body.outcome).toBe('stale');

        // Las pruebas siguientes no tratan la aprobación.
        await deliverFromErp(promotionPolicies(3, null), 200);
      });
    });

    describe('envíos: ubigeos, backoffice, direcciones y cotización en el carrito', () => {
      const SHIPPING = '/api/v1/backoffice/shipping';
      const DAY = 86_400_000;
      const as = (token: string) => ({ Authorization: `Bearer ${token}` });
      const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
      let writer: string;
      let standardId: string;
      let expressId: string;

      beforeAll(async () => {
        writer = await issuer.sign({
          permissions: ['ecommerce:shipping_rates.write', 'ecommerce:promotions.write'],
        });
      });

      it('la tienda arma los selectores encadenados de Ubigeo', async () => {
        const departments = await http().get('/api/v1/store/ubigeos/departments').expect(200);
        expect(departments.headers['cache-control']).toContain('s-maxage=86400');
        // El catálogo completo del INEI viene en la semilla (25 departamentos, 196 provincias).
        expect(departments.body).toHaveLength(25);
        expect(departments.body).toEqual(
          expect.arrayContaining([
            { code: '04', name: 'AREQUIPA' },
            { code: '07', name: 'CALLAO' },
            { code: '15', name: 'LIMA' },
          ]),
        );
        const provinces = await http().get('/api/v1/store/ubigeos/departments/15/provinces').expect(200);
        expect(provinces.body).toHaveLength(10);
        expect(provinces.body).toEqual(expect.arrayContaining([{ code: '1501', name: 'LIMA' }]));
        const districts = await http().get('/api/v1/store/ubigeos/provinces/1501/districts').expect(200);
        expect(districts.body).toEqual(
          expect.arrayContaining([
            { code: '150101', name: 'LIMA' },
            { code: '150122', name: 'MIRAFLORES' },
          ]),
        );
        await http().get('/api/v1/store/ubigeos/provinces/15/districts').expect(422);
      });

      it('el backoffice administra métodos y zonas con tarifas, permiso y versión', async () => {
        await http().get(`${SHIPPING}/methods`).expect(401);
        const outsider = await issuer.sign({ permissions: ['ecommerce:catalog.write'] });
        await http().get(`${SHIPPING}/methods`).set(as(outsider)).expect(403);

        const methods = await http().get(`${SHIPPING}/methods`).set(as(writer)).expect(200);
        const standard = methods.body.find((m: { code: string }) => m.code === 'standard');
        const express = methods.body.find((m: { code: string }) => m.code === 'express');
        expect(standard).toMatchObject({ kind: 'home_delivery', isActive: true, requiresAddress: true });
        expect(express).toMatchObject({ isActive: false, version: 0 });
        standardId = standard.id;
        expressId = express.id;

        // Activar express (la semilla lo deja apagado); el código y el tipo no se cambian.
        const { id: _id, requiresAddress: _r, version: _v, ...definition } = express;
        const activated = await http()
          .put(`${SHIPPING}/methods/${expressId}`)
          .set(as(writer))
          .send({ ...definition, isActive: true, cutoffTime: '23:59', preparationDays: 0, version: 0 })
          .expect(200);
        expect(activated.body).toEqual({ id: expressId, version: 1 });
        const stale = await http()
          .put(`${SHIPPING}/methods/${expressId}`)
          .set(as(writer))
          .send({ ...definition, version: 0 })
          .expect(409);
        expect(stale.body.code).toBe('shipping.version_mismatch');
        const locked = await http()
          .put(`${SHIPPING}/methods/${expressId}`)
          .set(as(writer))
          .send({ ...definition, kind: 'same_day', version: 1 })
          .expect(409);
        expect(locked.body.code).toBe('shipping.method_locked');
        const dup = await http()
          .post(`${SHIPPING}/methods`)
          .set(as(writer))
          .send({ code: 'STANDARD', name: 'Otro', kind: 'home_delivery' })
          .expect(409);
        expect(dup.body.code).toBe('shipping.code_taken');

        const rate = (methodId: string, priceCents: number, transitDaysMax: number) => ({
          methodId,
          priceCents,
          transitDaysMin: 1,
          transitDaysMax,
        });
        const zone = {
          code: 'lima-metro',
          name: 'Lima Metropolitana',
          ubigeoPrefixes: ['1501', '150122'],
          rates: [
            rate(standardId, 1000, 2),
            { ...rate(standardId, 0, 2), type: 'order_value', minOrderCents: 50000 },
            rate(expressId, 2000, 1),
          ],
        };
        const ghost = await http()
          .post(`${SHIPPING}/zones`)
          .set(as(writer))
          .send({ ...zone, rates: [rate('0193a1b2-c3d4-7e5f-8a6b-0000000000ff', 1, 1)] })
          .expect(422);
        expect(ghost.body.code).toBe('shipping.method_not_found');
        const badPrefix = await http()
          .post(`${SHIPPING}/zones`)
          .set(as(writer))
          .send({ ...zone, ubigeoPrefixes: ['99'] })
          .expect(422);
        expect(badPrefix.body.code).toBe('shipping.invalid_prefixes');

        const created = await http().post(`${SHIPPING}/zones`).set(as(writer)).send(zone).expect(201);
        expect(created.body.version).toBe(0);
        const detail = await http().get(`${SHIPPING}/zones/${created.body.id}`).set(as(writer)).expect(200);
        expect(detail.body).toMatchObject({ code: 'LIMA-METRO', ubigeoPrefixes: ['1501', '150122'] });
        expect(detail.body.rates).toHaveLength(3);
        const updated = await http()
          .put(`${SHIPPING}/zones/${created.body.id}`)
          .set(as(writer))
          .send({ ...zone, ubigeoPrefixes: ['1501'], version: 0 })
          .expect(200);
        expect(updated.body.version).toBe(1);
        const list = await http().get(`${SHIPPING}/zones`).set(as(writer)).expect(200);
        expect(list.body).toEqual([
          expect.objectContaining({ code: 'LIMA-METRO', prefixCount: 1, rateCount: 3, version: 1 }),
        ]);
        await http()
          .get(`${SHIPPING}/zones/0193a1b2-c3d4-7e5f-8a6b-0000000000ff`)
          .set(as(writer))
          .expect(404);
      });

      it('el cliente administra sus direcciones con Ubigeo', async () => {
        const ADDRESSES = '/api/v1/customers/me/addresses';
        await http().get(ADDRESSES).expect(401);
        const address = {
          label: 'Casa',
          recipientName: 'Rosa Quispe',
          phone: '987654321',
          ubigeoCode: '150122',
          addressLine1: 'Av. Larco 1234, dpto. 501',
          reference: 'Frente al parque',
        };
        const home = await asCustomer(http().post(ADDRESSES)).send(address).expect(201);
        expect(home.body).toMatchObject({
          phone: '+51987654321',
          ubigeo: { code: '150122', district: 'MIRAFLORES' },
          isDefaultShipping: true,
          isDefaultBilling: true,
        });
        const unknown = await asCustomer(http().post(ADDRESSES))
          .send({ ...address, ubigeoCode: '250199' })
          .expect(422);
        expect(unknown.body.code).toBe('customers.ubigeo_not_found');
        const office = await asCustomer(http().post(ADDRESSES))
          .send({ ...address, label: 'Oficina', ubigeoCode: '150101', makeDefaultShipping: true })
          .expect(201);
        await asCustomer(http().put(`${ADDRESSES}/${home.body.id}`))
          .send({ ...address, addressLine2: 'Torre B' })
          .expect(200);
        await asCustomer(http().post(`${ADDRESSES}/${home.body.id}/default`))
          .send({ billing: true })
          .expect(200);
        const listed = await asCustomer(http().get(ADDRESSES)).expect(200);
        expect(
          listed.body.map((a: { label: string; isDefaultShipping: boolean }) => [
            a.label,
            a.isDefaultShipping,
          ]),
        ).toEqual([
          ['Oficina', true],
          ['Casa', false],
        ]);
        await asCustomer(http().delete(`${ADDRESSES}/${office.body.id}`)).expect(204);
        const after = await asCustomer(http().get(ADDRESSES)).expect(200);
        expect(after.body).toEqual([
          expect.objectContaining({ label: 'Casa', isDefaultShipping: true, addressLine2: 'Torre B' }),
        ]);
        await asCustomer(http().delete(`${ADDRESSES}/${office.body.id}`)).expect(404);
      });

      it('el carrito cotiza el envío al distrito, aplica el envío gratis y lo suma al total', async () => {
        const created = await cart().add(MUG_BLUE, 1).expect(200);
        const token = created.body.cartToken as string;
        const merchandise = created.body.cart.totals.totalCents as number;

        const unknown = await http()
          .put('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .send({ ubigeoCode: '250199' })
          .expect(422);
        expect(unknown.body.code).toBe('cart.ubigeo_not_found');

        const quoted = await http()
          .put('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .send({ ubigeoCode: '150122' })
          .expect(200);
        const { shipping, totals } = quoted.body.cart;
        expect(shipping).toMatchObject({
          ubigeo: { code: '150122', district: 'MIRAFLORES' },
          covered: true,
          selectedMethodId: standardId,
          options: [
            { methodCode: 'standard', priceCents: 1000, finalPriceCents: 1000 },
            { methodCode: 'express', priceCents: 2000, finalPriceCents: 2000 },
          ],
        });
        expect(shipping.options[0].delivery.from).toMatch(ISO_DATE);
        expect(totals).toMatchObject({ shippingCents: 1000, totalCents: merchandise + 1000 });

        const express = await http()
          .put('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .send({ ubigeoCode: '150122', methodCode: 'express' })
          .expect(200);
        expect(express.body.cart.totals.shippingCents).toBe(2000);
        const unavailable = await http()
          .put('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .send({ ubigeoCode: '150122', methodCode: 'drone' })
          .expect(422);
        expect(unavailable.body.code).toBe('cart.shipping_method_unavailable');

        const outside = await http()
          .put('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .send({ ubigeoCode: '040101' })
          .expect(200);
        expect(outside.body.cart.shipping).toMatchObject({
          covered: false,
          options: [],
          selectedMethodId: null,
        });
        expect(outside.body.cart.totals.shippingCents).toBeNull();

        // Envío gratis automático para Lima con el estándar.
        const terms = await prisma().legalDocumentVersion.findFirstOrThrow({
          where: { publishedAt: { not: null } },
        });
        const freeShipping = {
          code: 'ENVIO-GRATIS-LIMA',
          name: 'Envío gratis Lima',
          publicName: 'Envío gratis en Lima',
          promotionClass: 'shipping',
          trigger: 'automatic',
          startsAt: new Date(Date.now() - DAY).toISOString(),
          endsAt: new Date(Date.now() + 30 * DAY).toISOString(),
          termsVersionId: terms.id,
          action: { type: 'free_shipping', methodCodes: ['standard'] },
          eligibility: { ubigeoPrefixes: ['15'] },
        };
        const withTargets = await http()
          .post('/api/v1/backoffice/promotions')
          .set(as(writer))
          .send({ ...freeShipping, targets: [{ kind: 'tag', refId: 'verano' }] })
          .expect(422);
        expect(withTargets.body.code).toBe('promotions.invalid_target');
        const promo = await http()
          .post('/api/v1/backoffice/promotions')
          .set(as(writer))
          .send(freeShipping)
          .expect(201);
        const stored = await http()
          .get(`/api/v1/backoffice/promotions/${promo.body.id}`)
          .set(as(writer))
          .expect(200);
        expect(stored.body).toMatchObject({
          promotionClass: 'shipping',
          action: { type: 'free_shipping', methodCodes: ['standard'] },
          eligibility: { ubigeoPrefixes: ['15'] },
        });
        await http()
          .post(`/api/v1/backoffice/promotions/${promo.body.id}/activate`)
          .set(as(writer))
          .send({ version: 0 })
          .expect(200);

        const free = await http()
          .put('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .send({ ubigeoCode: '150122' })
          .expect(200);
        expect(free.body.cart.shipping.options[0]).toMatchObject({
          methodCode: 'standard',
          discountCents: 1000,
          finalPriceCents: 0,
          promotionId: promo.body.id,
        });
        expect(free.body.cart.totals).toMatchObject({ shippingCents: 0, totalCents: merchandise });
        expect(free.body.cart.promotions).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: 'Envío gratis en Lima', discountCents: 1000 }),
          ]),
        );
        const fresh = await cart(token).get().expect(200);
        expect(fresh.body.shipping).toMatchObject({
          selectedMethodId: standardId,
        });

        const cleared = await http()
          .delete('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .expect(200);
        expect(cleared.body.cart.shipping).toBeNull();
      });
    });

    describe('checkout y pedidos', () => {
      const CHECKOUT = '/api/v1/store/checkout';
      const as = (token: string) => ({ Authorization: `Bearer ${token}` });
      const boleta = { kind: 'boleta', documentType: 'dni', documentNumber: '45678912', name: 'Luis Pérez' };
      const address = {
        recipientName: 'Luis Pérez',
        phone: '912345678',
        ubigeoCode: '150122',
        addressLine1: 'Calle Berlín 456',
        reference: 'Portón negro',
      };

      async function guestCartWithShipping() {
        const created = await cart().add(MUG_BLUE, 2).expect(200);
        const token = created.body.cartToken as string;
        const quoted = await http()
          .put('/api/v1/store/cart/shipping')
          .set('X-Cart-Token', token)
          .send({ ubigeoCode: '150122' })
          .expect(200);
        return { token, view: quoted.body.cart };
      }

      it('el invitado confirma con Idempotency-Key: pedido congelado, canjes reservados y carrito convertido', async () => {
        const empty = await http()
          .post(CHECKOUT)
          .set('Idempotency-Key', 'e2e-empty-cart-0001')
          .send({
            contact: { email: 'x@example.com' },
            shippingAddress: address,
            invoice: boleta,
            acceptTerms: true,
            expectedTotalCents: 0,
          })
          .expect(422);
        expect(empty.body.code).toBe('checkout.cart_empty');

        const { token, view } = await guestCartWithShipping();
        const body = {
          contact: { email: 'Luis.Perez@Example.com', phone: '912345678' },
          shippingAddress: address,
          invoice: boleta,
          acceptTerms: true,
          expectedTotalCents: view.totals.totalCents as number,
          customerNote: 'Llamar antes',
        };
        const post = (key: string | null, payload: object = body) => {
          const req = http().post(CHECKOUT).set('X-Cart-Token', token);
          return (key === null ? req : req.set('Idempotency-Key', key)).send(payload);
        };

        expect((await post(null).expect(422)).body.code).toBe('idempotency.key_required');
        const noAddress = await post('e2e-checkout-0001', { ...body, shippingAddress: undefined }).expect(
          422,
        );
        expect(noAddress.body.code).toBe('checkout.address_required');
        const changed = await post('e2e-checkout-0001', { ...body, expectedTotalCents: 1 }).expect(409);
        expect(changed.body).toMatchObject({ code: 'checkout.total_changed' });
        expect(changed.body.details.totalCents).toBe(view.totals.totalCents);

        // La clave se liberó al fallar: se reintenta con ella y el cuerpo corregido.
        const placed = await post('e2e-checkout-0001').expect(201);
        const order = placed.body;
        expect(order).toMatchObject({
          status: 'pending_payment',
          paymentStatus: 'pending',
          fulfillmentStatus: 'unfulfilled',
          email: 'luis.perez@example.com',
          customerName: 'Luis Pérez',
          phone: '+51912345678',
          customerNote: 'Llamar antes',
          shippingAddress: { district: 'MIRAFLORES', reference: 'Portón negro', phone: '+51912345678' },
          invoice: { kind: 'boleta', documentType: 'dni', documentNumber: '45678912', fiscalAddress: null },
          shipping: { methodCode: 'standard', priceCents: 1000, discountCents: 1000, finalPriceCents: 0 },
          totals: {
            itemsSubtotalCents: view.totals.subtotalCents,
            shippingCents: 1000,
            shippingDiscountCents: 1000,
          },
          timeline: [expect.objectContaining({ type: 'order.placed', toStatus: 'pending_payment' })],
        });
        expect(order.number).toBeGreaterThanOrEqual(10001);
        expect(order.totals.totalCents).toBe(view.totals.totalCents);
        expect(order.lines).toEqual([
          expect.objectContaining({
            sku: 'TAZA-AZUL',
            quantity: 2,
            unitPriceCents: view.lines[0].unitPriceCents,
            taxCategory: 'gravado',
          }),
        ]);
        expect(order.totals.taxCents).toBeGreaterThan(0);
        expect(new Date(order.expiresAt).getTime() - new Date(order.placedAt).getTime()).toBe(30 * 60_000);
        const freeShipping = await prisma().promotion.findFirstOrThrow({
          where: { code: 'ENVIO-GRATIS-LIMA' },
        });
        expect(order.promotions).toEqual(
          expect.arrayContaining([{ promotionId: freeShipping.id, couponCode: null, discountCents: 1000 }]),
        );
        expect(
          (await prisma().promotion.findUniqueOrThrow({ where: { id: freeShipping.id } })).reservedCount,
        ).toBe(1);

        // Repetir con la misma clave devuelve el mismo pedido; con otro cuerpo es un error.
        const replay = await post('e2e-checkout-0001').expect(201);
        expect(replay.headers['idempotent-replayed']).toBe('true');
        expect(replay.body.id).toBe(order.id);
        expect(
          (await post('e2e-checkout-0001', { ...body, customerNote: 'otra' }).expect(422)).body.code,
        ).toBe('idempotency.key_reused');
        expect(await prisma().order.count({ where: { email: 'luis.perez@example.com' } })).toBe(1);

        // El carrito quedó convertido: el invitado ya no lo ve y no puede volver a confirmarlo.
        expect((await cart(token).get().expect(200)).body.id).toBeNull();
        expect((await post('e2e-checkout-0002').expect(422)).body.code).toBe('checkout.cart_empty');

        // El invitado ve su pedido solo con el token de su carrito.
        const seen = await http()
          .get(`/api/v1/store/orders/${order.id}`)
          .set('X-Cart-Token', token)
          .expect(200);
        expect(seen.body.id).toBe(order.id);
        await http().get(`/api/v1/store/orders/${order.id}`).expect(404);
        await http().get(`/api/v1/store/orders/${order.id}`).set('X-Cart-Token', 'otro').expect(404);
        await http().get('/api/v1/store/orders/no-es-uuid').expect(422);

        // Seguimiento sin el navegador del checkout: número + correo → enlace firmado del pedido.
        const LOOKUP = '/api/v1/store/orders/lookup';
        for (const wrong of [
          { number: String(order.number), email: 'otra@example.com' },
          { number: '99999999', email: 'luis.perez@example.com' },
        ]) {
          expect((await http().post(LOOKUP).send(wrong).expect(404)).body.code).toBe(
            'orders.lookup_not_found',
          );
        }
        expect(
          (await http().post(LOOKUP).send({ number: 'abc', email: 'x@example.com' }).expect(422)).body.code,
        ).toBe('request.validation');
        const found = await http()
          .post(LOOKUP)
          .send({ number: `N.º ${order.number}`, email: ' LUIS.PEREZ@example.com ' })
          .expect(200);
        expect(found.headers['cache-control']).toBe('no-store');
        expect(found.body).toEqual({
          orderId: order.id,
          accessToken: expect.stringMatching(/^[0-9a-f]{40}$/),
        });
        const link = found.body.accessToken as string;
        expect(
          (await http().get(`/api/v1/store/orders/${order.id}`).set('X-Order-Token', link).expect(200)).body
            .id,
        ).toBe(order.id);
        await http().get(`/api/v1/store/orders/${order.id}/shipments`).set('X-Order-Token', link).expect(200);
        await http().get(`/api/v1/store/orders/${order.id}`).set('X-Order-Token', 'f'.repeat(40)).expect(404);

        const cancelled = await http()
          .post(`/api/v1/store/orders/${order.id}/cancel`)
          .set('X-Cart-Token', token)
          .send({})
          .expect(200);
        expect(cancelled.body).toMatchObject({
          status: 'cancelled',
          cancelReason: 'Cancelado por el cliente',
        });
        expect(cancelled.body.timeline.map((e: { type: string }) => e.type)).toEqual([
          'order.placed',
          'order.cancelled',
        ]);
        const again = await http()
          .post(`/api/v1/store/orders/${order.id}/cancel`)
          .set('X-Cart-Token', token)
          .send({})
          .expect(422);
        expect(again.body.code).toBe('orders.cannot_cancel');
        expect(
          (await prisma().promotion.findUniqueOrThrow({ where: { id: freeShipping.id } })).reservedCount,
        ).toBe(0);
        expect((await prisma().redemption.findFirstOrThrow({ where: { orderId: order.id } })).status).toBe(
          'released',
        );
      });

      it('el cliente confirma con su libreta y factura; lo ve en sus pedidos y el backoffice lo gestiona', async () => {
        await asCustomer(http().delete('/api/v1/store/cart')).expect(200);
        await asCustomer(http().post('/api/v1/store/cart/items'))
          .send({ variantId: MUG_RED, quantity: 1 })
          .expect(200);
        await asCustomer(http().post('/api/v1/store/cart/items'))
          .send({ variantId: BOOK_V, quantity: 1 })
          .expect(200);
        const quoted = await asCustomer(http().put('/api/v1/store/cart/shipping'))
          .send({ ubigeoCode: '150122', methodCode: 'express' })
          .expect(200);
        const saved = await asCustomer(http().post('/api/v1/customers/me/addresses'))
          .send({
            recipientName: 'Rosa Quispe',
            phone: '987654321',
            ubigeoCode: '150122',
            addressLine1: 'Av. Larco 1001',
          })
          .expect(201);
        const factura = {
          kind: 'factura',
          documentType: 'ruc',
          documentNumber: '20100070970',
          name: 'Cafetería Barranco S.A.C.',
          fiscalAddress: 'Jr. Unión 200, Lima',
        };
        const body = {
          contact: {},
          shippingAddressId: saved.body.id,
          invoice: factura,
          acceptTerms: true,
          expectedTotalCents: quoted.body.cart.totals.totalCents,
        };
        const noTerms = await asCustomer(http().post(CHECKOUT))
          .set('Idempotency-Key', 'e2e-customer-0000')
          .send({ ...body, acceptTerms: false })
          .expect(422);
        expect(noTerms.body.code).toBe('checkout.terms_required');
        const badRuc = await asCustomer(http().post(CHECKOUT))
          .set('Idempotency-Key', 'e2e-customer-0000')
          .send({ ...body, invoice: { ...factura, documentNumber: '20100070971' } })
          .expect(422);
        expect(badRuc.body.code).toBe('ruc.invalid_check_digit');

        const placed = await asCustomer(http().post(CHECKOUT))
          .set('Idempotency-Key', 'e2e-customer-0001')
          .send(body)
          .expect(201);
        const order = placed.body;
        expect(order).toMatchObject({
          email: 'rosa.quispe@correo.pe',
          customerName: 'Rosa Quispe',
          phone: '+51987654321',
          invoice: {
            kind: 'factura',
            name: 'Cafetería Barranco S.A.C.',
            fiscalAddress: 'Jr. Unión 200, Lima',
          },
          shipping: { methodCode: 'express', priceCents: 2000, finalPriceCents: 2000 },
        });
        const book = order.lines.find((line: { sku: string }) => line.sku === 'LIBRO-COCINA');
        expect(book).toMatchObject({ taxCategory: 'exonerado', taxCents: 0 });
        const terms = await prisma().order.findUniqueOrThrow({ where: { id: order.id } });
        expect(terms.termsVersionId).not.toBeNull();

        // Otro cliente con el mismo token no lo ve; el dueño sí, en el detalle y en su lista.
        const mine = await asCustomer(http().get('/api/v1/store/orders')).expect(200);
        expect(mine.body).toMatchObject({
          total: 1,
          items: [{ id: order.id, number: order.number, itemCount: 2 }],
        });
        await http().get('/api/v1/store/orders').expect(401);
        await asCustomer(http().get(`/api/v1/store/orders/${order.id}`)).expect(200);

        // Backoffice: permiso, búsqueda por número, detalle completo y cancelación con versión.
        const reader = await issuer.sign({ permissions: ['ecommerce:orders.read'] });
        const manager = await issuer.sign({
          permissions: ['ecommerce:orders.read', 'ecommerce:orders.manage'],
        });
        await http()
          .get('/api/v1/backoffice/orders')
          .set(as(await issuer.sign({ permissions: [] })))
          .expect(403);
        const found = await http()
          .get('/api/v1/backoffice/orders')
          .query({ q: `#${order.number}` })
          .set(as(reader))
          .expect(200);
        expect(found.body).toMatchObject({
          total: 1,
          items: [{ id: order.id, email: 'rosa.quispe@correo.pe' }],
        });
        const byEmail = await http()
          .get('/api/v1/backoffice/orders')
          .query({ q: 'ROSA.QUISPE', status: 'pending_payment' })
          .set(as(reader))
          .expect(200);
        expect(byEmail.body.total).toBe(1);
        const detail = await http().get(`/api/v1/backoffice/orders/${order.id}`).set(as(reader)).expect(200);
        expect(detail.body).toMatchObject({
          customerId: expect.any(String),
          events: [expect.objectContaining({ type: 'order.placed', actorType: 'customer' })],
        });
        await http()
          .post(`/api/v1/backoffice/orders/${order.id}/cancel`)
          .set(as(reader))
          .send({ reason: 'Fraude', version: 0 })
          .expect(403);
        const stale = await http()
          .post(`/api/v1/backoffice/orders/${order.id}/cancel`)
          .set(as(manager))
          .send({ reason: 'Fraude', version: 5 })
          .expect(409);
        expect(stale.body.code).toBe('orders.version_mismatch');

        // El Cron vence los impagos pasado el plazo.
        await prisma().order.update({
          where: { id: order.id },
          data: { expiresAt: new Date(Date.now() - 1000) },
        });
        await http().get('/api/v1/internal/orders/expire').expect(401);
        const expired = await http()
          .get('/api/v1/internal/orders/expire')
          .set('Authorization', `Bearer ${CRON_SECRET}`)
          .expect(200);
        expect(expired.body.expired).toBe(1);
        const after = await http().get(`/api/v1/backoffice/orders/${order.id}`).set(as(manager)).expect(200);
        expect(after.body).toMatchObject({ status: 'cancelled', cancelledBy: 'system', version: 1 });
        expect(after.body.events.at(-1)).toMatchObject({ type: 'order.expired', actorType: 'system' });
      });

      describe('pagos con Culqi', () => {
        const charge = (chargeId: string, amountCents: number) => ({
          chargeId,
          amountCents,
          currency: 'PEN',
          cardBrand: 'Visa',
          cardLast4: '1111',
          cardBin: '411111',
          installments: null,
          feeCents: 420,
          amountRefundedCents: 0,
        });

        async function guestOrder(key: string) {
          const { token, view } = await guestCartWithShipping();
          const placed = await http()
            .post(CHECKOUT)
            .set('X-Cart-Token', token)
            .set('Idempotency-Key', key)
            .send({
              contact: { email: 'pagos@example.com' },
              shippingAddress: address,
              invoice: boleta,
              acceptTerms: true,
              expectedTotalCents: view.totals.totalCents,
            })
            .expect(201);
          const order = placed.body as {
            id: string;
            number: number;
            totals: { totalCents: number };
            lines: { id: string; sku: string; quantity: number }[];
          };
          const pay = (idempotencyKey: string | null, body: object = { sourceId: 'tkn_test_e2eCard01' }) => {
            const req = http().post(`/api/v1/store/orders/${order.id}/payments`).set('X-Cart-Token', token);
            return (idempotencyKey === null ? req : req.set('Idempotency-Key', idempotencyKey)).send(body);
          };
          return { token, order, pay };
        }

        it('la tienda obtiene la llave pública para Culqi Checkout', async () => {
          const res = await http().get('/api/v1/store/payments/config').expect(200);
          expect(res.headers['cache-control']).toContain('s-maxage=300');
          expect(res.body).toEqual({
            provider: 'culqi',
            enabled: true,
            publicKey: 'pk_test_e2e',
            currency: 'PEN',
          });
        });

        it('el invitado paga tras 3DS y un rechazo: pedido confirmado, canje confirmado y devoluciones', async () => {
          const { token, order, pay } = await guestOrder('e2e-pay-order-0001');
          const total = order.totals.totalCents;
          const freeShipping = await prisma().promotion.findFirstOrThrow({
            where: { code: 'ENVIO-GRATIS-LIMA' },
          });
          const usedBefore = freeShipping.usedCount;

          expect((await pay(null).expect(422)).body.code).toBe('idempotency.key_required');
          await pay('e2e-pay-0000', { sourceId: '4111111111111111' }).expect(422);
          await http()
            .post(`/api/v1/store/orders/${order.id}/payments`)
            .set('X-Cart-Token', 'otro')
            .set('Idempotency-Key', 'e2e-pay-0000')
            .send({ sourceId: 'tkn_test_e2eCard01' })
            .expect(404);

          // 0) Antes de cobrar se reserva el stock en el ERP (POST firmado); sin stock o sin ERP no se cobra.
          const chargesBefore = culqi.charges.length;
          stockErp.received.length = 0;
          const missingVariant = '0193a1b2-c3d4-7e5f-8a6b-00000000b001';
          stockErp.respondWith(200, {
            status: 'insufficient_stock',
            lines: [{ variantId: missingVariant, requested: 2, available: 1 }],
          });
          const short = await pay('e2e-pay-stock-1').expect(422);
          expect(short.body).toMatchObject({
            code: 'payments.insufficient_stock',
            details: { lines: [{ variantId: missingVariant, requested: 2, available: 1 }] },
          });
          stockErp.respondWith(503);
          expect((await pay('e2e-pay-stock-2').expect(409)).body.code).toBe('payments.stock_unavailable');
          stockErp.respondWith(200, STOCK_RESERVED);
          expect(culqi.charges).toHaveLength(chargesBefore);
          const reservation = stockErp.received[0]!;
          const verified = await verifyIntegrationWebhook({
            id: reservation.headers['webhook-id'],
            timestamp: reservation.headers['webhook-timestamp'],
            signature: reservation.headers['webhook-signature'],
            body: new TextEncoder().encode(reservation.body),
            secrets: [EVENTS_SECRET],
            now: new Date(),
          });
          expect(verified.ok).toBe(true);
          expect(JSON.parse(reservation.body)).toMatchObject({ orderId: order.id, channel: 'ecommerce' });

          // 1) El banco pide 3DS.
          culqi.next.push({ kind: 'requires_authentication', userMessage: 'Autentícate con tu banco' });
          const challenge = await pay('e2e-pay-0001').expect(200);
          expect(challenge.body).toMatchObject({
            status: 'requires_authentication',
            userMessage: 'Autentícate con tu banco',
            payment: { status: 'requires_action', amountCents: total },
            order: { status: 'pending_payment' },
          });
          const request = culqi.charges.at(-1)!;
          expect(request).toMatchObject({
            amountCents: total,
            currency: 'PEN',
            email: 'pagos@example.com',
            sourceId: 'tkn_test_e2eCard01',
            description: `Pedido #${order.number}`,
            metadata: { order_id: order.id, order_number: String(order.number) },
            antifraud: { firstName: 'Luis', lastName: 'Pérez', addressCity: 'MIRAFLORES', countryCode: 'PE' },
          });

          // 2) Con 3DS, el banco rechaza: 422 con el mensaje para el cliente.
          culqi.next.push({
            kind: 'declined',
            chargeId: 'chr_test_e2eDeclined',
            code: 'insufficient_funds',
            merchantMessage: 'Fondos insuficientes',
            userMessage: 'Tu tarjeta no tiene fondos suficientes',
          });
          const tds = {
            eci: '05',
            xid: 'xid',
            cavv: 'cavv',
            protocolVersion: '2.1.0',
            directoryServerTransactionId: 'ds',
          };
          const declined = await pay('e2e-pay-0002', {
            sourceId: 'tkn_test_e2eCard01',
            authentication3DS: tds,
          }).expect(422);
          expect(declined.body).toMatchObject({
            code: 'payments.declined',
            detail: 'Tu tarjeta no tiene fondos suficientes',
          });
          expect(culqi.charges.at(-1)!.authentication3DS).toEqual(tds);

          // 3) Otra tarjeta: aprobado. Repetir la petición no vuelve a cobrar.
          culqi.next.push({ kind: 'succeeded', charge: charge('chr_test_e2ePaid01', total) });
          const charges = culqi.charges.length;
          const paid = await pay('e2e-pay-0003', { sourceId: 'tkn_test_e2eCard02', installments: 3 }).expect(
            200,
          );
          expect(paid.body).toMatchObject({
            status: 'paid',
            payment: { status: 'paid', cardBrand: 'Visa', cardLast4: '1111', refundedCents: 0 },
            order: { status: 'confirmed', paymentStatus: 'paid' },
          });
          const replay = await pay('e2e-pay-0003', {
            sourceId: 'tkn_test_e2eCard02',
            installments: 3,
          }).expect(200);
          expect(replay.headers['idempotent-replayed']).toBe('true');
          expect(culqi.charges).toHaveLength(charges + 1);
          expect((await pay('e2e-pay-0004').expect(422)).body.code).toBe('payments.order_not_payable');
          // El ERP recibe OrderPaid (confirma la reserva y crea el pedido de venta).
          const paidEvent = await prisma().outboxEvent.findFirstOrThrow({
            where: { eventType: 'OrderPaid', aggregateId: order.id },
          });
          expect(paidEvent.payload).toMatchObject({
            orderId: order.id,
            orderNumber: order.number,
            customer: { email: 'pagos@example.com' },
            invoice: { kind: 'boleta' },
            shipTo: { district: 'MIRAFLORES' },
            totals: { totalCents: total },
            payment: { chargeId: 'chr_test_e2ePaid01', method: 'card', cardLast4: '1111', feeCents: 420 },
          });

          // El ERP emite la boleta y avisa con InvoiceIssued: queda en el pedido.
          const documents = () =>
            http().get(`/api/v1/store/orders/${order.id}/documents`).set('X-Cart-Token', token);
          expect((await documents().expect(200)).body).toEqual([]);
          const invoiceId = '0193a1b2-c3d4-7e5f-8a6b-0000000e0001';
          const issued = (sunatStatus: 'accepted' | 'observed', eventId = nextEventId()) =>
            createIntegrationEvent(
              invoiceIssuedV1,
              { eventId, occurredAt: new Date() },
              {
                invoiceId,
                orderId: order.id,
                docType: 'boleta',
                series: 'B001',
                number: 12,
                issueDate: '2026-12-16',
                issuedAt: '2026-12-16T15:00:00.000Z',
                currency: 'PEN',
                totalCents: total,
                taxCents: (paidEvent.payload as { totals: { taxCents: number } }).totals.taxCents,
                sunatStatus,
                pdfUrl: null,
                xmlUrl: null,
                reference: null,
                reason: null,
              },
            );
          const first = issued('accepted');
          expect((await deliverFromErp(first, 200)).body.outcome).toBe('applied');
          expect((await deliverFromErp(first, 200)).body.outcome).toBe('duplicate');
          const unknownOrder = createIntegrationEvent(
            invoiceIssuedV1,
            { eventId: nextEventId(), occurredAt: new Date() },
            {
              ...first.payload,
              invoiceId: '0193a1b2-c3d4-7e5f-8a6b-0000000e0002',
              orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000e00ff',
              number: 13,
            },
          );
          expect((await deliverFromErp(unknownOrder, 200)).body.outcome).toBe('stale');
          expect((await documents().expect(200)).body).toEqual([
            expect.objectContaining({
              id: invoiceId,
              docType: 'boleta',
              fullNumber: 'B001-00000012',
              totalCents: total,
              sunatStatus: 'accepted',
            }),
          ]);
          await http()
            .get(`/api/v1/store/orders/${order.id}/documents`)
            .set('X-Cart-Token', 'otro-token')
            .expect(404);
          const ordersReader = await issuer.sign({ permissions: ['ecommerce:orders.read'] });
          const staffDocs = await http()
            .get(`/api/v1/backoffice/orders/${order.id}/documents`)
            .set(as(ordersReader))
            .expect(200);
          expect(staffDocs.body).toHaveLength(1);
          // El cliente recibe el comprobante por correo una sola vez y queda anotado.
          const invoiceMails = sentEmails.filter((m) => m.subject.includes('B001-00000012'));
          expect(invoiceMails).toHaveLength(1);
          expect(invoiceMails[0]).toMatchObject({
            to: 'pagos@example.com',
            subject: `Tu boleta de venta electrónica B001-00000012 del pedido #${order.number}`,
          });
          expect(
            (await prisma().orderDocument.findUniqueOrThrow({ where: { id: invoiceId } })).emailedAt,
          ).not.toBeNull();

          // El canje de la promoción pasa de reservado a usado.
          const redemption = await prisma().redemption.findFirstOrThrow({ where: { orderId: order.id } });
          expect(redemption.status).toBe('confirmed');
          expect(
            await prisma().promotion.findUniqueOrThrow({ where: { id: freeShipping.id } }),
          ).toMatchObject({
            usedCount: usedBefore + 1,
            reservedCount: 0,
          });
          // Nunca se guarda el token ni datos de tarjeta más allá de marca, BIN y últimos 4.
          const stored = await prisma().payment.findFirstOrThrow({
            where: { orderId: order.id },
            include: { attempts: true },
          });
          const text = JSON.stringify(stored, (_key, value: unknown) =>
            typeof value === 'bigint' ? value.toString() : value,
          );
          expect(text).not.toContain('tkn_test_');
          expect(text).not.toContain('4111111111111111');

          // Backoffice: lectura con intentos, devolución parcial y total con cancelación.
          const reader = await issuer.sign({ permissions: ['ecommerce:orders.read'] });
          const refunder = await issuer.sign({
            permissions: ['ecommerce:orders.read', 'ecommerce:payments.refund'],
          });
          const listed = await http()
            .get(`/api/v1/backoffice/orders/${order.id}/payments`)
            .set(as(reader))
            .expect(200);
          expect(listed.body.order).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', version: 1 });
          expect(listed.body.payments).toEqual([
            expect.objectContaining({
              status: 'paid',
              stray: false,
              providerChargeId: 'chr_test_e2ePaid01',
              cardBin: '411111',
              providerFeeCents: 420,
              refundableCents: total,
            }),
          ]);
          expect(listed.body.payments[0].attempts.map((a: { status: string }) => a.status)).toEqual([
            'requires_action',
            'failed',
            'paid',
          ]);
          const refundUrl = `/api/v1/backoffice/orders/${order.id}/refunds`;
          await http()
            .post(refundUrl)
            .set(as(reader))
            .send({ amountCents: 500, reason: 'x', version: 1 })
            .expect(403);
          const stale = await http()
            .post(refundUrl)
            .set(as(refunder))
            .send({ amountCents: 500, reason: 'Taza con detalle', version: 0 })
            .expect(409);
          expect(stale.body.code).toBe('orders.version_mismatch');
          const partial = await http()
            .post(refundUrl)
            .set(as(refunder))
            .send({ amountCents: 500, reason: 'Taza con detalle', version: 1 })
            .expect(200);
          expect(partial.body.order).toMatchObject({
            status: 'confirmed',
            paymentStatus: 'partially_refunded',
          });
          expect(partial.body.payments[0]).toMatchObject({
            status: 'partially_refunded',
            refundedCents: 500,
            refundableCents: total - 500,
            refunds: [
              expect.objectContaining({
                status: 'succeeded',
                providerRefundId: 'ref_test_1',
                requestedByType: 'staff',
              }),
            ],
          });
          expect(culqi.refunds.at(-1)).toEqual({
            chargeId: 'chr_test_e2ePaid01',
            amountCents: 500,
            reason: 'solicitud_comprador',
          });
          // Contracargo: bloquea las devoluciones hasta resolverse y avisa al ERP.
          const disputeUrl = `/api/v1/backoffice/orders/${order.id}/disputes`;
          await http()
            .post(disputeUrl)
            .set(as(reader))
            .send({ amountCents: 300, version: partial.body.order.version })
            .expect(403);
          const tooBig = await http()
            .post(disputeUrl)
            .set(as(refunder))
            .send({ amountCents: total, version: partial.body.order.version })
            .expect(422);
          expect(tooBig.body.code).toBe('payments.invalid_dispute_amount');
          const opened = await http()
            .post(disputeUrl)
            .set(as(refunder))
            .send({
              amountCents: 300,
              reason: 'Cliente desconoce el cargo',
              providerDisputeId: 'dsp_test_e2e1',
              evidenceDueAt: '2027-01-15T00:00:00.000Z',
              version: partial.body.order.version,
            })
            .expect(201);
          expect(opened.body.order.paymentStatus).toBe('disputed');
          const dispute = opened.body.payments[0].disputes[0];
          expect(dispute).toMatchObject({
            amountCents: 300,
            status: 'open',
            providerDisputeId: 'dsp_test_e2e1',
          });
          expect(opened.body.payments[0]).toMatchObject({ status: 'disputed', refundableCents: 0 });
          const whileDisputed = await http()
            .post(refundUrl)
            .set(as(refunder))
            .send({ amountCents: 100, reason: 'x', version: opened.body.order.version })
            .expect(409);
          expect(whileDisputed.body.code).toBe('payments.dispute_open');
          const inbox = await http()
            .get('/api/v1/backoffice/disputes?status=open&q=dsp_test_e2e1')
            .set(as(reader))
            .expect(200);
          expect(inbox.body).toMatchObject({
            total: 1,
            items: [{ id: dispute.id, orderNumber: Number(order.number), chargeId: 'chr_test_e2ePaid01' }],
          });
          const byNumber = await http()
            .get(`/api/v1/backoffice/disputes?q=%23${order.number}`)
            .set(as(reader))
            .expect(200);
          expect(byNumber.body.total).toBe(1);
          const defended = await http()
            .post(`/api/v1/backoffice/disputes/${dispute.id}/evidence`)
            .set(as(refunder))
            .send({ notes: 'Guía de entrega firmada por el cliente' })
            .expect(200);
          expect(defended.body.payments[0].disputes[0]).toMatchObject({
            status: 'evidence_submitted',
            evidence: { notes: 'Guía de entrega firmada por el cliente' },
          });
          const won = await http()
            .post(`/api/v1/backoffice/disputes/${dispute.id}/resolution`)
            .set(as(refunder))
            .send({ outcome: 'won' })
            .expect(200);
          expect(won.body.order.paymentStatus).toBe('partially_refunded');
          expect(won.body.payments[0]).toMatchObject({
            status: 'partially_refunded',
            refundableCents: total - 500,
          });
          const again = await http()
            .post(`/api/v1/backoffice/disputes/${dispute.id}/resolution`)
            .set(as(refunder))
            .send({ outcome: 'lost' })
            .expect(409);
          expect(again.body.code).toBe('payments.dispute_closed');
          await http()
            .post('/api/v1/backoffice/disputes/0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b/resolution')
            .set(as(refunder))
            .send({ outcome: 'won' })
            .expect(404);
          const disputeEvents = await prisma().outboxEvent.findMany({
            where: { eventType: { in: ['ChargeDisputed', 'DisputeResolved'] }, aggregateId: order.id },
            orderBy: { occurredAt: 'asc' },
          });
          expect(disputeEvents.map((event) => [event.eventType, event.payload])).toEqual([
            [
              'ChargeDisputed',
              expect.objectContaining({
                disputeId: dispute.id,
                chargeId: 'chr_test_e2ePaid01',
                amountCents: 300,
                providerDisputeId: 'dsp_test_e2e1',
              }),
            ],
            ['DisputeResolved', expect.objectContaining({ disputeId: dispute.id, outcome: 'won' })],
          ]);
          const afterDispute = won.body.order.version as number;
          const tooMuch = await http()
            .post(refundUrl)
            .set(as(refunder))
            .send({ amountCents: total, reason: 'Todo', version: afterDispute })
            .expect(422);
          expect(tooMuch.body.code).toBe('payments.invalid_refund_amount');
          const half = await http()
            .post(refundUrl)
            .set(as(refunder))
            .send({ amountCents: 100, reason: 'x', cancelOrder: true, version: afterDispute })
            .expect(422);
          expect(half.body.code).toBe('payments.cancel_requires_full_refund');
          const full = await http()
            .post(refundUrl)
            .set(as(refunder))
            .send({
              amountCents: total - 500,
              reason: 'Sin stock',
              cancelOrder: true,
              version: afterDispute,
            })
            .expect(200);
          expect(full.body.order).toMatchObject({
            status: 'cancelled',
            paymentStatus: 'refunded',
            cancelledBy: 'staff',
          });
          expect(full.body.payments[0]).toMatchObject({
            status: 'refunded',
            refundedCents: total,
            refundableCents: 0,
          });
          expect((await prisma().redemption.findFirstOrThrow({ where: { orderId: order.id } })).status).toBe(
            'released',
          );
          // Y OrderCancelled para liberar el stock.
          const cancelledEvent = await prisma().outboxEvent.findFirstOrThrow({
            where: { eventType: 'OrderCancelled', aggregateId: order.id },
          });
          expect(cancelledEvent.payload).toMatchObject({
            reason: 'Sin stock',
            cancelledBy: 'staff',
            wasPaid: true,
          });
          // Cada devolución confirmada sin solicitud de devolución avisa al ERP (cuenta por cobrar a Culqi).
          const refundEvents = await prisma().outboxEvent.findMany({
            where: { eventType: 'RefundCompleted', aggregateId: order.id },
            orderBy: { occurredAt: 'asc' },
          });
          expect(refundEvents.map((event) => event.payload)).toEqual([
            // El parcial lleva su nota en el ERP; el que cancela, la anulación con `OrderCancelled`.
            expect.objectContaining({
              returnId: null,
              amountCents: 500,
              items: [],
              shipping: null,
              cancelsOrder: false,
            }),
            expect.objectContaining({ returnId: null, amountCents: total - 500, cancelsOrder: true }),
          ]);
          expect(
            (await prisma().promotion.findUniqueOrThrow({ where: { id: freeShipping.id } })).usedCount,
          ).toBe(usedBefore);

          // El cliente ve el pago y las devoluciones en el historial de su pedido.
          const detail = await http()
            .get(`/api/v1/store/orders/${order.id}`)
            .set('X-Cart-Token', token)
            .expect(200);
          expect(detail.body.timeline.map((e: { type: string }) => e.type)).toEqual(
            expect.arrayContaining(['order.placed', 'payment.refunded', 'order.cancelled']),
          );
        });

        it('sin respuesta de Culqi el pedido no vence; el webhook verificado lo confirma y la sincronización no duplica', async () => {
          const { token, order, pay } = await guestOrder('e2e-pay-order-0002');
          const total = order.totals.totalCents;
          culqi.next.push({ kind: 'unavailable', message: 'timeout' });
          const processing = await pay('e2e-pay-0101').expect(200);
          expect(processing.body).toMatchObject({
            status: 'processing',
            order: { status: 'pending_payment' },
          });
          expect((await pay('e2e-pay-0102').expect(409)).body.code).toBe('payments.attempt_in_progress');

          // El Cron no vence un pedido con un cobro en curso.
          await prisma().order.update({
            where: { id: order.id },
            data: { expiresAt: new Date(Date.now() - 1000) },
          });
          const cron = await http()
            .get('/api/v1/internal/orders/expire')
            .set('Authorization', `Bearer ${CRON_SECRET}`)
            .expect(200);
          expect(cron.body.expired).toBe(0);

          // Culqi avisa: el cuerpo no basta, se consulta el cargo con la llave secreta.
          const paymentId = processing.body.payment.id as string;
          culqi.lookups.set('chr_test_e2eLate01', {
            kind: 'succeeded',
            charge: charge('chr_test_e2eLate01', total),
            metadata: { order_id: order.id, payment_id: paymentId },
          });
          const event = {
            object: 'event',
            id: 'evt_test_e2e0001',
            type: 'charge.creation.succeeded',
            data: JSON.stringify({ object: 'charge', id: 'chr_test_e2eLate01' }),
          };
          const webhook = '/api/v1/payments/culqi/webhook';
          expect((await http().post(webhook).send(event).expect(200)).body).toEqual({ result: 'processed' });
          expect((await http().post(webhook).send(event).expect(200)).body).toEqual({ result: 'duplicate' });
          expect(
            (
              await http()
                .post(webhook)
                .send({ ...event, id: 'evt_test_e2e0002', data: { object: 'refund' } })
                .expect(200)
            ).body,
          ).toEqual({ result: 'ignored' });
          const received = await prisma().paymentWebhookEvent.findMany({
            where: { externalEventId: { in: ['evt_test_e2e0001', 'evt_test_e2e0002'] } },
            orderBy: { externalEventId: 'asc' },
          });
          expect(received.map((e) => [e.externalEventId, e.processedAt !== null, e.processingError])).toEqual(
            [
              ['evt_test_e2e0001', true, null],
              ['evt_test_e2e0002', true, 'ignored: not_a_charge'],
            ],
          );

          const manager = await issuer.sign({
            permissions: ['ecommerce:orders.read', 'ecommerce:orders.manage'],
          });
          const listed = await http()
            .get(`/api/v1/backoffice/orders/${order.id}/payments`)
            .set(as(manager))
            .expect(200);
          expect(listed.body.order).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
          expect(listed.body.payments[0]).toMatchObject({
            status: 'paid',
            providerChargeId: 'chr_test_e2eLate01',
          });

          // Sincronizar con Culqi no cambia nada; un pago inexistente es 404.
          const synced = await http()
            .post(`/api/v1/backoffice/payments/${paymentId}/sync`)
            .set(as(manager))
            .expect(200);
          expect(synced.body.payments).toHaveLength(1);
          await http()
            .post('/api/v1/backoffice/payments/0193a1b2-c3d4-7e5f-8a6b-0000000fffff/sync')
            .set(as(manager))
            .expect(404);

          // Un cargo duplicado del mismo pedido se registra aparte y se devuelve solo.
          culqi.lookups.set('chr_test_e2eDup01', {
            kind: 'succeeded',
            charge: charge('chr_test_e2eDup01', total),
            metadata: { order_id: order.id, payment_id: paymentId },
          });
          await http()
            .post(webhook)
            .send({ ...event, id: 'evt_test_e2e0003', data: { object: 'charge', id: 'chr_test_e2eDup01' } })
            .expect(200);
          const both = await http()
            .get(`/api/v1/backoffice/orders/${order.id}/payments`)
            .set(as(manager))
            .expect(200);
          expect(both.body.payments).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ stray: false, status: 'paid' }),
              expect.objectContaining({
                stray: true,
                status: 'refunded',
                providerChargeId: 'chr_test_e2eDup01',
              }),
            ]),
          );
          expect(culqi.refunds.at(-1)).toEqual({
            chargeId: 'chr_test_e2eDup01',
            amountCents: total,
            reason: 'duplicado',
          });
          expect(both.body.order.paymentStatus).toBe('paid');

          // El ERP despacha y luego registra la entrega: el pedido y el cliente se enteran.
          const shipmentId = '0193a1b2-c3d4-7e5f-8a6b-0000000e1001';
          const lines = order.lines;
          const snapshot = {
            shipmentId,
            orderId: order.id,
            shipmentNumber: `WEB-${order.number}-1`,
            carrier: { code: 'OLVA', name: 'Olva Courier' },
            trackingNumber: 'OLV 123',
            trackingUrl: 'https://tracking.olva.example/?guia=OLV%20123',
            dispatchedAt: new Date(Date.now() - 60_000).toISOString(),
            receivedBy: null,
            estimatedFrom: null,
            estimatedTo: null,
            items: lines.map((line) => ({ orderLineId: line.id, sku: line.sku, quantity: line.quantity })),
          };
          const shipped = createIntegrationEvent(
            shipmentDispatchedV1,
            { eventId: nextEventId(), occurredAt: new Date() },
            { ...snapshot, status: 'dispatched', deliveredAt: null, version: 0 },
          );
          const shipments = () =>
            http().get(`/api/v1/store/orders/${order.id}/shipments`).set('X-Cart-Token', token);
          expect((await shipments().expect(200)).body).toEqual([]);
          expect((await deliverFromErp(shipped, 200)).body.outcome).toBe('applied');
          expect((await deliverFromErp(shipped, 200)).body.outcome).toBe('duplicate');
          expect((await shipments().expect(200)).body).toEqual([
            expect.objectContaining({
              id: shipmentId,
              status: 'dispatched',
              carrier: { code: 'OLVA', name: 'Olva Courier' },
              trackingNumber: 'OLV 123',
              deliveredAt: null,
              items: snapshot.items,
            }),
          ]);
          const afterDispatch = await http()
            .get(`/api/v1/store/orders/${order.id}`)
            .set('X-Cart-Token', token)
            .expect(200);
          expect(afterDispatch.body.fulfillmentStatus).toBe('shipped');
          await shipments().set('X-Cart-Token', 'otro-token').expect(404);

          const deliveredAt = new Date().toISOString();
          const arrived = createIntegrationEvent(
            shipmentDeliveredV1,
            { eventId: nextEventId(), occurredAt: new Date() },
            { ...snapshot, status: 'delivered', deliveredAt, receivedBy: 'Ana Torres', version: 1 },
          );
          expect((await deliverFromErp(arrived, 200)).body.outcome).toBe('applied');
          // Un "despachado" repetido que llega tarde no retrocede nada.
          const late = createIntegrationEvent(
            shipmentDispatchedV1,
            { eventId: nextEventId(), occurredAt: new Date() },
            { ...snapshot, status: 'dispatched', deliveredAt: null, version: 0 },
          );
          expect((await deliverFromErp(late, 200)).body.outcome).toBe('stale');
          const staffShipments = await http()
            .get(`/api/v1/backoffice/orders/${order.id}/shipments`)
            .set(as(manager))
            .expect(200);
          expect(staffShipments.body).toEqual([
            expect.objectContaining({ status: 'delivered', deliveredAt, receivedBy: 'Ana Torres' }),
          ]);
          const timeline = await http()
            .get(`/api/v1/backoffice/orders/${order.id}`)
            .set(as(manager))
            .expect(200);
          expect(timeline.body.fulfillmentStatus).toBe('delivered');
          const fulfillmentEvents = await prisma().orderEvent.findMany({
            where: { orderId: order.id, type: { startsWith: 'fulfillment.' } },
            orderBy: { occurredAt: 'asc' },
          });
          expect(fulfillmentEvents.map((e) => [e.type, e.visibleToCustomer])).toEqual([
            ['fulfillment.shipped', true],
            ['fulfillment.delivered', true],
          ]);
          const mails = await prisma().notificationLog.findMany({
            where: {
              idempotencyKey: { in: [`shipment_dispatched:${shipmentId}`, `order_delivered:${shipmentId}`] },
            },
            orderBy: { queuedAt: 'asc' },
          });
          expect(mails.map((m) => [m.idempotencyKey.split(':')[0], m.status, m.recipient])).toEqual([
            ['shipment_dispatched', 'sent', 'pagos@example.com'],
            ['order_delivered', 'sent', 'pagos@example.com'],
          ]);

          // ── Devolución (RMA): el cliente la pide, el ERP la inspecciona y se reembolsa ──
          const returnsUrl = `/api/v1/store/orders/${order.id}/returns`;
          const [line] = lines;
          const options = await http().get(`${returnsUrl}/options`).set('X-Cart-Token', token).expect(200);
          expect(options.body).toMatchObject({ orderNumber: order.number, windowDays: 30 });
          expect(options.body.lines[0]).toMatchObject({
            orderLineId: line!.id,
            deliveredQuantity: line!.quantity,
            returnableQuantity: line!.quantity,
            notReturnableReason: null,
          });
          expect(options.body.reasons.map((r: { code: string }) => r.code)).toContain('size_fit');
          await http().get(`${returnsUrl}/options`).set('X-Cart-Token', 'otro-token').expect(404);

          const requestReturn = (key: string | null, body: object) => {
            const req = http().post(returnsUrl).set('X-Cart-Token', token);
            return (key === null ? req : req.set('Idempotency-Key', key)).send(body);
          };
          expect(
            (
              await requestReturn(null, {
                reasonCode: 'size_fit',
                items: [{ orderLineId: line!.id, quantity: 1 }],
              }).expect(422)
            ).body.code,
          ).toBe('idempotency.key_required');
          // Un defecto exige comentario y lo revisa el personal; el cliente puede desistir.
          expect(
            (
              await requestReturn('e2e-return-0001', {
                reasonCode: 'defective',
                items: [{ orderLineId: line!.id, quantity: 1 }],
              }).expect(422)
            ).body.code,
          ).toBe('returns.comment_required');
          const defect = await requestReturn('e2e-return-0002', {
            reasonCode: 'defective',
            items: [{ orderLineId: line!.id, quantity: 1 }],
            comment: 'Llegó con una costura abierta',
          }).expect(201);
          expect(defect.body).toMatchObject({ status: 'requested', approvedAt: null });
          const cancelled = await http()
            .post(`${returnsUrl}/${defect.body.id}/cancel`)
            .set('X-Cart-Token', token)
            .expect(200);
          expect(cancelled.body.status).toBe('cancelled');

          // Talla: se aprueba sola y sale al ERP.
          const sizeBody = { reasonCode: 'size_fit', items: [{ orderLineId: line!.id, quantity: 1 }] };
          const sized = await requestReturn('e2e-return-0003', sizeBody).expect(201);
          const replay = await requestReturn('e2e-return-0003', sizeBody).expect(201);
          expect(replay.headers['idempotent-replayed']).toBe('true');
          expect(replay.body.id).toBe(sized.body.id);
          const returnId = sized.body.id as string;
          const refundCents = sized.body.estimatedRefundCents as number;
          expect(sized.body).toMatchObject({ status: 'approved', shippingRefundCents: 0 });
          expect(refundCents).toBeGreaterThan(0);
          await http().post(`${returnsUrl}/${returnId}/cancel`).set('X-Cart-Token', token).expect(409);
          const requested = await prisma().outboxEvent.findFirstOrThrow({
            where: { eventType: 'ReturnRequested', aggregateId: returnId },
          });
          expect(requested.payload).toMatchObject({
            returnId,
            orderId: order.id,
            reason: { code: 'size_fit', restockable: true },
            items: [{ orderLineId: line!.id, sku: line!.sku, quantity: 1, refundCents }],
          });
          const requestedMail = await prisma().notificationLog.findUniqueOrThrow({
            where: { idempotencyKey: `return_requested:${returnId}` },
          });
          expect(requestedMail.status).toBe('sent');

          // Backoffice: bandeja, permisos y reembolso solo tras la inspección.
          const returnsAgent = await issuer.sign({
            permissions: ['ecommerce:orders.read', 'ecommerce:returns.manage', 'ecommerce:payments.refund'],
          });
          const inbox = await http()
            .get('/api/v1/backoffice/returns')
            .query({ q: String(order.number) })
            .set(as(returnsAgent))
            .expect(200);
          expect(inbox.body.items.map((r: { id: string; status: string }) => [r.id, r.status])).toEqual(
            expect.arrayContaining([
              [returnId, 'approved'],
              [defect.body.id, 'cancelled'],
            ]),
          );
          await http()
            .post(`/api/v1/backoffice/returns/${returnId}/refund`)
            .set(as(manager))
            .send({ version: 0 })
            .expect(403);
          expect(
            (
              await http()
                .post(`/api/v1/backoffice/returns/${returnId}/refund`)
                .set(as(returnsAgent))
                .send({ version: 0 })
                .expect(409)
            ).body.code,
          ).toBe('returns.not_inspected');

          // El ERP recibe el producto y lo inspecciona.
          const inspected = createIntegrationEvent(
            returnInspectedV1,
            { eventId: nextEventId(), occurredAt: new Date() },
            {
              returnId,
              orderId: order.id,
              receiptNumber: `DEV-${sized.body.number}`,
              receivedAt: new Date().toISOString(),
              inspectedAt: new Date().toISOString(),
              items: [
                { orderLineId: line!.id, quantity: 1, condition: 'resellable', accepted: true, notes: null },
              ],
            },
          );
          expect((await deliverFromErp(inspected, 200)).body.outcome).toBe('applied');
          expect((await deliverFromErp(inspected, 200)).body.outcome).toBe('duplicate');
          // El cliente recibe el resultado de la inspección con el monto a reembolsar.
          const inspectedMail = await prisma().notificationLog.findUniqueOrThrow({
            where: { idempotencyKey: `return_inspected:${returnId}` },
          });
          expect(inspectedMail).toMatchObject({ status: 'sent', recipient: 'pagos@example.com' });
          const detail = await http()
            .get(`/api/v1/backoffice/returns/${returnId}`)
            .set(as(returnsAgent))
            .expect(200);
          expect(detail.body).toMatchObject({
            status: 'inspected',
            approvedRefundCents: refundCents,
            receiptNumber: `DEV-${sized.body.number}`,
            email: 'pagos@example.com',
            refund: null,
          });

          const refunded = await http()
            .post(`/api/v1/backoffice/returns/${returnId}/refund`)
            .set(as(returnsAgent))
            .send({ version: detail.body.version })
            .expect(200);
          expect(refunded.body).toMatchObject({ status: 'resolved', refund: { status: 'succeeded' } });
          expect(culqi.refunds.at(-1)).toMatchObject({ amountCents: refundCents });
          const completed = await prisma().outboxEvent.findFirstOrThrow({
            where: { eventType: 'RefundCompleted', aggregateId: returnId },
          });
          expect(completed.payload).toMatchObject({
            returnId,
            orderId: order.id,
            amountCents: refundCents,
            refundId: refunded.body.refund.id,
            items: [{ orderLineId: line!.id, quantity: 1, totalCents: refundCents }],
            shipping: null,
          });
          // Repetir el reembolso no cobra dos veces.
          const refundsBefore = culqi.refunds.length;
          await http()
            .post(`/api/v1/backoffice/returns/${returnId}/refund`)
            .set(as(returnsAgent))
            .send({ version: refunded.body.version })
            .expect(200);
          expect(culqi.refunds).toHaveLength(refundsBefore);

          const mine = await http().get(returnsUrl).set('X-Cart-Token', token).expect(200);
          expect(mine.body.map((r: { id: string; status: string }) => [r.id, r.status])).toEqual(
            expect.arrayContaining([
              [returnId, 'resolved'],
              [defect.body.id, 'cancelled'],
            ]),
          );
          const afterReturn = await http()
            .get(`/api/v1/store/orders/${order.id}`)
            .set('X-Cart-Token', token)
            .expect(200);
          expect(afterReturn.body.paymentStatus).toBe('partially_refunded');

          // ── Cierre: el pedido pasa a completed cuando vence el plazo de devolución ──
          const complete = () =>
            http().get('/api/v1/internal/orders/complete').set('Authorization', `Bearer ${CRON_SECRET}`);
          await http().get('/api/v1/internal/orders/complete').expect(401);
          await complete().expect(200);
          expect((await prisma().order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
            'confirmed',
          );
          // Entregado hace 40 días (plazo de 30): ya no se puede devolver.
          await prisma().orderShipment.updateMany({
            where: { orderId: order.id },
            data: { deliveredAt: new Date(Date.now() - 40 * 86_400_000) },
          });
          expect((await complete().expect(200)).body.completed).toBeGreaterThanOrEqual(1);
          const closed = await http()
            .get(`/api/v1/store/orders/${order.id}`)
            .set('X-Cart-Token', token)
            .expect(200);
          expect(closed.body).toMatchObject({ status: 'completed', paymentStatus: 'partially_refunded' });
          expect(closed.body.completedAt).not.toBeNull();
          const closedEvents = await prisma().orderEvent.findMany({
            where: { orderId: order.id, type: 'order.completed' },
          });
          expect(closedEvents).toHaveLength(1);
          expect((await complete().expect(200)).body.completed).toBe(0);

          // ── El invitado crea su cuenta con ese correo: al verificarlo, el pedido pasa a la cuenta ──
          const signup = await http()
            .post('/api/v1/customers/auth/register')
            .send({
              email: 'Pagos@Example.com',
              password: 'lluvia en barranco',
              firstName: 'Paula',
              lastName: 'Gómez',
              acceptTerms: true,
              acceptPrivacy: true,
            })
            .expect(201);
          const mine2 = () =>
            http()
              .get(`/api/v1/store/orders/${order.id}`)
              .set('Authorization', `Bearer ${signup.body.accessToken}`);
          await mine2().expect(404);
          const verification = sentEmails.filter((m) => m.to === 'pagos@example.com').at(-1)!;
          const verifyToken = new URL(/https:\/\/\S+/.exec(verification.text)![0]).searchParams.get('token')!;
          await http().post('/api/v1/customers/auth/verify-email').send({ token: verifyToken }).expect(204);
          expect((await mine2().expect(200)).body).toMatchObject({ id: order.id, status: 'completed' });
          await http().get(`/api/v1/store/orders/${order.id}`).set('X-Cart-Token', token).expect(404);
          const linkedReturns = await prisma().returnRequest.findMany({ where: { orderId: order.id } });
          expect(linkedReturns.every((r) => r.customerId === signup.body.customerId)).toBe(true);
          const linkedEvent = await prisma().orderEvent.findFirstOrThrow({
            where: { orderId: order.id, type: 'order.linked_to_account' },
          });
          expect(linkedEvent).toMatchObject({
            actorType: 'customer',
            actorId: signup.body.customerId,
            visibleToCustomer: false,
          });
        });

        it('conciliación diaria: cruza los cargos y devoluciones de Culqi con la tienda', async () => {
          const treasury = await issuer.sign({ permissions: ['ecommerce:payments.refund'] });
          const reader = await issuer.sign({ permissions: ['ecommerce:orders.read'] });
          const base = '/api/v1/backoffice/payment-reconciliations';
          const today = limaDate(new Date());
          const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000)
            .toISOString()
            .slice(0, 10);

          // Culqi lista lo mismo que la tienda cobró y devolvió, más un cargo que la tienda no conoce.
          const paid = await prisma().payment.findMany({
            where: { provider: 'culqi', paidAt: { not: null }, providerChargeId: { not: null } },
          });
          const refunded = await prisma().refund.findMany({
            where: { status: 'succeeded', providerRefundId: { not: null }, payment: { provider: 'culqi' } },
          });
          const mirrored = paid.map((payment) => ({
            chargeId: payment.providerChargeId!,
            amountCents: Number(payment.amountCents),
            approved: true,
            createdAt: payment.paidAt!,
            paymentId: payment.id,
            orderNumber: null,
          }));
          culqi.listedCharges = [
            ...mirrored,
            {
              chargeId: 'chr_test_e2eOrphan',
              amountCents: 5_000,
              approved: true,
              createdAt: new Date(),
              paymentId: null,
              orderNumber: null,
            },
          ];
          culqi.listedRefunds = refunded.map((refund) => ({
            refundId: refund.providerRefundId!,
            chargeId:
              paid.find((payment) => payment.id === refund.paymentId)?.providerChargeId ?? 'chr_unknown',
            amountCents: Number(refund.amountCents),
            status: 'completed' as const,
            createdAt: refund.processedAt ?? refund.createdAt,
          }));

          await http().post(base).set(as(reader)).send({ date: today }).expect(403);
          expect(
            (await http().post(base).set(as(treasury)).send({ date: '2999-01-01' }).expect(422)).body.code,
          ).toBe('payments.invalid_reconciliation_date');
          const first = await http().post(base).set(as(treasury)).send({ date: today }).expect(200);
          expect(first.body).toMatchObject({ date: today, status: 'exceptions', runs: 1, version: 0 });
          expect(first.body.summary.gatewayCharges).toBe(mirrored.length + 1);
          const checksOf = (body: { exceptions: { check: string }[] }) => body.exceptions.map((e) => e.check);
          expect(
            (first.body.exceptions as { check: string }[]).filter((e) => e.check.startsWith('charge')),
          ).toEqual([
            expect.objectContaining({
              check: 'charge_not_recorded',
              reference: 'chr_test_e2eOrphan',
              amountCents: 5_000,
              paymentId: null,
            }),
          ]);
          expect(checksOf(first.body)).not.toEqual(
            expect.arrayContaining([
              'refund_not_recorded',
              'refund_amount_mismatch',
              'refund_missing_in_gateway',
            ]),
          );

          // Resuelto en Culqi (el cargo ajeno se devolvió allá): correr de nuevo quita la diferencia.
          culqi.listedCharges = mirrored;
          const second = await http().post(base).set(as(treasury)).send({ date: today }).expect(200);
          expect(second.body).toMatchObject({ runs: 2, version: 1 });
          expect(checksOf(second.body).filter((check) => check.startsWith('charge'))).toEqual([]);
          const notOver = await http()
            .post(`${base}/${today}/review`)
            .set(as(treasury))
            .send({ version: 1, notes: 'Revisado hoy mismo' })
            .expect(422);
          expect(notOver.body.code).toBe('payments.reconciliation_day_not_over');

          // El Cron concilia ayer (sin movimientos en Culqi ni en la tienda).
          culqi.listedCharges = [];
          culqi.listedRefunds = [];
          await http().get('/api/v1/internal/payments/reconcile').expect(401);
          const cron = await http()
            .get('/api/v1/internal/payments/reconcile')
            .set('Authorization', `Bearer ${CRON_SECRET}`)
            .expect(200);
          expect(cron.body).toMatchObject({ date: yesterday, status: 'clean', exceptions: [] });
          await http().post(`${base}/${yesterday}/review`).set(as(treasury)).send({ version: 5 }).expect(409);
          const reviewed = await http()
            .post(`${base}/${yesterday}/review`)
            .set(as(treasury))
            .send({ version: 0 })
            .expect(200);
          expect(reviewed.body).toMatchObject({ status: 'reviewed', version: 1, review: { notes: null } });
          expect((await http().post(base).set(as(treasury)).send({}).expect(409)).body.code).toBe(
            'payments.reconciliation_reviewed',
          );

          // Culqi caído: no se guarda nada y se puede reintentar.
          culqi.listedCharges = null;
          expect(
            (await http().post(base).set(as(treasury)).send({ date: today }).expect(409)).body.code,
          ).toBe('payments.reconciliation_gateway_unavailable');
          culqi.listedCharges = [];

          const list = await http().get(base).set(as(treasury)).query({ from: yesterday }).expect(200);
          expect(
            list.body.items.map((item: { date: string; status: string }) => [item.date, item.status]),
          ).toEqual([
            [today, second.body.status],
            [yesterday, 'reviewed'],
          ]);
          const reviewedOnly = await http()
            .get(base)
            .set(as(treasury))
            .query({ status: 'reviewed', to: yesterday })
            .expect(200);
          expect(reviewedOnly.body.total).toBe(1);
          expect((await http().get(`${base}/${today}`).set(as(treasury)).expect(200)).body.runs).toBe(2);
          await http().get(`${base}/2020-01-01`).set(as(treasury)).expect(404);
          await http().get(`${base}/ayer`).set(as(treasury)).expect(422);
        });
      });
    });
  });

  describe('Libro de Reclamaciones virtual', () => {
    const prisma = () => app.get(PrismaService);
    const BASE = '/api/v1/backoffice/complaints';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const year = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 4);
    let agent: string;
    let orderNumber: string;
    let claimId: string;
    let grievanceId: string;

    const claim = (overrides: Record<string, unknown> = {}) => ({
      kind: 'claim',
      consumer: {
        name: 'Rosa Quispe',
        documentType: 'dni',
        documentNumber: '45678912',
        address: 'Jr. Junín 456, Cusco',
        phone: '987 111 222',
        email: 'Rosa@Example.com',
      },
      good: {
        type: 'product',
        description: 'Polo básico rojo M',
        amountClaimedCents: 4_990,
        orderNumber: '',
      },
      detail: 'Llegó con la costura rota.',
      consumerRequest: 'Cambio por uno nuevo.',
      responseChannel: 'email',
      ...overrides,
    });

    beforeAll(async () => {
      agent = await issuer.sign({ permissions: ['ecommerce:complaints.manage'] });
      const order = await prisma().order.findFirstOrThrow({
        orderBy: { number: 'asc' },
        select: { number: true },
      });
      orderNumber = order.number.toString();
    });

    it('registra la hoja sin cuenta, con correlativo, plazo, constancia y evento al outbox', async () => {
      const noKey = await http().post('/api/v1/store/complaints').send(claim()).expect(422);
      expect(noKey.body.code).toBe('idempotency.key_required');
      const badDocument = await http()
        .post('/api/v1/store/complaints')
        .set('Idempotency-Key', 'complaint-bad-doc-1')
        .send(claim({ consumer: { ...claim().consumer, documentNumber: '123' } }))
        .expect(422);
      expect(badDocument.body.code).toMatch(/^dni\./);

      sentEmails.length = 0;
      const body = claim({ good: { ...claim().good, orderNumber: `#${orderNumber}` } });
      const filed = await http()
        .post('/api/v1/store/complaints')
        .set('Idempotency-Key', 'complaint-e2e-0001')
        .send(body)
        .expect(201);
      expect(filed.headers['cache-control']).toBe('no-store');
      expect(filed.body).toMatchObject({ code: `${year}-000001`, kind: 'claim', acknowledgmentSent: true });
      expect(filed.body.dueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      const replay = await http()
        .post('/api/v1/store/complaints')
        .set('Idempotency-Key', 'complaint-e2e-0001')
        .send(body)
        .expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.code).toBe(filed.body.code);

      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0]).toMatchObject({
        to: 'rosa@example.com',
        subject: `Constancia de tu reclamo N.° ${year}-000001`,
      });
      expect(sentEmails[0]!.text).toContain('Comercial Andina S.A.C. (RUC 20131312955)');
      expect(sentEmails[0]!.text).toContain('INDECOPI');

      const row = await prisma().complaint.findUniqueOrThrow({ where: { code: `${year}-000001` } });
      claimId = row.id;
      expect(row).toMatchObject({
        status: 'filed',
        consumerEmail: 'rosa@example.com',
        consumerPhone: '+51987111222',
        orderNumber,
        version: 1,
      });
      expect(row.orderId).not.toBeNull();
      expect(row.acknowledgmentSentAt).not.toBeNull();
      expect(row.dueAt.toISOString().slice(0, 10)).toBe(filed.body.dueOn);

      const event = await prisma().outboxEvent.findFirstOrThrow({
        where: { aggregateType: 'complaint', aggregateId: claimId },
      });
      expect(event).toMatchObject({ eventType: 'ComplaintFiled', eventVersion: 1, publishedAt: null });
      expect(event.payload).toMatchObject({ code: `${year}-000001`, good: { orderId: row.orderId } });

      const grievance = await http()
        .post('/api/v1/store/complaints')
        .set('Idempotency-Key', 'complaint-e2e-0002')
        .send(
          claim({
            kind: 'grievance',
            good: { type: 'service', description: 'Atención por WhatsApp' },
            responseChannel: 'address',
          }),
        )
        .expect(201);
      expect(grievance.body.code).toBe(`${year}-000002`);
      grievanceId = (await prisma().complaint.findUniqueOrThrow({ where: { code: `${year}-000002` } })).id;
      const counter = await prisma().complaintCounter.findUniqueOrThrow({ where: { year: Number(year) } });
      expect(counter.lastSequence).toBe(2);
    });

    it('el consumidor consulta su hoja con el correlativo y su correo', async () => {
      const other = await http()
        .post('/api/v1/store/complaints/lookup')
        .send({ code: `${year}-000001`, email: 'otra@example.com' })
        .expect(404);
      expect(other.body.code).toBe('complaints.not_found');
      const own = await http()
        .post('/api/v1/store/complaints/lookup')
        .send({ code: `${year}-000001`, email: 'ROSA@example.com' })
        .expect(200);
      expect(own.body).toMatchObject({ code: `${year}-000001`, status: 'filed', response: null });
    });

    it('el backoffice revisa, responde, cierra y reenvía con permisos y versión', async () => {
      await http().get(BASE).expect(401);
      const outsider = await issuer.sign({ permissions: ['ecommerce:orders.read'] });
      await http().get(BASE).set(as(outsider)).expect(403);

      const list = await http().get(BASE).query({ q: 'rosa@' }).set(as(agent)).expect(200);
      expect(list.body).toMatchObject({ page: 1, pageSize: 20, total: 2 });
      expect(list.body.items[0]).toMatchObject({ status: 'filed', deadline: 'on_time' });
      const overdue = await http().get(BASE).query({ deadline: 'overdue' }).set(as(agent)).expect(200);
      expect(overdue.body.total).toBe(0);
      const grievances = await http().get(BASE).query({ kind: 'grievance' }).set(as(agent)).expect(200);
      expect(grievances.body.items.map((i: { id: string }) => i.id)).toEqual([grievanceId]);

      const detail = await http().get(`${BASE}/${claimId}`).set(as(agent)).expect(200);
      expect(detail.body).toMatchObject({
        code: `${year}-000001`,
        consumer: { name: 'Rosa Quispe', documentNumber: '45678912' },
        good: { amountClaimedCents: 4_990 },
        deadline: { state: 'on_time' },
        version: 1,
      });

      const stale = await http()
        .post(`${BASE}/${claimId}/review`)
        .set(as(agent))
        .send({ version: 0 })
        .expect(409);
      expect(stale.body.code).toBe('complaints.version_mismatch');
      await http().post(`${BASE}/${claimId}/review`).set(as(agent)).send({ version: 1 }).expect(200);

      sentEmails.length = 0;
      const answered = await http()
        .post(`${BASE}/${claimId}/response`)
        .set(as(agent))
        .send({ version: 2, response: 'Le enviaremos un polo nuevo sin costo.' })
        .expect(200);
      expect(answered.body).toEqual({ version: 4, responseSent: true });
      expect(sentEmails.map((m) => m.subject)).toEqual([`Respuesta a tu reclamo N.° ${year}-000001`]);
      const again = await http()
        .post(`${BASE}/${claimId}/response`)
        .set(as(agent))
        .send({ version: 4, response: 'Otra' })
        .expect(409);
      expect(again.body.code).toBe('complaints.already_answered');
      await http().post(`${BASE}/${claimId}/close`).set(as(agent)).send({ version: 4 }).expect(200);

      const row = await prisma().complaint.findUniqueOrThrow({ where: { id: claimId } });
      expect(row).toMatchObject({
        status: 'closed',
        respondedByStaffId: '0193a1b2-c3d4-7e5f-8a6b-0000000000aa',
      });
      expect(row.responseSentAt).not.toBeNull();
      // Revisión, respuesta y cierre avisan al ERP (gestión interna del reclamo).
      const updates = await prisma().outboxEvent.findMany({
        where: { eventType: 'ComplaintUpdated', aggregateId: claimId },
        orderBy: { occurredAt: 'asc' },
      });
      expect(updates.map((e) => (e.payload as { status: string; version: number }).status)).toEqual([
        'in_review',
        'answered',
        'closed',
      ]);
      expect(updates.at(-1)?.payload).toMatchObject({ status: 'closed', version: 5 });
      const lookup = await http()
        .post('/api/v1/store/complaints/lookup')
        .send({ code: `${year}-000001`, email: 'rosa@example.com' })
        .expect(200);
      expect(lookup.body).toMatchObject({
        status: 'closed',
        response: 'Le enviaremos un polo nuevo sin costo.',
      });

      sentEmails.length = 0;
      const byAddress = await http()
        .post(`${BASE}/${grievanceId}/response`)
        .set(as(agent))
        .send({ version: 1, response: 'Respuesta enviada a su domicilio.' })
        .expect(200);
      expect(byAddress.body).toEqual({ version: 2, responseSent: false });
      expect(sentEmails).toHaveLength(0);
      const resend = await http().post(`${BASE}/${grievanceId}/response/resend`).set(as(agent)).expect(422);
      expect(resend.body.code).toBe('complaints.response_by_address');
      const ack = await http()
        .post(`${BASE}/${grievanceId}/acknowledgment/resend`)
        .set(as(agent))
        .expect(200);
      expect(ack.body.version).toBe(3);
      expect(sentEmails.map((m) => m.subject)).toEqual([`Constancia de tu queja N.° ${year}-000002`]);
    });

    it('la BD protege la hoja: no se edita lo declarado ni se borra', async () => {
      await expect(
        prisma().$executeRaw`UPDATE complaints SET detail = 'manipulado' WHERE id = ${claimId}::uuid`,
      ).rejects.toThrow();
      await expect(
        prisma().$executeRaw`DELETE FROM complaints WHERE id = ${claimId}::uuid`,
      ).rejects.toThrow();
      expect((await prisma().complaint.findUniqueOrThrow({ where: { id: claimId } })).detail).toBe(
        'Llegó con la costura rota.',
      );
    });
  });

  describe('notificaciones: plantillas, registro, reenvío, rebotes y reintentos', () => {
    const BASE = '/api/v1/backoffice/notifications';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const prisma = () => app.get(PrismaService);
    let agent: string;

    beforeAll(async () => {
      agent = await issuer.sign({ permissions: ['ecommerce:notifications.manage'] });
    });

    it('exige el permiso', async () => {
      const other = await issuer.sign({ permissions: ['ecommerce:orders.read'] });
      await http().get(`${BASE}/templates`).set(as(other)).expect(403);
    });

    it('el pago confirmado dejó su correo en el registro, una sola vez', async () => {
      const rows = await prisma().notificationLog.findMany({
        where: { idempotencyKey: { startsWith: 'order_confirmation:' } },
      });
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((r) => r.idempotencyKey)).size).toBe(rows.length);
      const list = await http()
        .get(`${BASE}/log`)
        .query({ template: 'order_confirmation' })
        .set(as(agent))
        .expect(200);
      expect(list.body.items[0]).toMatchObject({
        template: 'order_confirmation',
        status: 'sent',
        provider: 'resend',
        resendable: true,
      });
      // Los enlaces de un solo uso no se guardan: no se pueden reenviar.
      const verification = await http()
        .get(`${BASE}/log`)
        .query({ template: 'email_verification' })
        .set(as(agent))
        .expect(200);
      expect(verification.body.items[0]).toMatchObject({ resendable: false });
      const detail = await http()
        .get(`${BASE}/log/${verification.body.items[0].id}`)
        .set(as(agent))
        .expect(200);
      expect(detail.body.variables).toBeNull();
      const notResendable = await http()
        .post(`${BASE}/log/${verification.body.items[0].id}/resend`)
        .set(as(agent))
        .expect(422);
      expect(notResendable.body.code).toBe('notifications.not_resendable');
    });

    it('plantillas: integradas, versión nueva validada, vista previa, activar y desactivar', async () => {
      const list = await http().get(`${BASE}/templates`).set(as(agent)).expect(200);
      expect(list.body.map((t: { code: string }) => t.code)).toEqual(
        expect.arrayContaining(['order_confirmation', 'order_cancelled', 'complaint_acknowledgment']),
      );
      const invalid = await http()
        .post(`${BASE}/templates/order_cancelled/versions`)
        .set(as(agent))
        .send({ subject: 'Pedido cancelado', bodyHtml: '<p>Hola</p>', bodyText: 'Hola' })
        .expect(422);
      expect(invalid.body.code).toBe('notifications.missing_variables');

      const content = {
        subject: 'Tu pedido {{orderNumber}} fue cancelado',
        bodyHtml: '<p>Hola {{customerName}}, cancelamos tu pedido {{orderNumber}}.</p>',
        bodyText: 'Hola {{customerName}}, cancelamos tu pedido {{orderNumber}}.',
      };
      const created = await http()
        .post(`${BASE}/templates/order_cancelled/versions`)
        .set(as(agent))
        .send(content)
        .expect(201);
      expect(created.body).toMatchObject({ contentSource: 'version', activeVersionNumber: 1 });
      const preview = await http()
        .post(`${BASE}/templates/order_cancelled/preview`)
        .set(as(agent))
        .send({ variables: { customerName: '<Ana>', orderNumber: '#10001' } })
        .expect(200);
      expect(preview.body.subject).toBe('Tu pedido #10001 fue cancelado');
      expect(preview.body.html).toContain('&lt;Ana&gt;');

      // Vuelve a la integrada; las versiones quedan para la historia.
      const builtin = await http()
        .post(`${BASE}/templates/order_cancelled/activate`)
        .set(as(agent))
        .send({ versionNumber: null })
        .expect(200);
      expect(builtin.body).toMatchObject({ contentSource: 'builtin', activeVersionNumber: null });
      expect(builtin.body.versions).toHaveLength(1);

      const mandatory = await http()
        .post(`${BASE}/templates/order_confirmation/disable`)
        .set(as(agent))
        .expect(422);
      expect(mandatory.body.code).toBe('notifications.template_mandatory');
      await http().post(`${BASE}/templates/order_cancelled/disable`).set(as(agent)).expect(200);
      await http().post(`${BASE}/templates/order_cancelled/enable`).set(as(agent)).expect(200);
      await http().get(`${BASE}/templates/no-existe`).set(as(agent)).expect(404);
    });

    it('reenvía un correo con sus variables guardadas', async () => {
      const row = await prisma().notificationLog.findFirstOrThrow({
        where: { idempotencyKey: { startsWith: 'order_confirmation:' } },
      });
      sentEmails.length = 0;
      const resent = await http().post(`${BASE}/log/${row.id}/resend`).set(as(agent)).expect(200);
      expect(resent.body.status).toBe('sent');
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0]!.to).toBe(row.recipient);
    });

    it('webhook de Resend: firma, rebote duro y lista de supresión', async () => {
      const row = await prisma().notificationLog.findFirstOrThrow({
        where: { idempotencyKey: { startsWith: 'order_confirmation:' }, providerMessageId: { not: null } },
      });
      const body = JSON.stringify({
        type: 'email.bounced',
        created_at: new Date().toISOString(),
        data: {
          email_id: row.providerMessageId,
          to: [row.recipient],
          bounce: { type: 'Permanent', subType: 'General', message: 'Mailbox does not exist' },
        },
      });
      const ts = Math.floor(Date.now() / 1000);
      const post = (signature: string) =>
        http()
          .post('/api/v1/notifications/resend/webhook')
          .set('Content-Type', 'application/json')
          .set('svix-id', 'msg_e2e_1')
          .set('svix-timestamp', String(ts))
          .set('svix-signature', signature)
          .send(body);
      await post('v1,firma-falsa').expect(401);
      const applied = await post(signSvix(RESEND_WEBHOOK_SECRET, 'msg_e2e_1', ts, body)).expect(200);
      expect(applied.body).toEqual({ result: 'applied' });
      expect(await prisma().notificationLog.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        status: 'bounced',
      });
      const suppressed = await http()
        .get(`${BASE}/suppressions`)
        .query({ q: row.recipient })
        .set(as(agent))
        .expect(200);
      expect(suppressed.body.items[0]).toMatchObject({ address: row.recipient, reason: 'hard_bounce' });

      // Mientras rebote, los transaccionales no salen; quitarla de la lista los vuelve a habilitar.
      const blocked = await http().post(`${BASE}/log/${row.id}/resend`).set(as(agent)).expect(200);
      expect(blocked.body.status).toBe('suppressed');
      await http().delete(`${BASE}/suppressions/${suppressed.body.items[0].id}`).set(as(agent)).expect(204);
      await http().delete(`${BASE}/suppressions/${suppressed.body.items[0].id}`).set(as(agent)).expect(404);
    });

    it('supresión manual: dirección válida y sin duplicados', async () => {
      const added = await http()
        .post(`${BASE}/suppressions`)
        .set(as(agent))
        .send({ address: ' Baja@Example.com ' })
        .expect(201);
      expect(added.body).toMatchObject({ address: 'baja@example.com', reason: 'manual' });
      const again = await http()
        .post(`${BASE}/suppressions`)
        .set(as(agent))
        .send({ address: 'baja@example.com' })
        .expect(409);
      expect(again.body.code).toBe('notifications.already_suppressed');
      const invalid = await http()
        .post(`${BASE}/suppressions`)
        .set(as(agent))
        .send({ address: 'no-es-correo' })
        .expect(422);
      expect(invalid.body.code).toBe('notifications.invalid_address');
    });

    it('un envío fallido se reintenta con el Cron', async () => {
      const row = await prisma().notificationLog.findFirstOrThrow({
        where: { idempotencyKey: { startsWith: 'order_confirmation:' } },
      });
      failEmails = true;
      const failed = await http().post(`${BASE}/log/${row.id}/resend`).set(as(agent)).expect(200);
      failEmails = false;
      expect(failed.body.status).toBe('failed');
      const retryId = failed.body.logId as string;
      await prisma().notificationLog.update({ where: { id: retryId }, data: { nextAttemptAt: new Date(0) } });

      await http().get('/api/v1/internal/notifications/retry').expect(401);
      const retried = await http()
        .get('/api/v1/internal/notifications/retry')
        .set('Authorization', `Bearer ${CRON_SECRET}`)
        .expect(200);
      expect(retried.body).toMatchObject({ processed: 1, sent: 1 });
      expect(await prisma().notificationLog.findUniqueOrThrow({ where: { id: retryId } })).toMatchObject({
        status: 'sent',
        attempts: 2,
        nextAttemptAt: null,
      });
    });
  });

  describe('derechos ARCO: exportación, eliminación de la cuenta y bandeja', () => {
    const prisma = () => app.get(PrismaService);
    const PASSWORD = 'neblina sobre el malecon';
    const EMAIL = 'arco.titular@correo.pe';
    const BASE = '/api/v1/backoffice/data-requests';
    let accessToken: string;
    let customerId: string;
    let officer: string;
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const order = (data: {
      customerId: string | null;
      email: string;
      fulfillment: 'shipped' | 'delivered';
    }) =>
      prisma().order.create({
        data: {
          customerId: data.customerId,
          email: data.email,
          phone: '+51987654321',
          customerName: 'Titular ARCO',
          status: 'confirmed',
          paymentStatus: 'paid',
          fulfillmentStatus: data.fulfillment,
          itemsSubtotalCents: 2_490n,
          totalCents: 2_490n,
          paidAt: new Date(),
          ip: '190.0.0.9',
          invoiceData: {
            create: {
              kind: 'boleta',
              documentType: 'dni',
              documentNumber: '45678912',
              name: 'Titular ARCO',
              email: data.email,
            },
          },
        },
      });

    beforeAll(async () => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: EMAIL,
          password: PASSWORD,
          firstName: 'Titular',
          lastName: 'ARCO',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      ({ accessToken, customerId } = res.body);
      officer = await issuer.sign({ permissions: ['ecommerce:customers.data_requests'] });
    });

    it('el titular descarga sus datos y la descarga queda registrada', async () => {
      const res = await http().get('/api/v1/customers/me/data-export').set(as(accessToken)).expect(200);
      expect(res.headers['content-disposition']).toBe('attachment; filename="mis-datos.json"');
      expect(res.body).toMatchObject({
        subject: { customerId, email: EMAIL },
        profile: { email: EMAIL, firstName: 'Titular', lastName: 'ARCO', status: 'active' },
        orders: [],
      });
      expect(res.body.consents.length).toBeGreaterThanOrEqual(2);
      expect(await prisma().dataSubjectRequest.findFirstOrThrow({ where: { customerId } })).toMatchObject({
        type: 'access',
        channel: 'self_service',
        status: 'completed',
      });
    });

    it('eliminar la cuenta pide la contraseña y espera a que terminen los pedidos', async () => {
      const shipped = await order({ customerId, email: EMAIL, fulfillment: 'shipped' });
      const del = (password: string, status: number) =>
        http().post('/api/v1/customers/me/deletion').set(as(accessToken)).send({ password }).expect(status);
      expect((await del('otra clave', 422)).body.code).toBe('customers.wrong_password');
      expect((await del(PASSWORD, 409)).body).toMatchObject({
        code: 'customers.cancellation_blocked',
        details: { ordersInProgress: [Number(shipped.number)] },
      });

      await prisma().order.update({ where: { id: shipped.id }, data: { fulfillmentStatus: 'delivered' } });
      // Un pedido de invitado con el mismo correo también es del titular.
      const guest = await order({ customerId: null, email: EMAIL.toUpperCase(), fulfillment: 'delivered' });
      const done = await http()
        .post('/api/v1/customers/me/deletion')
        .set(as(accessToken))
        .send({ password: PASSWORD, reason: 'Ya no compro' })
        .expect(200);
      expect(done.headers['set-cookie']).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^shop_refresh=;/),
          expect.stringMatching(/^shop_csrf=;/),
        ]),
      );
      const replacement = `anonimizado+${customerId}@anonimizado.invalid`;
      expect(await prisma().customer.findUniqueOrThrow({ where: { id: customerId } })).toMatchObject({
        email: replacement,
        firstName: 'Anonimizado',
        phone: null,
        status: 'anonymized',
      });
      expect(await prisma().customerCredential.count({ where: { customerId } })).toBe(0);
      for (const id of [shipped.id, guest.id]) {
        const row = await prisma().order.findUniqueOrThrow({ where: { id }, include: { invoiceData: true } });
        expect(row).toMatchObject({ email: replacement, phone: null, customerName: 'Anonimizado', ip: null });
        expect(row.invoiceData).toMatchObject({
          documentNumber: '45678912',
          name: 'Titular ARCO',
          email: null,
        });
      }
      const event = await prisma().outboxEvent.findFirstOrThrow({
        where: { eventType: 'CustomerAnonymized' },
      });
      expect(event.payload).toMatchObject({ customerId, orderIds: [shipped.id, guest.id] });
      expect(
        await prisma().dataSubjectRequest.findUniqueOrThrow({ where: { id: done.body.requestId } }),
      ).toMatchObject({ type: 'cancellation', status: 'completed', email: EMAIL, details: 'Ya no compro' });

      await http()
        .post('/api/v1/customers/auth/login')
        .send({ email: EMAIL, password: PASSWORD })
        .expect(401);
      await http().get('/api/v1/customers/me').set(as(accessToken)).expect(404);
    });

    it('el personal registra, atiende y deniega solicitudes de otros canales', async () => {
      await http()
        .get(BASE)
        .set(as(await issuer.sign({ permissions: [] })))
        .expect(403);
      const registered = await http()
        .post(BASE)
        .set(as(officer))
        .send({ type: 'access', email: 'Otra.Persona@correo.pe', details: 'Pidió sus datos por correo' })
        .expect(201);
      expect(registered.body).toMatchObject({ status: 'received', version: 0, customerId: null });
      const id = registered.body.id as string;

      const list = await http().get(`${BASE}?type=access&q=otra`).set(as(officer)).expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [{ id, email: 'otra.persona@correo.pe', overdue: false }],
      });
      expect((await http().get(`${BASE}?overdue=true`).set(as(officer)).expect(200)).body.total).toBe(0);
      expect((await http().get(`${BASE}/${id}`).set(as(officer)).expect(200)).body).toMatchObject({
        channel: 'staff',
        details: 'Pidió sus datos por correo',
        version: 0,
      });
      expect((await http().get(`${BASE}/${id}/export`).set(as(officer)).expect(200)).body).toMatchObject({
        subject: { customerId: null, email: 'otra.persona@correo.pe' },
        profile: null,
      });

      expect(
        (await http().post(`${BASE}/${id}/start`).set(as(officer)).send({ version: 3 }).expect(409)).body
          .code,
      ).toBe('customers.request_version_mismatch');
      await http().post(`${BASE}/${id}/start`).set(as(officer)).send({ version: 0 }).expect(200);
      expect(
        (
          await http()
            .post(`${BASE}/${id}/complete`)
            .set(as(officer))
            .send({ version: 1, response: 'Le enviamos sus datos por correo' })
            .expect(200)
        ).body,
      ).toMatchObject({ status: 'completed', version: 2 });
      expect(
        (
          await http()
            .post(`${BASE}/${id}/reject`)
            .set(as(officer))
            .send({ version: 2, response: 'No procede' })
            .expect(409)
        ).body.code,
      ).toBe('customers.request_not_open');

      // Cancelación de alguien sin cuenta ni pedidos pagados: se atiende sin evento al ERP.
      const before = await prisma().outboxEvent.count({ where: { eventType: 'CustomerAnonymized' } });
      const cancellation = await http()
        .post(BASE)
        .set(as(officer))
        .send({ type: 'cancellation', email: 'sin.pedidos@correo.pe' })
        .expect(201);
      await http()
        .post(`${BASE}/${cancellation.body.id}/complete`)
        .set(as(officer))
        .send({ version: 0, response: 'No había datos que anonimizar' })
        .expect(200);
      expect(await prisma().outboxEvent.count({ where: { eventType: 'CustomerAnonymized' } })).toBe(before);
      await http().get(`${BASE}/0193a1b2-c3d4-7e5f-8a6b-0000000aa999`).set(as(officer)).expect(404);
    });
  });

  describe('reseñas de producto: compra verificada, moderación, valoración y solicitud por correo', () => {
    const prisma = () => app.get(PrismaService);
    const REVIEWED = '0193a1b2-c3d4-7e5f-8a6b-00000000f001';
    const REQUESTED = '0193a1b2-c3d4-7e5f-8a6b-00000000f002';
    const MODERATE = 'ecommerce:reviews.moderate';
    const DAY = 86_400_000;
    const BODY = 'La tela es suave y no se encogió después de varias lavadas.';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    let author: { token: string; id: string };
    let reader: { token: string; id: string };
    let moderator: string;
    let reviewId = '';

    const register = async (email: string, firstName: string, lastName: string) => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email,
          password: 'brisa marina en chorrillos',
          firstName,
          lastName,
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      return { token: res.body.accessToken as string, id: res.body.customerId as string };
    };

    /** Pedido pagado del cliente, entregado hace `daysAgo` días, con una línea por producto. */
    const deliveredOrder = async (customerId: string, productIds: string[], daysAgo: number) => {
      const deliveredAt = new Date(Date.now() - daysAgo * DAY);
      const order = await prisma().order.create({
        data: {
          customerId,
          email: 'resenas.autora@correo.pe',
          customerName: 'Rosa Huamán',
          status: 'confirmed',
          paymentStatus: 'paid',
          fulfillmentStatus: 'delivered',
          itemsSubtotalCents: 5_000n,
          totalCents: 5_000n,
          paidAt: deliveredAt,
          lines: {
            create: productIds.map((productId, position) => ({
              productId,
              position,
              sku: `RES-${position}`,
              productTitle: 'Producto reseñado',
              variantTitle: 'M / Azul',
              quantity: 1,
              unitPriceCents: 2_500n,
              lineSubtotalCents: 2_500n,
              totalCents: 2_500n,
            })),
          },
        },
        include: { lines: true },
      });
      await prisma().orderShipment.create({
        data: {
          id: crypto.randomUUID(),
          orderId: order.id,
          number: `WEB-${order.number}-1`,
          status: 'delivered',
          dispatchedAt: new Date(deliveredAt.getTime() - DAY),
          deliveredAt,
          items: order.lines.map((line) => ({ orderLineId: line.id, sku: line.sku, quantity: 1 })),
        },
      });
      return order;
    };

    beforeAll(async () => {
      const publishedAt = new Date();
      for (const [id, slug] of [
        [REVIEWED, 'polo-con-resenas'],
        [REQUESTED, 'short-por-resenar'],
      ] as const) {
        await prisma().product.create({
          data: { id, title: `Ficha ${slug}`, slug, publicationStatus: 'published', publishedAt },
        });
      }
      author = await register('resenas.autora@correo.pe', 'Rosa', 'huamán');
      reader = await register('resenas.lector@correo.pe', 'Pedro', 'Salas');
      moderator = await issuer.sign({ permissions: [MODERATE] });
      await deliveredOrder(author.id, [REVIEWED], 2);
    });

    it('el comprador ve lo que recibió y escribe su reseña, que espera moderación', async () => {
      const pending = await http()
        .get('/api/v1/customers/me/reviews/pending')
        .set(as(author.token))
        .expect(200);
      expect(pending.body).toEqual([
        expect.objectContaining({ productId: REVIEWED, slug: 'polo-con-resenas', variantTitle: 'M / Azul' }),
      ]);

      const invalid = await http()
        .post('/api/v1/customers/me/reviews')
        .set(as(author.token))
        .send({ productId: REVIEWED, rating: 5, body: 'Corto' })
        .expect(422);
      expect(invalid.body.code).toBe('reviews.invalid_review');

      const res = await http()
        .post('/api/v1/customers/me/reviews')
        .set(as(author.token))
        .send({
          productId: REVIEWED,
          rating: 5,
          title: 'Muy buena tela',
          body: `${BODY} Más info en www.mi-blog.pe`,
          fit: 'small',
          aspects: [{ aspect: 'quality', rating: 5 }],
        })
        .expect(201);
      reviewId = res.body.id;
      expect(res.body).toMatchObject({ status: 'pending', rating: 5, variantTitle: 'M / Azul', version: 0 });

      const again = await http()
        .post('/api/v1/customers/me/reviews')
        .set(as(author.token))
        .send({ productId: REVIEWED, rating: 4 })
        .expect(409);
      expect(again.body.code).toBe('reviews.already_reviewed');

      const notBuyer = await http()
        .post('/api/v1/customers/me/reviews')
        .set(as(reader.token))
        .send({ productId: REVIEWED, rating: 1 })
        .expect(422);
      expect(notBuyer.body.code).toBe('reviews.not_verified_purchase');

      const store = await http().get('/api/v1/store/products/polo-con-resenas/reviews').expect(200);
      expect(store.body).toMatchObject({ total: 0, items: [], summary: { count: 0, average: null } });
      await http().get('/api/v1/store/products/no-existe/reviews').expect(404);
    });

    it('el moderador la ve con las marcas y la publica; la valoración se recalcula', async () => {
      await http()
        .get('/api/v1/backoffice/reviews')
        .set(as(await issuer.sign()))
        .expect(403);
      const inbox = await http()
        .get('/api/v1/backoffice/reviews?status=pending')
        .set(as(moderator))
        .expect(200);
      expect(inbox.body.items).toEqual([
        expect.objectContaining({ id: reviewId, flags: ['link'], customerEmail: 'resenas.autora@correo.pe' }),
      ]);
      const alerts = await http().get('/api/v1/backoffice/staff-alerts').set(as(moderator)).expect(200);
      expect(alerts.body.alerts).toEqual([
        expect.objectContaining({ code: 'reviews.to_moderate', count: 1 }),
      ]);

      const stale = await http()
        .post(`/api/v1/backoffice/reviews/${reviewId}/approve`)
        .set(as(moderator))
        .send({ version: 3 })
        .expect(409);
      expect(stale.body.code).toBe('reviews.version_mismatch');
      const approved = await http()
        .post(`/api/v1/backoffice/reviews/${reviewId}/approve`)
        .set(as(moderator))
        .send({ version: 0 })
        .expect(200);
      expect(approved.body).toMatchObject({ status: 'approved', version: 1 });

      const store = await http().get('/api/v1/store/products/polo-con-resenas/reviews').expect(200);
      expect(store.headers['cache-control']).toContain('s-maxage=60');
      expect(store.body).toMatchObject({
        total: 1,
        summary: {
          count: 1,
          average: 5,
          bayesian: 4.273,
          histogram: { '5': 1 },
          fit: { small: 1, verdict: 'small' },
        },
        items: [{ id: reviewId, displayName: 'Rosa H.', isVerifiedPurchase: true, variantTitle: 'M / Azul' }],
      });
      const product = await http().get('/api/v1/store/products/polo-con-resenas').expect(200);
      expect(product.body.rating).toMatchObject({ count: 1, average: 5, histogram: { '5': 1 } });
    });

    it('otro cliente vota y reporta; el reporte la deja visible para revisión', async () => {
      const own = await http()
        .put(`/api/v1/store/reviews/${reviewId}/vote`)
        .set(as(author.token))
        .send({ helpful: true })
        .expect(422);
      expect(own.body.code).toBe('reviews.own_review');
      const vote = await http()
        .put(`/api/v1/store/reviews/${reviewId}/vote`)
        .set(as(reader.token))
        .send({ helpful: true })
        .expect(200);
      expect(vote.body).toEqual({ helpfulYes: 1, helpfulNo: 0 });
      const changed = await http()
        .put(`/api/v1/store/reviews/${reviewId}/vote`)
        .set(as(reader.token))
        .send({ helpful: false })
        .expect(200);
      expect(changed.body).toEqual({ helpfulYes: 0, helpfulNo: 1 });
      await http().delete(`/api/v1/store/reviews/${reviewId}/vote`).set(as(reader.token)).expect(200);
      await http().put(`/api/v1/store/reviews/${reviewId}/vote`).send({ helpful: true }).expect(401);

      await http()
        .post(`/api/v1/store/reviews/${reviewId}/reports`)
        .set(as(reader.token))
        .send({ reason: 'spam' })
        .expect(204);
      const twice = await http()
        .post(`/api/v1/store/reviews/${reviewId}/reports`)
        .set(as(reader.token))
        .send({ reason: 'fake' })
        .expect(409);
      expect(twice.body.code).toBe('reviews.already_reported');

      const store = await http().get('/api/v1/store/products/polo-con-resenas/reviews').expect(200);
      expect(store.body.total).toBe(1);
      const detail = await http()
        .get(`/api/v1/backoffice/reviews/${reviewId}`)
        .set(as(moderator))
        .expect(200);
      expect(detail.body).toMatchObject({
        status: 'flagged',
        version: 2,
        reports: [{ reason: 'spam', status: 'open' }],
      });
      const reported = await http()
        .get('/api/v1/backoffice/reviews?reported=true')
        .set(as(moderator))
        .expect(200);
      expect(reported.body.items.map((item: { id: string }) => item.id)).toEqual([reviewId]);
    });

    it('la tienda responde y el moderador la rechaza: sale de la valoración y el autor ve el motivo', async () => {
      const answer = await http()
        .put(`/api/v1/backoffice/reviews/${reviewId}/response`)
        .set(as(moderator))
        .send({ version: 2, body: '¡Gracias por tu compra, Rosa!' })
        .expect(200);
      expect(answer.body.response.body).toBe('¡Gracias por tu compra, Rosa!');
      const rejected = await http()
        .post(`/api/v1/backoffice/reviews/${reviewId}/reject`)
        .set(as(moderator))
        .send({ version: 3, code: 'unrelated' })
        .expect(200);
      expect(rejected.body.status).toBe('rejected');

      const detail = await http()
        .get(`/api/v1/backoffice/reviews/${reviewId}`)
        .set(as(moderator))
        .expect(200);
      expect(detail.body.reports).toEqual([expect.objectContaining({ status: 'upheld' })]);
      const store = await http().get('/api/v1/store/products/polo-con-resenas/reviews').expect(200);
      expect(store.body).toMatchObject({ total: 0, summary: { count: 0, bayesian: null } });
      const mine = await http().get('/api/v1/customers/me/reviews').set(as(author.token)).expect(200);
      expect(mine.body).toEqual([
        expect.objectContaining({ id: reviewId, status: 'rejected', rejectionReason: expect.any(String) }),
      ]);
    });

    it('el autor la corrige (vuelve a moderación) y el moderador ajusta m y C', async () => {
      const edited = await http()
        .put(`/api/v1/customers/me/reviews/${reviewId}`)
        .set(as(author.token))
        .send({ version: 4, rating: 4, body: BODY })
        .expect(200);
      expect(edited.body).toMatchObject({ status: 'pending', rating: 4, rejectionReason: null, version: 5 });
      await http()
        .post(`/api/v1/backoffice/reviews/${reviewId}/approve`)
        .set(as(moderator))
        .send({ version: 5 })
        .expect(200);

      const settings = await http()
        .get('/api/v1/backoffice/reviews/rating-settings')
        .set(as(moderator))
        .expect(200);
      expect(settings.body.settings).toEqual([expect.objectContaining({ scope: 'global', meanRating: 4.2 })]);
      const set = await http()
        .put('/api/v1/backoffice/reviews/rating-settings/global')
        .set(as(moderator))
        .send({ meanRating: 3.5, confidenceWeight: 1 })
        .expect(200);
      expect(set.body.recomputed).toBeGreaterThanOrEqual(1);
      const store = await http().get('/api/v1/store/products/polo-con-resenas/reviews').expect(200);
      expect(store.body.summary).toMatchObject({ count: 1, average: 4, bayesian: 3.75 });
      await http().delete('/api/v1/backoffice/reviews/rating-settings/global').set(as(moderator)).expect(422);
      await http()
        .put('/api/v1/backoffice/reviews/rating-settings/global')
        .set(as(moderator))
        .send({ meanRating: 4.2, confidenceWeight: 10 })
        .expect(200);

      const sorted = await http().get('/api/v1/store/products?sort=rating&pageSize=100').expect(200);
      expect(sorted.body.sort).toBe('rating');
    });

    it('el Cron pide reseñar lo entregado hace 5 días, una sola vez por pedido', async () => {
      const order = await deliveredOrder(author.id, [REQUESTED, REVIEWED], 6);
      await deliveredOrder(author.id, [REQUESTED], 2);
      await http().get('/api/v1/internal/reviews/requests').expect(401);
      const run = await http()
        .get('/api/v1/internal/reviews/requests')
        .set('Authorization', `Bearer ${CRON_SECRET}`)
        .expect(200);
      expect(run.body).toEqual({ candidates: 1, sent: 1, skipped: 0, failed: 0 });
      const mail = await prisma().notificationLog.findUniqueOrThrow({
        where: { idempotencyKey: `review_request:${order.id}` },
      });
      expect(mail).toMatchObject({ recipient: 'resenas.autora@correo.pe', status: 'sent' });
      // Solo lo que aún no reseñó.
      expect((mail.variables as { products: { title: string }[] }).products).toEqual([
        expect.objectContaining({ title: 'Ficha short-por-resenar' }),
      ]);
      const again = await http()
        .get('/api/v1/internal/reviews/requests')
        .set('Authorization', `Bearer ${CRON_SECRET}`)
        .expect(200);
      expect(again.body.candidates).toBe(0);
    });

    it('la reseña entra en la descarga ARCO y el autor la puede retirar', async () => {
      const exported = await http().get('/api/v1/customers/me/data-export').set(as(author.token)).expect(200);
      expect(exported.body.reviews).toEqual([
        expect.objectContaining({ product: 'Ficha polo-con-resenas', rating: 4, status: 'approved' }),
      ]);
      await http()
        .delete(`/api/v1/customers/me/reviews/${reviewId}?version=0`)
        .set(as(author.token))
        .expect(409);
      await http()
        .delete(`/api/v1/customers/me/reviews/${reviewId}?version=6`)
        .set(as(author.token))
        .expect(204);
      const store = await http().get('/api/v1/store/products/polo-con-resenas/reviews').expect(200);
      expect(store.body.summary.count).toBe(0);
    });
  });

  describe('preguntas y respuestas de producto: moderación, respuesta de la tienda y de compradores', () => {
    const prisma = () => app.get(PrismaService);
    const PRODUCT_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000f101';
    const SLUG = 'polera-con-preguntas';
    const MODERATE = 'ecommerce:reviews.moderate';
    const QUESTION = '¿La talla M le queda a alguien de 1,70 m? Escríbanme a marta@correo.pe';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    let asker: { token: string; id: string };
    let buyer: { token: string; id: string };
    let moderator: string;
    let questionId = '';
    let buyerAnswerId = '';

    const register = async (email: string, firstName: string, lastName: string) => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email,
          password: 'brisa marina en chorrillos',
          firstName,
          lastName,
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      return { token: res.body.accessToken as string, id: res.body.customerId as string };
    };

    beforeAll(async () => {
      await prisma().product.create({
        data: {
          id: PRODUCT_ID,
          title: 'Polera con preguntas',
          slug: SLUG,
          publicationStatus: 'published',
          publishedAt: new Date(),
        },
      });
      asker = await register('preguntas.autora@correo.pe', 'Marta', 'ríos');
      buyer = await register('preguntas.compradora@correo.pe', 'Lucía', 'Paz');
      moderator = await issuer.sign({ permissions: [MODERATE] });
      const deliveredAt = new Date(Date.now() - 86_400_000);
      const order = await prisma().order.create({
        data: {
          customerId: buyer.id,
          email: 'preguntas.compradora@correo.pe',
          customerName: 'Lucía Paz',
          status: 'confirmed',
          paymentStatus: 'paid',
          fulfillmentStatus: 'delivered',
          itemsSubtotalCents: 5_000n,
          totalCents: 5_000n,
          paidAt: deliveredAt,
          lines: {
            create: [
              {
                productId: PRODUCT_ID,
                position: 0,
                sku: 'PREG-0',
                productTitle: 'Polera con preguntas',
                quantity: 1,
                unitPriceCents: 5_000n,
                lineSubtotalCents: 5_000n,
                totalCents: 5_000n,
              },
            ],
          },
        },
        include: { lines: true },
      });
      await prisma().orderShipment.create({
        data: {
          id: crypto.randomUUID(),
          orderId: order.id,
          number: `WEB-${order.number}-1`,
          status: 'delivered',
          dispatchedAt: new Date(deliveredAt.getTime() - 86_400_000),
          deliveredAt,
          items: order.lines.map((line) => ({ orderLineId: line.id, sku: line.sku, quantity: 1 })),
        },
      });
    });

    it('un cliente pregunta; la pregunta espera moderación con sus marcas', async () => {
      await http().post(`/api/v1/store/products/${SLUG}/questions`).send({ body: QUESTION }).expect(401);
      const short = await http()
        .post(`/api/v1/store/products/${SLUG}/questions`)
        .set(as(asker.token))
        .send({ body: '¿Talla?' })
        .expect(422);
      expect(short.body.code).toBe('questions.invalid_question');
      await http()
        .post('/api/v1/store/products/no-existe/questions')
        .set(as(asker.token))
        .send({ body: QUESTION })
        .expect(404);
      const res = await http()
        .post(`/api/v1/store/products/${SLUG}/questions`)
        .set(as(asker.token))
        .send({ body: QUESTION })
        .expect(201);
      questionId = res.body.id;
      expect(res.body).toMatchObject({ status: 'pending', productSlug: SLUG, version: 0, answers: [] });

      const store = await http().get(`/api/v1/store/products/${SLUG}/questions`).expect(200);
      expect(store.headers['cache-control']).toContain('s-maxage=60');
      expect(store.body).toMatchObject({ productId: PRODUCT_ID, total: 0, items: [], sort: 'recent' });
      const mine = await http().get('/api/v1/customers/me/questions').set(as(asker.token)).expect(200);
      expect(mine.body).toEqual([expect.objectContaining({ id: questionId, status: 'pending' })]);
    });

    it('la tienda responde: publica la pregunta y la respuesta y avisa por correo', async () => {
      await http()
        .get('/api/v1/backoffice/questions')
        .set(as(await issuer.sign()))
        .expect(403);
      const inbox = await http()
        .get(`/api/v1/backoffice/questions?status=pending&productId=${PRODUCT_ID}`)
        .set(as(moderator))
        .expect(200);
      expect(inbox.body.items).toEqual([
        expect.objectContaining({
          id: questionId,
          flags: ['personal_data'],
          customerEmail: 'preguntas.autora@correo.pe',
          displayName: 'Marta R.',
        }),
      ]);
      const alerts = await http().get('/api/v1/backoffice/staff-alerts').set(as(moderator)).expect(200);
      expect(alerts.body.alerts).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'questions.to_handle', count: 1 })]),
      );

      const stale = await http()
        .post(`/api/v1/backoffice/questions/${questionId}/answers`)
        .set(as(moderator))
        .send({ version: 4, body: 'Sí, la M es para 1,68 a 1,74 m.' })
        .expect(409);
      expect(stale.body.code).toBe('questions.version_mismatch');
      const answered = await http()
        .post(`/api/v1/backoffice/questions/${questionId}/answers`)
        .set(as(moderator))
        .send({ version: 0, body: 'Sí, la M es para 1,68 a 1,74 m.' })
        .expect(200);
      expect(answered.body).toMatchObject({
        status: 'approved',
        version: 1,
        answers: [
          expect.objectContaining({ authorType: 'staff', displayName: 'Tienda', status: 'approved' }),
        ],
      });

      const store = await http().get(`/api/v1/store/products/${SLUG}/questions`).expect(200);
      expect(store.body.items).toEqual([
        expect.objectContaining({
          id: questionId,
          displayName: 'Marta R.',
          answers: [expect.objectContaining({ isStore: true, body: 'Sí, la M es para 1,68 a 1,74 m.' })],
        }),
      ]);
      const mails = await prisma().notificationLog.findMany({
        where: {
          recipient: 'preguntas.autora@correo.pe',
          idempotencyKey: { startsWith: 'question_answered:' },
        },
      });
      expect(mails).toEqual([expect.objectContaining({ status: 'sent' })]);
    });

    it('responde una compradora verificada; se publica al moderarla', async () => {
      const body = { body: 'Mido 1,71 y la M me quedó perfecta.' };
      const stranger = await register('preguntas.curioso@correo.pe', 'Raúl', 'Vega');
      const notBuyer = await http()
        .post(`/api/v1/store/questions/${questionId}/answers`)
        .set(as(stranger.token))
        .send(body)
        .expect(422);
      expect(notBuyer.body.code).toBe('questions.not_verified_purchase');
      const res = await http()
        .post(`/api/v1/store/questions/${questionId}/answers`)
        .set(as(buyer.token))
        .send(body)
        .expect(201);
      buyerAnswerId = res.body.id;
      expect(res.body).toEqual({ id: expect.any(String), status: 'pending' });
      const again = await http()
        .post(`/api/v1/store/questions/${questionId}/answers`)
        .set(as(buyer.token))
        .send(body)
        .expect(409);
      expect(again.body.code).toBe('questions.already_answered');

      const pending = await http()
        .get('/api/v1/backoffice/questions?pendingAnswers=true')
        .set(as(moderator))
        .expect(200);
      expect(pending.body.items).toEqual([expect.objectContaining({ id: questionId, pendingAnswers: 1 })]);
      const approved = await http()
        .post(`/api/v1/backoffice/questions/${questionId}/answers/${buyerAnswerId}/approve`)
        .set(as(moderator))
        .send({ version: 2 })
        .expect(200);
      expect(approved.body.version).toBe(3);
      const store = await http().get(`/api/v1/store/products/${SLUG}/questions`).expect(200);
      expect(store.body.items[0].answers).toEqual([
        expect.objectContaining({ isStore: true }),
        expect.objectContaining({ isStore: false, isVerifiedBuyer: true, displayName: 'Lucía P.' }),
      ]);
      const mails = await prisma().notificationLog.count({
        where: { idempotencyKey: `question_answered:${buyerAnswerId}` },
      });
      expect(mails).toBe(1);
    });

    it('entra en la descarga ARCO y quien preguntó la retira', async () => {
      const asked = await http().get('/api/v1/customers/me/data-export').set(as(asker.token)).expect(200);
      expect(asked.body.questions).toEqual([
        expect.objectContaining({ product: 'Polera con preguntas', status: 'approved' }),
      ]);
      const answered = await http().get('/api/v1/customers/me/data-export').set(as(buyer.token)).expect(200);
      expect(answered.body.answers).toEqual([
        expect.objectContaining({ product: 'Polera con preguntas', status: 'approved' }),
      ]);
      await http()
        .delete(`/api/v1/customers/me/questions/${questionId}?version=0`)
        .set(as(asker.token))
        .expect(409);
      await http()
        .delete(`/api/v1/customers/me/questions/${questionId}?version=3`)
        .set(as(asker.token))
        .expect(204);
      const store = await http().get(`/api/v1/store/products/${SLUG}/questions`).expect(200);
      expect(store.body.total).toBe(0);
    });
  });

  describe('encuestas NPS: invitación por Cron, respuesta con el enlace y cierre del ciclo', () => {
    const prisma = () => app.get(PrismaService);
    const DAY = 86_400_000;
    const MANAGE = 'ecommerce:feedback.manage';
    const CUSTOMER_EMAIL = 'encuestas.cliente@correo.pe';
    const GUEST_EMAIL = 'encuestas.invitado@correo.pe';
    const COMPLAINER_EMAIL = 'encuestas.reclamo@correo.pe';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const cron = () =>
      http()
        .get('/api/v1/internal/feedback/invitations')
        .set('Authorization', `Bearer ${CRON_SECRET}`)
        .expect(200);
    let customer: { token: string; id: string };
    let manager: string;
    const orders: Record<'first' | 'second' | 'guest' | 'complainer', string> = {
      first: '',
      second: '',
      guest: '',
      complainer: '',
    };

    /** Pedido pagado y entregado hace `daysAgo` días (de cliente o de invitado). */
    const deliveredOrder = async (email: string, customerId: string | null, daysAgo: number) => {
      const deliveredAt = new Date(Date.now() - daysAgo * DAY);
      const order = await prisma().order.create({
        data: {
          customerId,
          email,
          customerName: 'Lucía Torres',
          status: 'confirmed',
          paymentStatus: 'paid',
          fulfillmentStatus: 'delivered',
          itemsSubtotalCents: 5_000n,
          totalCents: 5_000n,
          paidAt: new Date(deliveredAt.getTime() - 2 * DAY),
        },
      });
      await prisma().orderShipment.create({
        data: {
          id: crypto.randomUUID(),
          orderId: order.id,
          number: `WEB-${order.number}-1`,
          status: 'delivered',
          dispatchedAt: new Date(deliveredAt.getTime() - DAY),
          deliveredAt,
          items: [],
        },
      });
      return order.id;
    };

    const tokenOf = async (orderId: string) => {
      const invitation = await prisma().surveyInvitation.findFirstOrThrow({
        where: { contextType: 'order', contextId: orderId },
      });
      const mail = await prisma().notificationLog.findUniqueOrThrow({
        where: { idempotencyKey: `survey_invitation:${invitation.id}` },
      });
      const url = (mail.variables as { surveyUrl: string }).surveyUrl;
      return new URL(url).searchParams.get('token') as string;
    };

    beforeAll(async () => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: CUSTOMER_EMAIL,
          password: 'brisa marina en chorrillos',
          firstName: 'Lucía',
          lastName: 'Torres',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      customer = { token: res.body.accessToken as string, id: res.body.customerId as string };
      manager = await issuer.sign({ permissions: [MANAGE] });
      // 25 días tras la entrega: ningún otro pedido de las pruebas cae en esa ventana.
      orders.first = await deliveredOrder(CUSTOMER_EMAIL, customer.id, 26);
      orders.second = await deliveredOrder(CUSTOMER_EMAIL, customer.id, 27);
      orders.guest = await deliveredOrder(GUEST_EMAIL, null, 26);
      orders.complainer = await deliveredOrder(COMPLAINER_EMAIL, null, 26);
      await prisma().$executeRaw`
        INSERT INTO complaints (id, year, sequence, code, kind, consumer_name, consumer_document_type,
          consumer_document_number, consumer_address, consumer_email, good_type, good_description, detail,
          consumer_request, due_at)
        VALUES (gen_random_uuid(), 2025, 9001, '2025-009001', 'claim', 'Rita Rojas', 'dni', '12345678',
          'Av. Arequipa 123, Lima', ${COMPLAINER_EMAIL}, 'product', 'Polo', 'Llegó roto', 'Cambio', '2027-01-06')`;
    });

    it('el backoffice crea la encuesta inactiva y la activa con su versión', async () => {
      await http().get('/api/v1/backoffice/feedback/surveys').expect(401);
      const created = await http()
        .post('/api/v1/backoffice/feedback/surveys')
        .set(as(manager))
        .send({
          code: 'nps_e2e',
          type: 'nps',
          name: 'NPS de prueba',
          delayDays: 25,
          frequencyDays: 90,
          question: 'Del 0 al 10, ¿qué tan probable es que nos recomiendes?',
          commentQuestion: '¿Cuál es la principal razón de tu puntaje?',
        })
        .expect(201);
      expect(created.body).toMatchObject({ code: 'nps_e2e', isActive: false, version: 0 });
      const body = { ...created.body, version: 0, isActive: true };
      delete body.id;
      delete body.code;
      delete body.type;
      await http()
        .put('/api/v1/backoffice/feedback/surveys/nps_e2e')
        .set(as(manager))
        .send({ ...body, version: 3 })
        .expect(409);
      const updated = await http()
        .put('/api/v1/backoffice/feedback/surveys/nps_e2e')
        .set(as(manager))
        .send(body)
        .expect(200);
      expect(updated.body).toMatchObject({ isActive: true, version: 1, delayDays: 25 });
      const list = await http().get('/api/v1/backoffice/feedback/surveys').set(as(manager)).expect(200);
      expect(list.body.map((s: { code: string }) => s.code)).toEqual(
        expect.arrayContaining(['nps_e2e', 'nps_post_delivery']),
      );
    });

    it('el Cron invita una vez por correo, a invitados también, y no a quien tiene un reclamo abierto', async () => {
      await http().get('/api/v1/internal/feedback/invitations').expect(401);
      await cron();
      const invited = await prisma().surveyInvitation.findMany({
        where: { contextId: { in: Object.values(orders) } },
      });
      expect(invited.map((i) => i.contextId).sort()).toEqual([orders.second, orders.guest].sort());
      expect(invited.every((i) => i.sendStatus === 'sent' && i.sentAt !== null)).toBe(true);
      const mail = await prisma().notificationLog.findFirstOrThrow({
        where: {
          idempotencyKey: `survey_invitation:${invited.find((i) => i.contextId === orders.second)?.id}`,
        },
      });
      expect(mail).toMatchObject({ recipient: CUSTOMER_EMAIL, status: 'sent' });
      expect((mail.variables as { scores: unknown[] }).scores).toHaveLength(11);

      // La frecuencia (90 días por tipo) deja fuera el otro pedido del mismo correo.
      await cron();
      expect(await prisma().surveyInvitation.count({ where: { contextId: orders.first } })).toBe(0);
    });

    it('el cliente abre el enlace y responde una sola vez; un detractor abre el seguimiento', async () => {
      await http().get('/api/v1/store/surveys/token-que-no-existe-0123456789').expect(404);
      const token = await tokenOf(orders.second);
      const view = await http().get(`/api/v1/store/surveys/${token}`).expect(200);
      expect(view.body).toMatchObject({ type: 'nps', scale: { min: 0, max: 10 }, status: 'open' });
      await http().post(`/api/v1/store/surveys/${token}/response`).send({ score: 11 }).expect(422);
      const answered = await http()
        .post(`/api/v1/store/surveys/${token}/response`)
        .send({ score: 3, comment: 'Llegó tarde y la caja venía rota' })
        .expect(200);
      expect(answered.body).toEqual({ npsCategory: 'detractor', nextStep: 'none' });
      const again = await http()
        .post(`/api/v1/store/surveys/${token}/response`)
        .send({ score: 9 })
        .expect(409);
      expect(again.body.code).toBe('feedback.already_answered');
      expect((await http().get(`/api/v1/store/surveys/${token}`).expect(200)).body.status).toBe('answered');

      const guestToken = await tokenOf(orders.guest);
      const guest = await http()
        .post(`/api/v1/store/surveys/${guestToken}/response`)
        .send({ score: 10 })
        .expect(200);
      expect(guest.body).toEqual({ npsCategory: 'promoter', nextStep: 'none' });
    });

    it('atención al cliente ve el aviso, clasifica, toma el caso y lo cierra', async () => {
      const alerts = await http().get('/api/v1/backoffice/staff-alerts').set(as(manager)).expect(200);
      expect(alerts.body.alerts).toEqual([
        expect.objectContaining({ code: 'feedback.follow_ups_open', severity: 'warning' }),
      ]);

      const responses = await http()
        .get('/api/v1/backoffice/feedback/responses?survey=nps_e2e&needsFollowUp=true')
        .set(as(manager))
        .expect(200);
      expect(responses.body.total).toBe(1);
      const [response] = responses.body.items;
      expect(response).toMatchObject({
        score: 3,
        npsCategory: 'detractor',
        email: CUSTOMER_EMAIL,
        followUpStatus: 'open',
      });
      expect(response.orderNumber).toEqual(expect.any(Number));

      const themes = await http()
        .put(`/api/v1/backoffice/feedback/responses/${response.id}/themes`)
        .set(as(manager))
        .send({ themes: ['packaging', 'delivery'] })
        .expect(200);
      expect(themes.body).toEqual({ themes: ['delivery', 'packaging'] });

      const detail = await http()
        .get(`/api/v1/backoffice/feedback/responses/${response.id}`)
        .set(as(manager))
        .expect(200);
      expect(detail.body).toMatchObject({
        customerName: 'Lucía Torres',
        orderId: orders.second,
        themes: ['delivery', 'packaging'],
        followUp: { status: 'open', overdue: false, version: 0 },
      });
      const followUpId = detail.body.followUp.id as string;

      const open = await http()
        .get('/api/v1/backoffice/feedback/follow-ups?status=open')
        .set(as(manager))
        .expect(200);
      expect(open.body.items.map((f: { id: string }) => f.id)).toContain(followUpId);

      const taken = await http()
        .post(`/api/v1/backoffice/feedback/follow-ups/${followUpId}/assign`)
        .set(as(manager))
        .send({ version: 0, assignToMe: true })
        .expect(200);
      expect(taken.body).toEqual({ id: followUpId, status: 'open', version: 1 });
      const mine = await http()
        .get('/api/v1/backoffice/feedback/follow-ups?mine=true')
        .set(as(manager))
        .expect(200);
      expect(mine.body.items.map((f: { id: string }) => f.id)).toEqual([followUpId]);
      await http()
        .post(`/api/v1/backoffice/feedback/follow-ups/${followUpId}/resolve`)
        .set(as(manager))
        .send({ version: 0, note: 'Llamamos a la clienta' })
        .expect(409);
      const resolved = await http()
        .post(`/api/v1/backoffice/feedback/follow-ups/${followUpId}/resolve`)
        .set(as(manager))
        .send({ version: 1, note: 'Llamamos a la clienta y le enviamos un polo nuevo' })
        .expect(200);
      expect(resolved.body).toEqual({ id: followUpId, status: 'resolved', version: 2 });
      const after = await http().get('/api/v1/backoffice/staff-alerts').set(as(manager)).expect(200);
      expect(after.body.alerts).toEqual([]);
    });

    it('las métricas dan el NPS del periodo con la tasa de respuesta y los temas', async () => {
      await http()
        .get('/api/v1/backoffice/feedback/surveys/nps_e2e/metrics?from=2027-13-01')
        .set(as(manager))
        .expect(422);
      const metrics = await http()
        .get('/api/v1/backoffice/feedback/surveys/nps_e2e/metrics')
        .set(as(manager))
        .expect(200);
      expect(metrics.body).toMatchObject({
        invitations: 2,
        responseRate: 100,
        total: { responses: 2, score: 0, promoters: 1, passives: 0, detractors: 1 },
        themes: [
          { theme: 'delivery', count: 1 },
          { theme: 'packaging', count: 1 },
        ],
      });
      expect(metrics.body.months).toHaveLength(1);
    });

    it('la respuesta entra en la descarga ARCO', async () => {
      const exported = await http()
        .get('/api/v1/customers/me/data-export')
        .set(as(customer.token))
        .expect(200);
      expect(exported.body.surveyResponses).toEqual([
        expect.objectContaining({
          survey: 'NPS de prueba',
          score: 3,
          comment: 'Llegó tarde y la caja venía rota',
        }),
      ]);
    });
  });

  describe('programa de puntos: acumulación al cerrar el pedido, canje por cupón, vencimientos y ajustes', () => {
    const prisma = () => app.get(PrismaService);
    const DAY = 86_400_000;
    const BASE = '/api/v1/backoffice/loyalty';
    const ME = '/api/v1/customers/me/loyalty';
    const BOOK_V = '0193a1b2-c3d4-7e5f-8a6b-00000000d003';
    const EMAIL = 'puntos.cliente@correo.pe';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const run = async () =>
      (
        await http()
          .get('/api/v1/internal/loyalty/run')
          .set('Authorization', `Bearer ${CRON_SECRET}`)
          .expect(200)
      ).body as { expiredAccounts: number; refundedCoupons: number; earned: number; reverted: number };
    let customer: { token: string; id: string };
    let manager: string;
    let programVersion: number;
    const orders: Record<'old' | 'a' | 'b' | 'open', string> = { old: '', a: '', b: '', open: '' };

    const order = async (
      totalCents: bigint,
      opts: { shippingCents?: bigint; paidAt?: Date; completed?: boolean } = {},
    ) => {
      const shippingCents = opts.shippingCents ?? 0n;
      const completed = opts.completed ?? true;
      const row = await prisma().order.create({
        data: {
          customerId: customer.id,
          email: EMAIL,
          customerName: 'Rosa Quispe',
          status: completed ? 'completed' : 'confirmed',
          paymentStatus: 'paid',
          fulfillmentStatus: completed ? 'delivered' : 'unfulfilled',
          itemsSubtotalCents: totalCents - shippingCents,
          shippingCents,
          totalCents,
          paidAt: opts.paidAt ?? new Date(),
          completedAt: completed ? new Date() : null,
        },
      });
      return row.id;
    };
    const balance = async () =>
      (await prisma().valueAccount.findFirstOrThrow({ where: { customerId: customer.id } })).balance;
    const redeem = (points: number, key: string = crypto.randomUUID()) =>
      http().post(`${ME}/redemptions`).set(as(customer.token)).set('Idempotency-Key', key).send({ points });

    beforeAll(async () => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: EMAIL,
          password: 'arena fina en punta hermosa',
          firstName: 'Rosa',
          lastName: 'Quispe',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      customer = { token: res.body.accessToken as string, id: res.body.customerId as string };
      manager = await issuer.sign({ permissions: ['ecommerce:loyalty.manage'] });
      // Pagado antes de activar el programa: no acumula.
      orders.old = await order(50_000n, { paidAt: new Date(Date.now() - 2 * DAY) });
    });

    it('el backoffice activa el programa con su versión', async () => {
      await http().get(`${BASE}/program`).expect(401);
      const other = await issuer.sign({ permissions: ['ecommerce:orders.read'] });
      await http().get(`${BASE}/program`).set(as(other)).expect(403);
      const current = await http().get(`${BASE}/program`).set(as(manager)).expect(200);
      expect(current.body).toMatchObject({
        code: 'PUNTOS',
        isActive: false,
        pointsPerSol: '1',
        startedAt: null,
      });
      const settings = {
        name: 'Puntos de la tienda',
        isActive: true,
        pointsPerSol: '1',
        centsPerHundredPoints: 100,
        minRedeemPoints: 500,
        maxRedeemPercent: 50,
        expirationMonths: 12,
        redemptionPoints: [1000, 500],
        couponValidDays: 90,
      };
      const stale = await http()
        .put(`${BASE}/program`)
        .set(as(manager))
        .send({ ...settings, version: current.body.version + 1 })
        .expect(409);
      expect(stale.body.code).toBe('loyalty.version_mismatch');
      const invalid = await http()
        .put(`${BASE}/program`)
        .set(as(manager))
        .send({ ...settings, redemptionPoints: [450], version: current.body.version })
        .expect(422);
      expect(invalid.body.code).toBe('loyalty.invalid_program');
      const updated = await http()
        .put(`${BASE}/program`)
        .set(as(manager))
        .send({ ...settings, version: current.body.version })
        .expect(200);
      expect(updated.body).toMatchObject({
        isActive: true,
        redemptionPoints: [500, 1000],
        version: current.body.version + 1,
        options: [
          { points: 500, valueCents: 500, minimumSubtotalCents: 1000 },
          { points: 1000, valueCents: 1000, minimumSubtotalCents: 2000 },
        ],
      });
      expect(updated.body.startedAt).not.toBeNull();
      programVersion = updated.body.version as number;
    });

    it('el Cron da los puntos de los pedidos cerrados (sin envío) y muestra los por llegar', async () => {
      orders.a = await order(63_000n, { shippingCents: 3_000n });
      orders.b = await order(30_000n);
      orders.open = await order(10_000n, { completed: false });
      await http().get('/api/v1/internal/loyalty/run').expect(401);
      expect((await run()).earned).toBeGreaterThanOrEqual(2);
      expect(await balance()).toBe(900n);
      expect((await run()).earned).toBe(0);
      expect(await balance()).toBe(900n);
      await http().get(ME).expect(401);
      const mine = await http().get(ME).set(as(customer.token)).expect(200);
      expect(mine.body).toMatchObject({
        balance: 900,
        spendable: 900,
        pending: { points: 100, orders: [{ orderId: orders.open, points: 100 }] },
        expiringSoon: [],
        coupons: [],
      });
      expect(mine.body.program.options.map((o: { affordable: boolean }) => o.affordable)).toEqual([
        true,
        false,
      ]);
      const earned = await prisma().valueTransaction.findMany({
        where: { orderId: { in: [orders.old, orders.a, orders.b] } },
      });
      expect(earned.map((t) => [t.orderId, t.amount]).sort()).toEqual(
        [
          [orders.a, 600n],
          [orders.b, 300n],
        ].sort(),
      );
    });

    it('revierte los puntos si después se devuelve dinero', async () => {
      const payment = await prisma().payment.create({
        data: {
          orderId: orders.b,
          method: 'card',
          provider: 'culqi',
          amountCents: 30_000n,
          status: 'refunded',
        },
      });
      await prisma().refund.create({
        data: {
          paymentId: payment.id,
          orderId: orders.b,
          amountCents: 10_000n,
          reason: 'Devolución parcial',
          requestedByType: 'staff',
          status: 'succeeded',
          processedAt: new Date(),
        },
      });
      await prisma().order.update({ where: { id: orders.b }, data: { refundedCents: 10_000n } });
      expect((await run()).reverted).toBeGreaterThanOrEqual(1);
      expect(await balance()).toBe(800n);
      expect((await run()).reverted).toBe(0);
      const history = await http().get(`${ME}/transactions`).set(as(customer.token)).expect(200);
      expect(history.body.items[0]).toMatchObject({ type: 'revert', points: -100, balanceAfter: 800 });
      expect(history.body.total).toBe(3);
    });

    it('canjea por un cupón personal que se aplica en el carrito como descuento', async () => {
      const noKey = await http()
        .post(`${ME}/redemptions`)
        .set(as(customer.token))
        .send({ points: 500 })
        .expect(422);
      expect(noKey.body.code).toBe('idempotency.key_required');
      expect((await redeem(700).expect(422)).body.code).toBe('loyalty.invalid_redemption');
      expect((await redeem(1000).expect(422)).body).toMatchObject({
        code: 'loyalty.insufficient_points',
        details: { spendable: 800 },
      });
      const key = crypto.randomUUID();
      const created = await redeem(500, key).expect(201);
      expect(created.body).toMatchObject({
        balance: 300,
        coupon: { points: 500, valueCents: 500, status: 'available' },
      });
      expect(created.body.coupon.code).toMatch(/^PTS[A-Z2-9]{9}$/);
      const replay = await redeem(500, key).expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.coupon.code).toBe(created.body.coupon.code);
      expect(await balance()).toBe(300n);

      const code = await prisma().couponCode.findUniqueOrThrow({
        where: { code: created.body.coupon.code },
        include: { coupon: { include: { promotion: { include: { actions: true, conditions: true } } } } },
      });
      expect(code).toMatchObject({ customerId: customer.id, isActive: true });
      expect(code.coupon).toMatchObject({ kind: 'customer_bound', usageLimitPerCode: 1 });
      expect(code.coupon.promotion).toMatchObject({
        code: 'PUNTOS_500_1000',
        managedBy: 'loyalty',
        status: 'active',
        class: 'order',
      });
      const writer = await issuer.sign({ permissions: ['ecommerce:promotions.write'] });
      const promos = await http()
        .get('/api/v1/backoffice/promotions?text=PUNTOS_')
        .set(as(writer))
        .expect(200);
      expect(promos.body.total).toBe(0);

      const cart = await http()
        .post('/api/v1/store/cart/items')
        .set(as(customer.token))
        .send({ variantId: BOOK_V, quantity: 2 })
        .expect(200);
      expect(cart.body.cart.lines.length).toBeGreaterThan(0);
      const applied = await http()
        .post('/api/v1/store/cart/coupons')
        .set(as(customer.token))
        .send({ code: created.body.coupon.code })
        .expect(200);
      expect(applied.body.cart.coupons).toEqual(
        expect.arrayContaining([expect.objectContaining({ status: 'applied' })]),
      );
      expect(applied.body.cart.promotions).toEqual(
        expect.arrayContaining([expect.objectContaining({ discountCents: 500 })]),
      );
      await http()
        .delete(`/api/v1/store/cart/coupons/${created.body.coupon.code}`)
        .set(as(customer.token))
        .expect(200);
    });

    it('anula un cupón sin usar y devuelve los puntos; uno vencido vuelve solo', async () => {
      const mine = await http().get(ME).set(as(customer.token)).expect(200);
      const first = mine.body.coupons[0] as { id: string };
      expect(
        (await http().delete(`${ME}/coupons/${first.id}`).set(as(customer.token)).expect(200)).body,
      ).toEqual({ balance: 800 });
      const again = await http().delete(`${ME}/coupons/${first.id}`).set(as(customer.token)).expect(409);
      expect(again.body.code).toBe('loyalty.coupon_not_cancellable');
      expect((await prisma().couponCode.findUniqueOrThrow({ where: { id: first.id } })).isActive).toBe(false);

      const second = await redeem(500).expect(201);
      expect(second.body.balance).toBe(300);
      await prisma().couponCode.update({
        where: { id: second.body.coupon.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      expect((await run()).refundedCoupons).toBeGreaterThanOrEqual(1);
      expect(await balance()).toBe(800n);
      const after = await http().get(ME).set(as(customer.token)).expect(200);
      expect(after.body.coupons.map((c: { status: string }) => c.status)).toEqual(['expired', 'cancelled']);
    });

    it('vence los lotes pasada su fecha', async () => {
      const account = await prisma().valueAccount.findFirstOrThrow({ where: { customerId: customer.id } });
      // El libro es solo inserción: un lote que ya venció.
      const lot = await prisma().valueTransaction.create({
        data: {
          accountId: account.id,
          type: 'bonus',
          amount: 150n,
          balanceAfter: account.balance + 150n,
          expiresAt: new Date(Date.now() - 60_000),
          reason: 'Lote vencido de prueba',
          createdByType: 'system',
          createdAt: new Date(Date.now() - 120_000),
        },
      });
      await prisma().valueAccount.update({
        where: { id: account.id },
        data: { balance: { increment: 150n } },
      });
      expect((await run()).expiredAccounts).toBeGreaterThanOrEqual(1);
      expect(await balance()).toBe(800n);
      const expired = await prisma().valueTransaction.findMany({
        where: { accountId: account.id, type: 'expire' },
      });
      expect(expired.map((t) => [t.amount, t.sourceTransactionId])).toEqual([[-150n, lot.id]]);
      expect((await run()).expiredAccounts).toBe(0);
    });

    it('el personal ajusta con motivo y ve la cuenta, sus movimientos y el pasivo', async () => {
      const path = `${BASE}/accounts/${customer.id}`;
      const added = await http()
        .post(`${path}/adjustments`)
        .set(as(manager))
        .send({ points: 250, reason: 'Compensación por demora' })
        .expect(201);
      expect(added.body).toEqual({ balance: 1050 });
      const tooMuch = await http()
        .post(`${path}/adjustments`)
        .set(as(manager))
        .send({ points: -2000, reason: 'Corrección de carga' })
        .expect(422);
      expect(tooMuch.body.code).toBe('loyalty.insufficient_points');
      await http()
        .post(`${BASE}/accounts/${crypto.randomUUID()}/adjustments`)
        .set(as(manager))
        .send({ points: 10, reason: 'Compensación' })
        .expect(404);

      const list = await http().get(`${BASE}/accounts?q=puntos.cliente`).set(as(manager)).expect(200);
      expect(list.body).toMatchObject({ total: 1, items: [{ customerId: customer.id, balance: 1050 }] });
      const detail = await http().get(path).set(as(manager)).expect(200);
      expect(detail.body).toMatchObject({
        customer: { email: EMAIL },
        balance: 1050,
        spendable: 1050,
        status: 'active',
      });
      const moves = await http().get(`${path}/transactions?pageSize=1`).set(as(manager)).expect(200);
      expect(moves.body.items[0]).toMatchObject({ type: 'adjust', points: 250, createdByType: 'staff' });
      const liability = await http().get(`${BASE}/liability`).set(as(manager)).expect(200);
      expect(liability.body.outstandingPoints).toBeGreaterThanOrEqual(1050);
      expect(liability.body.byType.earn).toBeGreaterThanOrEqual(900);
      await http().get(`${BASE}/liability?from=2027-02-01&to=2027-01-01`).set(as(manager)).expect(422);
    });

    it('la descarga ARCO trae los movimientos de puntos', async () => {
      const exported = await http()
        .get('/api/v1/customers/me/data-export')
        .set(as(customer.token))
        .expect(200);
      const body = JSON.parse(exported.text) as { loyaltyPoints: { type: string }[] };
      expect(body.loyaltyPoints.map((t) => t.type)).toEqual(
        expect.arrayContaining(['earn', 'redeem', 'adjust']),
      );
    });

    afterAll(async () => {
      const current = await http().get(`${BASE}/program`).set(as(manager));
      if (current.status !== 200) return;
      const { id: _id, code: _code, startedAt: _s, options: _o, ...settings } = current.body;
      await http()
        .put(`${BASE}/program`)
        .set(as(manager))
        .send({ ...settings, isActive: false, version: current.body.version ?? programVersion });
    });
  });

  describe('segmentos de clientes: métricas, RFM, estáticos, dinámicos con perfilamiento y promociones', () => {
    const prisma = () => app.get(PrismaService);
    const DAY = 86_400_000;
    const BASE = '/api/v1/backoffice/segments';
    const BOOK_V = '0193a1b2-c3d4-7e5f-8a6b-00000000d003';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const run = async () =>
      (
        await http()
          .get('/api/v1/internal/segments/run')
          .set('Authorization', `Bearer ${CRON_SECRET}`)
          .expect(200)
      ).body as { customers: number; ranked: number; segments: number; failed: number };
    const VIP_RULES = {
      match: 'all',
      conditions: [
        { field: 'orders_count', op: 'gte', value: 3 },
        { field: 'total_spent_cents', op: 'gte', value: 140_000 },
        { field: 'days_since_last_order', op: 'lte', value: 30 },
      ],
    };
    const people: Record<'vip' | 'other', { token: string; id: string; email: string }> = {
      vip: { token: '', id: '', email: 'segmentos.vip@correo.pe' },
      other: { token: '', id: '', email: 'segmentos.otra@correo.pe' },
    };
    let reader: string;
    let writer: string;
    let dynamicId = '';
    let staticId = '';
    let promotionId = '';

    const register = async (who: 'vip' | 'other', firstName: string) => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: people[who].email,
          password: 'olas altas en punta rocas',
          firstName,
          lastName: 'Segmento',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      people[who].token = res.body.accessToken as string;
      people[who].id = res.body.customerId as string;
      for (const [totalCents, daysAgo] of [
        [50_000n, 40],
        [50_000n, 10],
        [50_000n, 2],
      ] as const) {
        await prisma().order.create({
          data: {
            customerId: people[who].id,
            email: people[who].email,
            customerName: `${firstName} Segmento`,
            status: 'completed',
            paymentStatus: 'paid',
            fulfillmentStatus: 'delivered',
            itemsSubtotalCents: totalCents,
            totalCents,
            paidAt: new Date(Date.now() - daysAgo * DAY),
            completedAt: new Date(),
          },
        });
      }
    };

    beforeAll(async () => {
      await register('vip', 'Vilma');
      await register('other', 'Olga');
      // Solo la primera da el consentimiento de perfilamiento.
      await http()
        .put('/api/v1/customers/me/consents/profiling')
        .set(as(people.vip.token))
        .send({ granted: true })
        .expect(200);
      reader = await issuer.sign({ permissions: ['ecommerce:customers.read'] });
      writer = await issuer.sign({ permissions: ['ecommerce:customers.read', 'ecommerce:marketing.write'] });
    });

    it('el Cron calcula métricas y RFM de todos los clientes', async () => {
      await http().get('/api/v1/internal/segments/run').expect(401);
      const result = await run();
      expect(result.customers).toBeGreaterThanOrEqual(2);
      expect(result.ranked).toBeGreaterThanOrEqual(2);
      expect(result.failed).toBe(0);

      await http().get(`/api/v1/backoffice/customers/${people.vip.id}/segmentation`).expect(401);
      const vip = await http()
        .get(`/api/v1/backoffice/customers/${people.vip.id}/segmentation`)
        .set(as(reader))
        .expect(200);
      expect(vip.body).toMatchObject({
        email: people.vip.email,
        profilingConsent: true,
        metrics: {
          ordersCount: 3,
          ordersLast365Days: 3,
          totalSpentCents: 150_000,
          spentLast365DaysCents: 150_000,
          averageOrderValueCents: 50_000,
          returnsCount: 0,
        },
        segments: [],
      });
      expect(vip.body.metrics.rfm.segment).toEqual(expect.any(String));
      const other = await http()
        .get(`/api/v1/backoffice/customers/${people.other.id}/segmentation`)
        .set(as(reader))
        .expect(200);
      expect(other.body.profilingConsent).toBe(false);
      expect(other.body.metrics.ordersCount).toBe(3);
      await http()
        .get('/api/v1/backoffice/customers/0193a1b2-c3d4-7e5f-8a6b-0000000000ff/segmentation')
        .set(as(reader))
        .expect(404);

      const rfm = await http().get(`${BASE}/rfm`).set(as(reader)).expect(200);
      expect(rfm.body.segments).toHaveLength(10);
      expect(rfm.body.ranked).toBeGreaterThanOrEqual(2);
      expect(rfm.body.segments[0]).toMatchObject({ segment: 'champions', name: 'Campeones' });
    });

    it('un segmento dinámico solo incluye a quien dio el consentimiento de perfilamiento', async () => {
      const preview = await http()
        .post(`${BASE}/preview`)
        .set(as(reader))
        .send({ rules: VIP_RULES })
        .expect(200);
      const emails = preview.body.sample.map((c: { email: string }) => c.email);
      expect(emails).toContain(people.vip.email);
      expect(emails).not.toContain(people.other.email);
      const bad = await http()
        .post(`${BASE}/preview`)
        .set(as(reader))
        .send({ rules: { match: 'all', conditions: [{ field: 'color', op: 'eq', value: 1 }] } })
        .expect(422);
      expect(bad.body.code).toBe('segments.invalid_rules');

      await http()
        .post(BASE)
        .set(as(reader))
        .send({ code: 'vip_e2e', type: 'dynamic', name: 'VIP', rules: VIP_RULES })
        .expect(403);
      const created = await http()
        .post(BASE)
        .set(as(writer))
        .send({ code: 'VIP_E2E', type: 'dynamic', name: 'Clientes VIP', rules: VIP_RULES })
        .expect(201);
      expect(created.body).toMatchObject({
        code: 'vip_e2e',
        type: 'dynamic',
        isActive: true,
        version: 0,
        membersCount: created.body.refresh.members,
      });
      expect(created.body.refresh.members).toBeGreaterThanOrEqual(1);
      dynamicId = created.body.id as string;
      const taken = await http()
        .post(BASE)
        .set(as(writer))
        .send({ code: 'vip_e2e', type: 'static', name: 'Otro' })
        .expect(409);
      expect(taken.body.code).toBe('segments.code_taken');

      const members = await http().get(`${BASE}/${dynamicId}/members?q=vilma`).set(as(reader)).expect(200);
      expect(members.body).toMatchObject({
        total: 1,
        items: [{ customerId: people.vip.id, ordersCount: 3, totalSpentCents: 150_000 }],
      });
      const all = await http().get(`${BASE}/${dynamicId}/members`).set(as(reader)).expect(200);
      expect(all.body.items.map((m: { customerId: string }) => m.customerId)).not.toContain(people.other.id);

      const stricter = { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 50 }] };
      const stale = await http()
        .put(`${BASE}/${dynamicId}`)
        .set(as(writer))
        .send({ version: 3, isActive: true, name: 'Clientes VIP', rules: stricter })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'segments.version_mismatch', details: { currentVersion: 0 } });
      const emptied = await http()
        .put(`${BASE}/${dynamicId}`)
        .set(as(writer))
        .send({ version: 0, isActive: true, name: 'Clientes VIP', rules: stricter })
        .expect(200);
      expect(emptied.body).toMatchObject({ version: 1, membersCount: 0, refresh: { members: 0 } });
      const restored = await http()
        .put(`${BASE}/${dynamicId}`)
        .set(as(writer))
        .send({
          version: 1,
          isActive: true,
          name: 'Clientes VIP',
          description: 'Compran seguido',
          rules: VIP_RULES,
        })
        .expect(200);
      expect(restored.body.refresh.added).toBeGreaterThanOrEqual(1);
      const recomputed = await http().post(`${BASE}/${dynamicId}/recompute`).set(as(writer)).expect(200);
      expect(recomputed.body.refresh).toMatchObject({ added: 0, removed: 0 });
    });

    it('un segmento estático se arma a mano por correo', async () => {
      const created = await http()
        .post(BASE)
        .set(as(writer))
        .send({ code: 'feria_lima_e2e', type: 'static', name: 'Feria de Lima' })
        .expect(201);
      expect(created.body.refresh).toBeNull();
      staticId = created.body.id as string;
      const added = await http()
        .post(`${BASE}/${staticId}/members`)
        .set(as(writer))
        .send({ emails: [people.vip.email.toUpperCase(), people.other.email, 'nadie@correo.pe'] })
        .expect(200);
      expect(added.body).toEqual({ added: 2, alreadyMembers: 0, notFound: ['nadie@correo.pe'] });
      const invalid = await http()
        .post(`${BASE}/${staticId}/members`)
        .set(as(writer))
        .send({ emails: ['no-es-correo'] })
        .expect(422);
      expect(invalid.body.code).toBe('segments.invalid_members');
      const dynamic = await http()
        .post(`${BASE}/${dynamicId}/members`)
        .set(as(writer))
        .send({ emails: [people.other.email] })
        .expect(409);
      expect(dynamic.body.code).toBe('segments.not_static');
      await http().delete(`${BASE}/${staticId}/members/${people.other.id}`).set(as(writer)).expect(204);
      await http().delete(`${BASE}/${staticId}/members/${people.other.id}`).set(as(writer)).expect(404);
      const fixed = await http().post(`${BASE}/${staticId}/recompute`).set(as(writer)).expect(409);
      expect(fixed.body.code).toBe('segments.not_dynamic');

      const list = await http().get(`${BASE}?q=e2e`).set(as(reader)).expect(200);
      expect(list.body.items.map((s: { code: string }) => s.code).sort()).toEqual([
        'feria_lima_e2e',
        'vip_e2e',
      ]);
      const statics = await http().get(`${BASE}?type=static&q=e2e`).set(as(reader)).expect(200);
      expect(statics.body).toMatchObject({ total: 1, items: [{ code: 'feria_lima_e2e', membersCount: 1 }] });
      const detail = await http().get(`${BASE}/${staticId}`).set(as(reader)).expect(200);
      expect(detail.body).toMatchObject({ rules: null, membersCount: 1 });
      await http().get(`${BASE}/0193a1b2-c3d4-7e5f-8a6b-0000000000ff`).set(as(reader)).expect(404);
    });

    it('una promoción por segmento solo se aplica a sus miembros', async () => {
      const promoWriter = await issuer.sign({ permissions: ['ecommerce:promotions.write'] });
      const window = {
        startsAt: new Date(Date.now() - DAY).toISOString(),
        endsAt: new Date(Date.now() + 30 * DAY).toISOString(),
      };
      const definition = {
        code: 'SEGMENTO-VIP',
        name: '10 % para VIP',
        publicName: '10 % VIP',
        promotionClass: 'order',
        trigger: 'coupon',
        ...window,
        action: { type: 'percentage_off_order', percent: 10 },
      };
      const unknown = await http()
        .post('/api/v1/backoffice/promotions')
        .set(as(promoWriter))
        .send({ ...definition, eligibility: { segmentIds: ['0193a1b2-c3d4-7e5f-8a6b-0000000000ff'] } })
        .expect(422);
      expect(unknown.body.code).toBe('promotions.segment_not_found');
      const created = await http()
        .post('/api/v1/backoffice/promotions')
        .set(as(promoWriter))
        .send({ ...definition, eligibility: { segmentIds: [dynamicId] } })
        .expect(201);
      promotionId = created.body.id as string;
      const detail = await http()
        .get(`/api/v1/backoffice/promotions/${promotionId}`)
        .set(as(promoWriter))
        .expect(200);
      expect(detail.body.eligibility).toMatchObject({ requiresAccount: true, segmentIds: [dynamicId] });
      await http()
        .post(`/api/v1/backoffice/promotions/${promotionId}/coupon-codes`)
        .set(as(promoWriter))
        .send({ code: 'SEGMENTOVIP' })
        .expect(201);
      await http()
        .post(`/api/v1/backoffice/promotions/${promotionId}/activate`)
        .set(as(promoWriter))
        .send({ version: 0 })
        .expect(200);

      for (const who of ['vip', 'other'] as const) {
        await http()
          .post('/api/v1/store/cart/items')
          .set(as(people[who].token))
          .send({ variantId: BOOK_V, quantity: 2 })
          .expect(200);
      }
      const vip = await http()
        .post('/api/v1/store/cart/coupons')
        .set(as(people.vip.token))
        .send({ code: 'segmentovip' })
        .expect(200);
      expect(vip.body.cart.coupons[0]).toMatchObject({ code: 'SEGMENTOVIP', status: 'applied' });
      const other = await http()
        .post('/api/v1/store/cart/coupons')
        .set(as(people.other.token))
        .send({ code: 'SEGMENTOVIP' })
        .expect(422);
      expect(other.body.code).toBe('promotions.segment_only');
    });

    it('al retirar el consentimiento sale de los dinámicos en la siguiente corrida', async () => {
      await http()
        .put('/api/v1/customers/me/consents/profiling')
        .set(as(people.vip.token))
        .send({ granted: false })
        .expect(200);
      expect((await run()).segments).toBeGreaterThanOrEqual(1);
      const mine = await http()
        .get(`/api/v1/backoffice/customers/${people.vip.id}/segmentation`)
        .set(as(reader))
        .expect(200);
      expect(mine.body.profilingConsent).toBe(false);
      expect(mine.body.segments.map((s: { code: string }) => s.code)).toEqual(['feria_lima_e2e']);

      const exported = await http()
        .get('/api/v1/customers/me/data-export')
        .set(as(people.vip.token))
        .expect(200);
      const body = JSON.parse(exported.text) as {
        segmentation: { metrics: { ordersCount: number }; segments: { name: string }[] };
      };
      expect(body.segmentation.metrics.ordersCount).toBe(3);
      expect(body.segmentation.segments.map((s) => s.name)).toEqual(['Feria de Lima']);

      const off = await http()
        .put(`${BASE}/${dynamicId}`)
        .set(as(writer))
        .send({ version: 2, isActive: false, name: 'Clientes VIP', rules: VIP_RULES })
        .expect(200);
      expect(off.body).toMatchObject({ isActive: false, refresh: null });
      const inactive = await http().post(`${BASE}/${dynamicId}/recompute`).set(as(writer)).expect(409);
      expect(inactive.body.code).toBe('segments.inactive');
    });

    afterAll(async () => {
      if (promotionId !== '') {
        const writerToken = await issuer.sign({ permissions: ['ecommerce:promotions.write'] });
        const current = await http().get(`/api/v1/backoffice/promotions/${promotionId}`).set(as(writerToken));
        await http()
          .post(`/api/v1/backoffice/promotions/${promotionId}/archive`)
          .set(as(writerToken))
          .send({ version: current.body.version });
      }
    });
  });

  describe('marketing: flujos, campañas, preferencias, baja en un clic y avisos de stock y precio', () => {
    const prisma = () => app.get(PrismaService);
    const BASE = '/api/v1/backoffice/marketing';
    const BOOK_V = '0193a1b2-c3d4-7e5f-8a6b-00000000d003';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const run = async () =>
      (
        await http()
          .get('/api/v1/internal/marketing/run')
          .set('Authorization', `Bearer ${CRON_SECRET}`)
          .expect(200)
      ).body as Record<string, number | boolean>;
    const customer = { token: '', id: '', email: 'marketing.ana@correo.pe' };
    const optOut = { token: '', id: '', email: 'marketing.sin@correo.pe' };
    let writer: string;
    let flowId = '';
    let campaignId = '';
    let unsubscribeToken = '';

    const register = async (who: typeof customer, marketingEmail: boolean) => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: who.email,
          password: 'olas altas en punta rocas',
          firstName: 'Ana',
          lastName: 'Marketing',
          acceptTerms: true,
          acceptPrivacy: true,
          marketingEmail,
        })
        .expect(201);
      who.token = res.body.accessToken as string;
      who.id = res.body.customerId as string;
    };

    beforeAll(async () => {
      writer = await issuer.sign({ permissions: ['ecommerce:marketing.write'] });
    });

    it('ajustes con permiso y versión', async () => {
      await http().get(`${BASE}/settings`).expect(401);
      const reader = await issuer.sign({ permissions: ['ecommerce:customers.read'] });
      await http().get(`${BASE}/settings`).set(as(reader)).expect(403);
      const current = await http().get(`${BASE}/settings`).set(as(writer)).expect(200);
      expect(current.body).toMatchObject({ weeklyCap: 3, version: 0 });
      const bad = await http()
        .put(`${BASE}/settings`)
        .set(as(writer))
        .send({ weeklyCap: 50, version: 0 })
        .expect(422);
      expect(bad.body.code).toBe('marketing.invalid_settings');
      const saved = await http()
        .put(`${BASE}/settings`)
        .set(as(writer))
        .send({ weeklyCap: 5, version: 0 })
        .expect(200);
      expect(saved.body).toMatchObject({ weeklyCap: 5, version: 1 });
      const stale = await http()
        .put(`${BASE}/settings`)
        .set(as(writer))
        .send({ weeklyCap: 4, version: 0 })
        .expect(409);
      expect(stale.body.code).toBe('marketing.version_mismatch');
    });

    it('un flujo de bienvenida activo envía a quien dio el consentimiento, con baja y atribución', async () => {
      const transactional = await http()
        .post(`${BASE}/flows`)
        .set(as(writer))
        .send({
          code: 'bienvenida_mal',
          trigger: 'welcome',
          name: 'Bienvenida',
          steps: [{ delayMinutes: 0, templateCode: 'order_confirmation' }],
        })
        .expect(422);
      expect(transactional.body.code).toBe('marketing.template_not_marketing');
      const created = await http()
        .post(`${BASE}/flows`)
        .set(as(writer))
        .send({
          code: 'bienvenida_e2e',
          trigger: 'welcome',
          name: 'Bienvenida',
          steps: [{ delayMinutes: 0, templateCode: 'welcome' }],
        })
        .expect(201);
      expect(created.body).toMatchObject({ isActive: false, version: 0, topic: 'offers' });
      flowId = created.body.id as string;
      const activated = await http()
        .put(`${BASE}/flows/${flowId}`)
        .set(as(writer))
        .send({
          version: 0,
          isActive: true,
          name: 'Bienvenida',
          steps: [{ delayMinutes: 0, templateCode: 'welcome' }],
        })
        .expect(200);
      expect(activated.body).toMatchObject({ isActive: true, version: 1 });

      await register(customer, true);
      await register(optOut, false);
      await http().get('/api/v1/internal/marketing/run').expect(401);
      const result = await run();
      expect(result).toMatchObject({ marketingEnabled: true, failed: 0 });
      expect(result.stepsSent).toBeGreaterThanOrEqual(1);

      const sent = await prisma().notificationLog.findFirstOrThrow({
        where: { recipient: customer.email, idempotencyKey: { startsWith: 'flow:' } },
      });
      expect(sent).toMatchObject({ category: 'marketing', status: 'sent' });
      expect(sent.flowEnrollmentId).not.toBeNull();
      const url = (sent.variables as { unsubscribeUrl: string }).unsubscribeUrl;
      expect(url).toMatch(/^https:\/\/tienda\.test\/baja\?token=/);
      unsubscribeToken = new URL(url).searchParams.get('token')!;
      expect(
        await prisma().notificationLog.count({ where: { recipient: optOut.email, category: 'marketing' } }),
      ).toBe(0);

      const enrollment = await prisma().marketingFlowEnrollment.findFirstOrThrow({
        where: { flowId, customerId: customer.id },
      });
      expect(enrollment).toMatchObject({ status: 'completed', currentStep: 1 });
      expect((await run()).stepsSent).toBe(0);

      const detail = await http().get(`${BASE}/flows/${flowId}`).set(as(writer)).expect(200);
      expect(detail.body.enrollments.completed).toBeGreaterThanOrEqual(1);
      expect(detail.body.stats.sent).toBeGreaterThanOrEqual(1);
      const list = await http().get(`${BASE}/flows`).set(as(writer)).expect(200);
      expect(list.body.map((f: { code: string }) => f.code)).toContain('bienvenida_e2e');
    });

    it('una campaña programada llega a su audiencia y queda enviada', async () => {
      const audience = await http().get(`${BASE}/audience?topic=news`).set(as(writer)).expect(200);
      expect(audience.body.recipients).toBeGreaterThanOrEqual(1);
      const noLink = await http()
        .post(`${BASE}/campaigns`)
        .set(as(writer))
        .send({
          code: 'sin_baja_e2e',
          name: 'Sin baja',
          content: { subject: 'Hola', bodyHtml: '<p>Hola</p>', bodyText: 'Hola' },
        })
        .expect(422);
      expect(noLink.body.code).toBe('notifications.missing_variables');
      const created = await http()
        .post(`${BASE}/campaigns`)
        .set(as(writer))
        .send({
          code: 'novedades_e2e',
          name: 'Novedades',
          topic: 'news',
          content: {
            subject: 'Novedades para ti, {{firstName}}',
            bodyHtml: '<p>Hola {{firstName}}</p><a href="{{unsubscribeUrl}}">Darme de baja</a>',
            bodyText: 'Hola {{firstName}}. Baja: {{unsubscribeUrl}}',
          },
        })
        .expect(201);
      campaignId = created.body.id as string;
      expect(created.body).toMatchObject({ status: 'draft', templateCode: 'campaign_novedades_e2e' });
      const scheduled = await http()
        .post(`${BASE}/campaigns/${campaignId}/schedule`)
        .set(as(writer))
        .send({ version: created.body.version })
        .expect(200);
      expect(scheduled.body.status).toBe('scheduled');
      await http()
        .put(`${BASE}/campaigns/${campaignId}`)
        .set(as(writer))
        .send({ version: scheduled.body.version, name: 'Otra', content: created.body.content })
        .expect(409);

      const result = await run();
      expect(result.campaignsStarted).toBe(1);
      expect(result.campaignMessages).toBeGreaterThanOrEqual(1);
      expect(result.campaignsFinished).toBe(1);
      const detail = await http().get(`${BASE}/campaigns/${campaignId}`).set(as(writer)).expect(200);
      expect(detail.body.status).toBe('sent');
      expect(detail.body.recipients.sent).toBeGreaterThanOrEqual(1);
      const mail = await prisma().notificationLog.findUniqueOrThrow({
        where: { idempotencyKey: `campaign:${campaignId}:${customer.id}` },
      });
      expect(mail).toMatchObject({ campaignId, subject: 'Novedades para ti, Ana' });
      const list = await http().get(`${BASE}/campaigns?status=sent`).set(as(writer)).expect(200);
      expect(list.body.items.map((c: { code: string }) => c.code)).toContain('novedades_e2e');
      await http()
        .post(`${BASE}/campaigns/${campaignId}/cancel`)
        .set(as(writer))
        .send({ version: detail.body.version })
        .expect(409);
    });

    it('una campaña en borrador guarda una versión nueva de su contenido al editarlo', async () => {
      const content = {
        subject: 'Borrador {{firstName}}',
        bodyHtml: '<p>Hola</p><a href="{{unsubscribeUrl}}">Baja</a>',
        bodyText: 'Hola. Baja: {{unsubscribeUrl}}',
      };
      const created = await http()
        .post(`${BASE}/campaigns`)
        .set(as(writer))
        .send({ code: 'borrador_e2e', name: 'Borrador', content })
        .expect(201);
      const edited = await http()
        .put(`${BASE}/campaigns/${created.body.id}`)
        .set(as(writer))
        .send({
          version: created.body.version,
          name: 'Borrador editado',
          content: { ...content, subject: 'Editado {{firstName}}' },
        })
        .expect(200);
      expect(edited.body).toMatchObject({ name: 'Borrador editado', status: 'draft' });
      const template = await prisma().notificationTemplate.findUniqueOrThrow({
        where: { code: 'campaign_borrador_e2e' },
        include: { versions: true },
      });
      expect(template).toMatchObject({ activeVersionNumber: 2, name: 'Campaña: Borrador editado' });
      expect(template.versions).toHaveLength(2);
      const cancelled = await http()
        .post(`${BASE}/campaigns/${created.body.id}/cancel`)
        .set(as(writer))
        .send({ version: edited.body.version })
        .expect(200);
      expect(cancelled.body.status).toBe('cancelled');
    });

    it('carrito abandonado: inscribe, manda el recordatorio con cupón y sale si se vacía el carrito', async () => {
      const promoWriter = await issuer.sign({ permissions: ['ecommerce:promotions.write'] });
      const DAY = 86_400_000;
      const promo = await http()
        .post('/api/v1/backoffice/promotions')
        .set(as(promoWriter))
        .send({
          code: 'VUELVE-E2E',
          name: 'Vuelve al carrito',
          publicName: '5 % para terminar tu compra',
          promotionClass: 'order',
          trigger: 'coupon',
          startsAt: new Date(Date.now() - DAY).toISOString(),
          endsAt: new Date(Date.now() + 30 * DAY).toISOString(),
          action: { type: 'percentage_off_order', percent: 5 },
        })
        .expect(201);
      await http()
        .post(`/api/v1/backoffice/promotions/${promo.body.id}/activate`)
        .set(as(promoWriter))
        .send({ version: 0 })
        .expect(200);
      const steps = [
        {
          delayMinutes: 30,
          templateCode: 'abandoned_cart_1',
          couponPromotionId: promo.body.id,
          couponValidDays: 7,
        },
        { delayMinutes: 60, templateCode: 'abandoned_cart_2' },
      ];
      const created = await http()
        .post(`${BASE}/flows`)
        .set(as(writer))
        .send({ code: 'carrito_e2e', trigger: 'cart_abandoned', name: 'Carrito', priority: 50, steps })
        .expect(201);
      const active = await http()
        .put(`${BASE}/flows/${created.body.id}`)
        .set(as(writer))
        .send({ version: 0, isActive: true, name: 'Carrito', priority: 50, steps })
        .expect(200);
      expect(active.body.isActive).toBe(true);

      await http()
        .post('/api/v1/store/cart/items')
        .set(as(customer.token))
        .send({ variantId: BOOK_V, quantity: 1 })
        .expect(200);
      const cart = await prisma().cart.findFirstOrThrow({
        where: { customerId: customer.id, status: 'active' },
      });
      // El cliente dejó el carrito hace 40 min, después de activarse el flujo.
      const now = Date.now();
      await prisma().marketingFlow.update({
        where: { id: created.body.id },
        data: { activatedAt: new Date(now - 2 * 3_600_000) },
      });
      await prisma().cart.update({
        where: { id: cart.id },
        data: { lastActivityAt: new Date(now - 40 * 60_000) },
      });

      try {
        const first = await run();
        expect(first.enrolled).toBeGreaterThanOrEqual(1);
        const enrollment = await prisma().marketingFlowEnrollment.findFirstOrThrow({
          where: { flowId: created.body.id, customerId: customer.id },
        });
        expect(enrollment).toMatchObject({
          contextType: 'cart',
          contextId: cart.id,
          currentStep: 1,
          status: 'active',
        });
        const mail = await prisma().notificationLog.findUniqueOrThrow({
          where: { idempotencyKey: `flow:${enrollment.id}:1` },
        });
        const variables = mail.variables as { couponCode: string; cartUrl: string; lines: unknown[] };
        expect(variables.couponCode).toMatch(/^MKT[A-Z0-9]{9}$/);
        expect(variables.lines).toHaveLength(1);
        const code = await prisma().couponCode.findUniqueOrThrow({ where: { code: variables.couponCode } });
        expect(code.customerId).toBe(customer.id);

        // Vacía el carrito: el segundo recordatorio ya no sale.
        await http().delete('/api/v1/store/cart').set(as(customer.token)).expect(200);
        await prisma().marketingFlowEnrollment.update({
          where: { id: enrollment.id },
          data: { nextRunAt: new Date(Date.now() - 1000) },
        });
        const second = await run();
        expect(second.exited).toBeGreaterThanOrEqual(1);
        expect(
          await prisma().marketingFlowEnrollment.findUniqueOrThrow({ where: { id: enrollment.id } }),
        ).toMatchObject({ status: 'exited', exitReason: 'cart_closed' });
      } finally {
        await prisma().marketingFlow.update({ where: { id: created.body.id }, data: { isActive: false } });
      }
    });

    it('preferencias por tema y baja en un clic con el enlace del correo', async () => {
      const prefs = await http()
        .get('/api/v1/customers/me/notification-preferences')
        .set(as(customer.token))
        .expect(200);
      expect(prefs.body).toMatchObject({ marketingConsent: true, topics: { offers: true, surveys: true } });
      const changed = await http()
        .put('/api/v1/customers/me/notification-preferences')
        .set(as(customer.token))
        .send({ topics: { recommendations: false } })
        .expect(200);
      expect(changed.body.topics.recommendations).toBe(false);
      await http()
        .put('/api/v1/customers/me/notification-preferences')
        .set(as(customer.token))
        .send({ topics: { spam: true } })
        .expect(422);

      await http().get('/api/v1/store/unsubscribe?token=nope').expect(422);
      const info = await http().get(`/api/v1/store/unsubscribe?token=${unsubscribeToken}`).expect(200);
      expect(info.body).toEqual({ email: 'm************@correo.pe', subscribed: true });
      const done = await http().post(`/api/v1/store/unsubscribe?token=${unsubscribeToken}`).expect(200);
      expect(done.body.subscribed).toBe(false);
      await http().post(`/api/v1/store/unsubscribe?token=${unsubscribeToken}`).expect(200);
      const consent = await prisma().consent.findFirstOrThrow({
        where: { customerId: customer.id, purpose: 'marketing_email' },
        orderBy: { occurredAt: 'desc' },
      });
      expect(consent).toMatchObject({ action: 'revoked', channel: 'unsubscribe_link' });
      const after = await http()
        .get('/api/v1/customers/me/notification-preferences')
        .set(as(customer.token))
        .expect(200);
      expect(after.body.marketingConsent).toBe(false);
    });

    it('avisos de vuelta al stock y de baja de precio, una sola vez', async () => {
      const availability = await prisma().variantAvailability.findUnique({ where: { variantId: BOOK_V } });
      const prices = await prisma().variantPrice.findMany({ where: { variantId: BOOK_V } });
      try {
        await prisma().variantAvailability.upsert({
          where: { variantId: BOOK_V },
          create: { variantId: BOOK_V, availableQuantity: 0, status: 'out_of_stock' },
          update: { availableQuantity: 0, status: 'out_of_stock', allowBackorder: false },
        });
        const noEmail = await http()
          .post('/api/v1/store/product-alerts/back-in-stock')
          .send({ variantId: BOOK_V })
          .expect(422);
        expect(noEmail.body.code).toBe('marketing.invalid_email');
        const created = await http()
          .post('/api/v1/store/product-alerts/back-in-stock')
          .send({ variantId: BOOK_V, email: 'Avisame.Stock@Correo.pe' })
          .expect(201);
        expect(created.body).toEqual({ status: 'created' });
        const again = await http()
          .post('/api/v1/store/product-alerts/back-in-stock')
          .send({ variantId: BOOK_V, email: 'avisame.stock@correo.pe' })
          .expect(201);
        expect(again.body).toEqual({ status: 'exists' });
        const drop = await http()
          .post('/api/v1/store/product-alerts/price-drop')
          .set(as(optOut.token))
          .send({ variantId: BOOK_V })
          .expect(201);
        expect(drop.body).toEqual({ status: 'created' });
        const mine = await http()
          .get('/api/v1/customers/me/product-alerts')
          .set(as(optOut.token))
          .expect(200);
        expect(mine.body).toHaveLength(1);
        expect(mine.body[0]).toMatchObject({ kind: 'price_drop', variantId: BOOK_V, notifiedAt: null });

        expect((await run()).alertsSent).toBe(0);
        await prisma().variantAvailability.update({
          where: { variantId: BOOK_V },
          data: { availableQuantity: 20, status: 'in_stock' },
        });
        for (const price of prices) {
          await prisma().variantPrice.updateMany({
            where: { variantId: BOOK_V, priceListCode: price.priceListCode, priceCents: price.priceCents },
            data: { priceCents: price.priceCents - 1000n },
          });
        }
        expect((await run()).alertsSent).toBe(2);
        expect((await run()).alertsSent).toBe(0);
        const stock = await prisma().notificationLog.findFirstOrThrow({
          where: { recipient: 'avisame.stock@correo.pe' },
        });
        expect(stock).toMatchObject({ category: 'transactional', status: 'sent' });
        const priceMail = await prisma().notificationLog.findFirstOrThrow({
          where: { recipient: optOut.email, idempotencyKey: { startsWith: 'price_drop:' } },
        });
        expect(priceMail.status).toBe('sent');
        await http()
          .delete(`/api/v1/customers/me/product-alerts/price-drop/${mine.body[0].id}`)
          .set(as(optOut.token))
          .expect(204);
        await http()
          .delete(`/api/v1/customers/me/product-alerts/price-drop/${mine.body[0].id}`)
          .set(as(optOut.token))
          .expect(404);
        const inStock = await http()
          .post('/api/v1/store/product-alerts/back-in-stock')
          .send({ variantId: BOOK_V, email: 'otra@correo.pe' })
          .expect(409);
        expect(inStock.body.code).toBe('marketing.already_in_stock');
      } finally {
        for (const price of prices) {
          await prisma().variantPrice.updateMany({
            where: { variantId: BOOK_V, priceListCode: price.priceListCode },
            data: { priceCents: price.priceCents },
          });
        }
        if (availability === null) {
          await prisma().variantAvailability.deleteMany({ where: { variantId: BOOK_V } });
        } else {
          const { variantId: _variantId, updatedAt: _updatedAt, ...rest } = availability;
          await prisma().variantAvailability.update({ where: { variantId: BOOK_V }, data: rest });
        }
      }
    });

    it('ARCO: la descarga trae el marketing y la eliminación cierra las inscripciones', async () => {
      const exported = await http()
        .get('/api/v1/customers/me/data-export')
        .set(as(customer.token))
        .expect(200);
      const body = JSON.parse(exported.text) as {
        marketing: { topics: unknown; flows: unknown[]; campaigns: unknown[] };
      };
      expect(body.marketing.flows.length).toBeGreaterThanOrEqual(1);
      expect(body.marketing.campaigns.length).toBeGreaterThanOrEqual(1);
      await http()
        .post('/api/v1/customers/me/deletion')
        .set(as(customer.token))
        .send({ password: 'olas altas en punta rocas' })
        .expect(200);
      const enrollments = await prisma().marketingFlowEnrollment.findMany({
        where: { customerId: customer.id },
      });
      expect(enrollments.every((e) => !e.email.includes('marketing.ana'))).toBe(true);
      const recipients = await prisma().marketingCampaignRecipient.findMany({
        where: { customerId: customer.id },
      });
      expect(recipients.every((r) => !r.email.includes('marketing.ana'))).toBe(true);
    });

    afterAll(async () => {
      if (flowId !== '') {
        await prisma().marketingFlow.update({ where: { id: flowId }, data: { isActive: false } });
      }
    });
  });

  describe('listas de deseos: varias por cliente, precio guardado y enlace para compartir', () => {
    const prisma = () => app.get(PrismaService);
    const BASE = '/api/v1/customers/me/wishlists';
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });

    it('guarda, mueve, comparte y borra, con el precio de cuando se guardó', async () => {
      const signup = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: 'lista.deseos@correo.pe',
          password: 'brisa marina en chorrillos',
          firstName: 'Lucía',
          lastName: 'Ramos',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      const token = signup.body.accessToken as string;
      const variant = await prisma().variant.findFirstOrThrow({
        where: {
          erpStatus: 'active',
          isSellable: true,
          product: { publicationStatus: 'published', erpStatus: 'active', isSellable: true },
          prices: { some: {} },
        },
        include: { product: true },
      });
      const draft = await prisma().variant.findFirst({ where: { product: { publicationStatus: 'draft' } } });

      await http().get(BASE).expect(401);
      expect((await http().get(BASE).set(as(token)).expect(200)).body).toEqual([]);

      // Sin lista: se crea «Mi lista»; repetir no duplica.
      const added = await http()
        .post(`${BASE}/items`)
        .set(as(token))
        .send({ variantId: variant.id })
        .expect(200);
      expect(added.body).toEqual({
        wishlistId: expect.stringMatching(UUID_PATTERN),
        added: true,
        shareToken: null,
      });
      const mainId = added.body.wishlistId as string;
      const again = await http()
        .post(`${BASE}/items`)
        .set(as(token))
        .send({ variantId: variant.id })
        .expect(200);
      expect(again.body.added).toBe(false);
      if (draft !== null) {
        const hidden = await http()
          .post(`${BASE}/items`)
          .set(as(token))
          .send({ variantId: draft.id })
          .expect(404);
        expect(hidden.body.code).toBe('wishlists.variant_not_found');
      }

      const detail = await http().get(`${BASE}/${mainId}`).set(as(token)).expect(200);
      expect(detail.headers['cache-control']).toBe('no-store');
      expect(detail.body).toMatchObject({
        name: 'Mi lista',
        isDefault: true,
        itemCount: 1,
        shareToken: null,
      });
      expect(detail.body.items[0]).toMatchObject({
        variantId: variant.id,
        priceDropCents: null,
        product: { slug: variant.product.slug, published: true },
      });
      const savedPrice = detail.body.items[0].priceAtAddCents as number;
      expect(savedPrice).toBeGreaterThan(0);

      // Baja de precio: el precio guardado no cambia y se informa cuánto bajó.
      await prisma().wishlistItem.update({
        where: { wishlistId_variantId: { wishlistId: mainId, variantId: variant.id } },
        data: { priceAtAddCents: BigInt(savedPrice + 1000) },
      });
      const dropped = await http().get(`${BASE}/${mainId}`).set(as(token)).expect(200);
      expect(dropped.body.items[0].priceDropCents).toBe(1000);

      const saved = await http()
        .get(`${BASE}/saved`)
        .query({ variantIds: `${variant.id},${draft?.id ?? variant.id}` })
        .set(as(token))
        .expect(200);
      expect(saved.body).toEqual({
        lists: [{ id: mainId, name: 'Mi lista', isDefault: true }],
        saved: [{ wishlistId: mainId, variantId: variant.id }],
      });

      // Otra lista, nombre repetido, mover y compartir.
      const gifts = await http().post(BASE).set(as(token)).send({ name: 'Regalos' }).expect(201);
      const giftsId = gifts.body.wishlistId as string;
      const taken = await http().post(BASE).set(as(token)).send({ name: ' regalos ' }).expect(409);
      expect(taken.body.code).toBe('wishlists.name_taken');
      await http().patch(`${BASE}/${giftsId}`).set(as(token)).send({ name: 'Navidad' }).expect(200);
      await http()
        .post(`${BASE}/${mainId}/items/${variant.id}/move`)
        .set(as(token))
        .send({ targetWishlistId: giftsId })
        .expect(200);
      const lists = await http().get(BASE).set(as(token)).expect(200);
      expect(lists.body.map((l: { name: string; itemCount: number }) => [l.name, l.itemCount])).toEqual([
        ['Mi lista', 0],
        ['Navidad', 1],
      ]);

      const shared = await http().post(`${BASE}/${giftsId}/share`).set(as(token)).expect(200);
      const shareToken = shared.body.shareToken as string;
      expect(shareToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
      const publicView = await http().get(`/api/v1/store/wishlists/shared/${shareToken}`).expect(200);
      expect(publicView.body.name).toBe('Navidad');
      expect(publicView.body.items.map((i: { variantId: string }) => i.variantId)).toEqual([variant.id]);
      expect(JSON.stringify(publicView.body)).not.toContain('lista.deseos@correo.pe');

      await http().delete(`${BASE}/${giftsId}/share`).set(as(token)).expect(204);
      const gone = await http().get(`/api/v1/store/wishlists/shared/${shareToken}`).expect(404);
      expect(gone.body.code).toBe('wishlists.shared_not_found');

      // La predeterminada no se borra; la otra sí, con lo que tenga.
      const keep = await http().delete(`${BASE}/${mainId}`).set(as(token)).expect(409);
      expect(keep.body.code).toBe('wishlists.default_not_removable');
      await http().delete(`${BASE}/${giftsId}`).set(as(token)).expect(204);
      await http().delete(`${BASE}/${mainId}/items/${variant.id}`).set(as(token)).expect(404);
      expect(await prisma().wishlistItem.count({ where: { wishlistId: giftsId } })).toBe(0);

      // La descarga ARCO las incluye.
      await http().post(`${BASE}/items`).set(as(token)).send({ variantId: variant.id }).expect(200);
      const exported = await http().get('/api/v1/customers/me/data-export').set(as(token)).expect(200);
      const data = JSON.parse(exported.text) as { wishlists: { name: string; items: { sku: string }[] }[] };
      expect(data.wishlists).toEqual([
        expect.objectContaining({ name: 'Mi lista', items: [expect.objectContaining({ sku: variant.sku })] }),
      ]);
    });
  });

  describe('feeds de productos para Google y Meta', () => {
    const prisma = () => app.get(PrismaService);

    it('el catálogo publicado sale en XML y CSV, con caché y sin lo que no está a la venta', async () => {
      const published = await prisma().variant.findFirstOrThrow({
        where: {
          erpStatus: 'active',
          isSellable: true,
          product: { publicationStatus: 'published', erpStatus: 'active', isSellable: true },
          prices: { some: {} },
        },
        include: { product: true },
      });
      const draft = await prisma().variant.findFirst({ where: { product: { publicationStatus: 'draft' } } });
      // Las fichas de las pruebas se publicaron directo en la BD, sin imagen: el feed las omite.
      const before = await http().get('/api/v1/store/feeds/google.xml').expect(200);
      expect(before.text).not.toContain(`<g:id>${published.sku}</g:id>`);
      expect(Number(before.headers['x-feed-skipped'])).toBeGreaterThanOrEqual(1);

      const media = await prisma().productMedia.create({
        data: {
          productId: published.productId,
          url: '/api/v1/files/feed-e2e',
          altText: 'Portada',
          position: 0,
        },
      });
      try {
        const xml = await http().get('/api/v1/store/feeds/google.xml').expect(200);
        expect(xml.headers['content-type']).toBe('application/xml; charset=utf-8');
        expect(xml.headers['cache-control']).toContain('s-maxage=3600');
        expect(Number(xml.headers['x-feed-items'])).toBeGreaterThanOrEqual(1);
        const text = xml.text;
        expect(text).toContain('<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">');
        expect(text).toContain(`<g:id>${published.sku}</g:id>`);
        expect(text).toContain(`https://tienda.test/productos/${published.product.slug}`);
        expect(text).toContain('<g:image_link>https://tienda.test/api/v1/files/feed-e2e</g:image_link>');
        expect(text).toMatch(/<g:price>\d+\.\d{2} PEN<\/g:price>/);
        if (draft !== null) expect(text).not.toContain(`<g:id>${draft.sku}</g:id>`);

        const csv = await http().get('/api/v1/store/feeds/meta.csv').expect(200);
        expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
        const lines = csv.text.split('\r\n');
        expect(lines[0]).toBe(
          'id,item_group_id,title,description,availability,condition,price,sale_price,link,image_link,' +
            'additional_image_link,brand,gtin,mpn,product_type,color,size',
        );
        expect(lines.some((line) => line.startsWith(`${published.sku},`))).toBe(true);
      } finally {
        await prisma().productMedia.delete({ where: { id: media.id } });
      }
    });
  });

  describe('avisos al personal (bandeja y foto diaria para el ERP, ADR 0005)', () => {
    const prisma = () => app.get(PrismaService);
    const PARKED_ID = '0193a1b2-c3d4-7e5f-8a6b-0000000a1e31';
    const REPORT = '/api/v1/internal/staff-alerts/report';
    let reportEventId = '';

    beforeAll(async () => {
      await prisma().outboxEvent.create({
        data: {
          id: PARKED_ID,
          aggregateType: 'order',
          aggregateId: 'o-avisos',
          eventType: 'OrderPaid',
          payload: {},
          occurredAt: new Date(Date.now() - 86_400_000),
          attempts: 10,
          lastError: 'HTTP 500',
        },
      });
    });

    afterAll(async () => {
      await prisma().outboxEvent.deleteMany({
        where: { id: { in: [PARKED_ID, reportEventId].filter(Boolean) } },
      });
    });

    it('la bandeja exige el JWT del personal y muestra solo lo de sus permisos', async () => {
      await http().get('/api/v1/backoffice/staff-alerts').expect(401);
      const none = await http()
        .get('/api/v1/backoffice/staff-alerts')
        .set('Authorization', `Bearer ${await issuer.sign({ permissions: ['ecommerce:catalog.write'] })}`)
        .expect(200);
      expect(none.body.alerts).toEqual([]);

      const monitor = await http()
        .get('/api/v1/backoffice/staff-alerts')
        .set(
          'Authorization',
          `Bearer ${await issuer.sign({ permissions: ['ecommerce:integration.monitor'] })}`,
        )
        .expect(200);
      expect(monitor.body.alerts).toEqual([
        expect.objectContaining({
          code: 'integration.outbox_parked',
          system: 'ecommerce',
          severity: 'critical',
          items: expect.arrayContaining([
            expect.objectContaining({ id: PARKED_ID, label: 'OrderPaid · order o-avisos' }),
          ]),
        }),
      ]);
    });

    it('con todos los permisos corre todas las consultas y respeta el contrato', async () => {
      const all = await http()
        .get('/api/v1/backoffice/staff-alerts')
        .set(
          'Authorization',
          `Bearer ${await issuer.sign({
            permissions: [
              'ecommerce:customers.data_requests',
              'ecommerce:returns.manage',
              'ecommerce:payments.refund',
              'ecommerce:notifications.manage',
              'ecommerce:integration.monitor',
            ],
          })}`,
        )
        .expect(200);
      for (const alert of all.body.alerts) expect(staffAlertSchema.safeParse(alert).success).toBe(true);
      const order = all.body.alerts.map((a: { severity: string }) =>
        ['critical', 'warning', 'info'].indexOf(a.severity),
      );
      expect(order).toEqual([...order].sort((a: number, b: number) => a - b));
    });

    it('el Cron escribe en el outbox la foto completa para el ERP', async () => {
      await http().get(REPORT).expect(401);
      const res = await http().get(REPORT).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);
      expect(res.body.alerts).toBeGreaterThanOrEqual(1);
      reportEventId = res.body.eventId;
      const row = await prisma().outboxEvent.findUniqueOrThrow({ where: { id: reportEventId } });
      expect(row).toMatchObject({ eventType: 'StaffAlertsReported', eventVersion: 1, publishedAt: null });
      const payload = staffAlertsReportedV1.shape.payload.parse(row.payload);
      expect(payload.reportedAt).toBe(res.body.reportedAt);
      expect(payload.alerts.map((a) => a.code)).toContain('integration.outbox_parked');
    });
  });

  describe('retención: purga diaria de datos (doc 17 §3.10)', () => {
    const prisma = () => app.get(PrismaService);
    const DAY = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const PURGE = '/api/v1/internal/retention/purge';

    it('borra o limpia lo vencido, conserva lo vigente y lo legal, y registra la corrida', async () => {
      const db = prisma();
      const ids = {
        oldPublished: '0193a1b2-c3d4-7e5f-8a6b-0000000ee001',
        recentPublished: '0193a1b2-c3d4-7e5f-8a6b-0000000ee002',
        oldPending: '0193a1b2-c3d4-7e5f-8a6b-0000000ee003',
        oldProcessed: '0193a1b2-c3d4-7e5f-8a6b-0000000ee004',
        recentProcessed: '0193a1b2-c3d4-7e5f-8a6b-0000000ee005',
      };
      const outbox = (id: string, publishedAt: Date | null, attempts = 0) => ({
        id,
        aggregateType: 'retention_test',
        aggregateId: id,
        eventType: 'RetentionTest',
        payload: { email: 'persona@correo.pe' },
        occurredAt: ago(60),
        publishedAt,
        attempts,
      });
      await db.outboxEvent.createMany({
        data: [
          outbox(ids.oldPublished, ago(31)),
          outbox(ids.recentPublished, ago(5)),
          // Estacionado y nunca entregado: se conserva para gestionarlo.
          outbox(ids.oldPending, null, 10),
        ],
      });
      await db.processedEvent.createMany({
        data: [
          { eventId: ids.oldProcessed, consumer: 'retention_test', eventType: 'X', processedAt: ago(91) },
          { eventId: ids.recentProcessed, consumer: 'retention_test', eventType: 'X', processedAt: ago(10) },
        ],
      });
      await db.paymentWebhookEvent.create({
        data: {
          provider: 'retention_test',
          externalEventId: 'evt_viejo',
          eventType: 'charge.creation.succeeded',
          payload: { email: 'persona@correo.pe' },
          signatureValid: true,
          receivedAt: ago(91),
        },
      });
      await db.customerLoginAttempt.createMany({
        data: [
          { email: 'retencion.vieja@correo.pe', succeeded: false, ip: '10.0.0.1', attemptedAt: ago(366) },
          { email: 'retencion.reciente@correo.pe', succeeded: false, ip: '10.0.0.1', attemptedAt: ago(30) },
        ],
      });
      const log = (key: string, queuedAt: Date) => ({
        idempotencyKey: key,
        channel: 'email' as const,
        category: 'transactional' as const,
        recipient: 'persona@correo.pe',
        status: 'sent' as const,
        variables: { name: 'Persona' },
        queuedAt,
        sentAt: queuedAt,
      });
      await db.notificationLog.createMany({
        data: [
          log('retention:old-variables', ago(91)),
          log('retention:fresh', ago(10)),
          log('retention:expired', ago(731)),
          log('complaint_acknowledgment:retention', ago(731)),
        ],
      });
      const order = await db.order.findFirstOrThrow({ orderBy: { placedAt: 'asc' } });
      await db.order.update({
        where: { id: order.id },
        data: { placedAt: ago(366), ip: '10.0.0.9', userAgent: 'Navegador de prueba' },
      });

      await http().get(PURGE).expect(401);
      await http().get(PURGE).set('Authorization', 'Bearer otro-token-cualquiera').expect(401);
      const res = await http().get(PURGE).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);

      const affected = Object.fromEntries(
        (res.body.rules as { code: string; affected: number }[]).map((r) => [r.code, r.affected]),
      );
      expect(res.body).toMatchObject({ complete: true });
      expect(affected).toMatchObject({
        outbox_published: 1,
        processed_events: 1,
        payment_webhook_events: 1,
        customer_login_attempts: 1,
        notification_log: 1,
      });
      expect(affected.order_network).toBeGreaterThanOrEqual(1);
      expect(affected.notification_variables).toBeGreaterThanOrEqual(1);

      const left = await db.outboxEvent.findMany({
        where: { aggregateType: 'retention_test' },
        select: { id: true },
      });
      expect(left.map((e) => e.id).sort()).toEqual([ids.recentPublished, ids.oldPending].sort());
      expect(
        (await db.processedEvent.findMany({ where: { consumer: 'retention_test' } })).map((e) => e.eventId),
      ).toEqual([ids.recentProcessed]);
      expect(await db.paymentWebhookEvent.count({ where: { provider: 'retention_test' } })).toBe(0);
      expect(
        (await db.customerLoginAttempt.findMany({ where: { email: { startsWith: 'retencion.' } } })).map(
          (a) => a.email,
        ),
      ).toEqual(['retencion.reciente@correo.pe']);

      const logs = await db.notificationLog.findMany({
        where: { idempotencyKey: { contains: 'retention' } },
        orderBy: { idempotencyKey: 'asc' },
        select: { idempotencyKey: true, variables: true },
      });
      // El del Libro de Reclamaciones se conserva entero; el vencido se borra; el de 91 días pierde sus variables.
      expect(logs).toEqual([
        { idempotencyKey: 'complaint_acknowledgment:retention', variables: { name: 'Persona' } },
        { idempotencyKey: 'retention:fresh', variables: { name: 'Persona' } },
        { idempotencyKey: 'retention:old-variables', variables: null },
      ]);

      const scrubbed = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(scrubbed).toMatchObject({
        ip: null,
        userAgent: null,
        number: order.number,
        totalCents: order.totalCents,
      });

      const audit = await db.auditLog.findFirstOrThrow({
        where: { action: 'retention.purge', entityId: res.body.id },
      });
      expect(audit).toMatchObject({ actorType: 'system', entityType: 'retention_run' });
      expect(audit.after).toMatchObject({ affected: res.body.affected });

      // Una segunda corrida no encuentra nada más y también queda registrada.
      const again = await http().get(PURGE).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);
      expect(again.body.rules.find((r: { code: string }) => r.code === 'outbox_published').affected).toBe(0);
      expect(await db.auditLog.count({ where: { action: 'retention.purge' } })).toBe(2);
    });
  });

  describe('atención al cliente: tickets por web y correo, conversación, SLA y cierre (doc 21)', () => {
    const prisma = () => app.get(PrismaService);
    const BASE = '/api/v1/backoffice/support';
    const agent = async (permissions = ['ecommerce:support.manage']) =>
      `Bearer ${await issuer.sign({ permissions })}`;
    const lastMailTo = (to: string) => [...sentEmails].reverse().find((m) => m.to === to)!;
    const deliverInbound = (emailId: string) => {
      const body = JSON.stringify({
        type: 'email.received',
        created_at: new Date().toISOString(),
        data: { email_id: emailId, from: 'x', to: [], subject: 'x' },
      });
      const ts = Math.floor(Date.now() / 1000);
      return http()
        .post('/api/v1/notifications/resend/webhook')
        .set('Content-Type', 'application/json')
        .set('svix-id', `msg_${emailId}`)
        .set('svix-timestamp', String(ts))
        .set('svix-signature', signSvix(RESEND_WEBHOOK_SECRET, `msg_${emailId}`, ts, body))
        .send(body)
        .expect(200);
    };
    const inbound = (id: string, over: Partial<InboundEmail>): InboundEmail => ({
      providerEmailId: id,
      from: 'Rosa Huamán <rosa.soporte@correo.pe>',
      to: ['soporte@inbound.tienda.test'],
      subject: 'Consulta',
      text: 'Hola',
      html: null,
      authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
      attachments: [],
      receivedAt: new Date(),
      ...over,
    });
    let guest = { id: '', code: '', accessToken: '' };

    it('un invitado abre un ticket (con Idempotency-Key), recibe el acuse con Reply-To y lo ve con su enlace', async () => {
      const body = {
        subject: '¿Hacen envíos a Piura?',
        category: 'shipping',
        body: 'Quisiera saber si llegan a Piura y cuánto demora.',
        name: 'Rosa Huamán',
        email: 'rosa.soporte@correo.pe',
      };
      const missingKey = await http().post('/api/v1/store/support/tickets').send(body).expect(422);
      expect(missingKey.body.code).toBe('idempotency.key_required');
      const invalid = await http()
        .post('/api/v1/store/support/tickets')
        .set('Idempotency-Key', 'soporte-e2e-0')
        .send({ ...body, email: undefined })
        .expect(422);
      expect(invalid.body.code).toBe('support.invalid_email');

      const created = await http()
        .post('/api/v1/store/support/tickets')
        .set('Idempotency-Key', 'soporte-e2e-1')
        .send(body)
        .expect(201);
      expect(created.body).toEqual({
        id: expect.stringMatching(UUID_PATTERN),
        code: expect.stringMatching(/^TCK-\d{6}$/),
        accessToken: expect.stringMatching(/^\d+\.[0-9a-f]{32}$/),
      });
      guest = created.body;
      const replay = await http()
        .post('/api/v1/store/support/tickets')
        .set('Idempotency-Key', 'soporte-e2e-1')
        .send(body)
        .expect(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(guest);

      const mail = lastMailTo('rosa.soporte@correo.pe');
      expect(mail.subject).toBe(`[${guest.code}] Recibimos tu consulta: ¿Hacen envíos a Piura?`);
      expect(mail.replyTo).toMatch(/^soporte\+t\d+-[0-9a-f]{20}@inbound\.tienda\.test$/);
      expect(mail.text).toContain(`https://tienda.test/ayuda/consultas/${guest.accessToken}`);

      const view = await http().get(`/api/v1/store/support/tickets/access/${guest.accessToken}`).expect(200);
      expect(view.headers['cache-control']).toBe('no-store');
      expect(view.body).toMatchObject({ code: guest.code, status: 'open', category: 'shipping' });
      expect(view.body.messages).toEqual([
        expect.objectContaining({ fromStore: false, authorName: 'Rosa Huamán' }),
      ]);
      const forged = guest.accessToken.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
      expect((await http().get(`/api/v1/store/support/tickets/access/${forged}`).expect(404)).body.code).toBe(
        'support.ticket_not_found',
      );
    });

    it('el personal ve la bandeja, se asigna, responde (correo) y deja el ticket en espera', async () => {
      await http()
        .get(`${BASE}/tickets`)
        .set('Authorization', await agent(['ecommerce:orders.read']))
        .expect(403);
      const list = await http()
        .get(`${BASE}/tickets?status=active&q=${encodeURIComponent('rosa.soporte')}`)
        .set('Authorization', await agent())
        .expect(200);
      expect(list.body.total).toBe(1);
      expect(list.body.items[0]).toMatchObject({
        id: guest.id,
        code: guest.code,
        priority: 'normal',
        firstResponse: { state: expect.stringMatching(/^(on_time|due_soon|overdue)$/) },
      });

      const assigned = await http()
        .patch(`${BASE}/tickets/${guest.id}`)
        .set('Authorization', await agent())
        .send({ version: 0, assignee: 'me', priority: 'high' })
        .expect(200);
      expect(assigned.body).toEqual({ version: 1 });
      const stale = await http()
        .post(`${BASE}/tickets/${guest.id}/replies`)
        .set('Authorization', await agent())
        .send({ version: 0, body: 'Hola', status: 'pending' })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'support.version_mismatch', details: { currentVersion: 1 } });

      const replied = await http()
        .post(`${BASE}/tickets/${guest.id}/replies`)
        .set('Authorization', await agent())
        .send({ version: 1, body: 'Sí llegamos a Piura: 3 a 5 días hábiles.', status: 'pending' })
        .expect(200);
      expect(replied.body).toEqual({ version: 2 });
      const mail = lastMailTo('rosa.soporte@correo.pe');
      expect(mail.subject).toBe(`[${guest.code}] ¿Hacen envíos a Piura?`);
      expect(mail.text).toContain('Sí llegamos a Piura');

      const note = await http()
        .post(`${BASE}/tickets/${guest.id}/notes`)
        .set('Authorization', await agent())
        .send({ version: 2, body: 'Confirmar tarifa con logística' })
        .expect(200);
      expect(note.body).toEqual({ version: 3 });
    });

    it('la respuesta por correo (Reply-To) llega por el webhook y reabre el ticket; repetida no se duplica', async () => {
      const replyTo = lastMailTo('rosa.soporte@correo.pe').replyTo!;
      inboundEmails.set(
        'em_support_1',
        inbound('em_support_1', {
          to: [replyTo],
          subject: `Re: [${guest.code}] ¿Hacen envíos a Piura?`,
          text: 'Perfecto, ¿y el envío cuánto cuesta?\n\nEl lun, 4 ene 2027 a las 10:00, Tienda escribió:\n> Sí llegamos a Piura',
        }),
      );
      expect((await deliverInbound('em_support_1')).body).toEqual({ result: 'attached' });
      expect((await deliverInbound('em_support_1')).body).toEqual({ result: 'duplicate' });

      const detail = await http()
        .get(`${BASE}/tickets/${guest.id}`)
        .set('Authorization', await agent())
        .expect(200);
      expect(detail.body).toMatchObject({
        status: 'open',
        priority: 'high',
        assigneeName: expect.any(String),
      });
      const messages = detail.body.messages as { kind: string; channel: string; body: string }[];
      expect(messages.filter((m) => m.kind === 'message').map((m) => [m.channel, m.body])).toEqual([
        ['web', 'Quisiera saber si llegan a Piura y cuánto demora.'],
        ['backoffice', 'Sí llegamos a Piura: 3 a 5 días hábiles.'],
        ['email', 'Perfecto, ¿y el envío cuánto cuesta?'],
      ]);
      expect(messages.some((m) => m.kind === 'note')).toBe(true);
      expect(await prisma().supportInboundEmail.count({ where: { providerEmailId: 'em_support_1' } })).toBe(
        1,
      );

      // El cliente no ve las notas internas ni los cambios.
      const view = await http().get(`/api/v1/store/support/tickets/access/${guest.accessToken}`).expect(200);
      expect(view.body.messages).toHaveLength(3);

      // Un correo nuevo (sin token) abre otro ticket; lo propio y lo que falla la autenticación no.
      inboundEmails.set(
        'em_support_2',
        inbound('em_support_2', { from: 'pedro.nuevo@correo.pe', subject: 'RV: Factura' }),
      );
      inboundEmails.set('em_support_3', inbound('em_support_3', { from: 'rebotes@inbound.tienda.test' }));
      inboundEmails.set(
        'em_support_4',
        inbound('em_support_4', { authentication: { spf: 'fail', dkim: 'fail', dmarc: 'fail' } }),
      );
      expect((await deliverInbound('em_support_2')).body).toEqual({ result: 'created' });
      expect((await deliverInbound('em_support_3')).body).toEqual({ result: 'ignored' });
      expect((await deliverInbound('em_support_4')).body).toEqual({ result: 'rejected' });
      expect((await deliverInbound('em_support_404')).body).toEqual({ result: 'not_found' });
      const created = await prisma().supportTicket.findFirstOrThrow({
        where: { requesterEmail: 'pedro.nuevo@correo.pe' },
      });
      expect(created).toMatchObject({ channel: 'email', subject: 'Factura', category: 'other' });
    });

    it('el invitado responde con su enlace; el personal resuelve y el Cron cierra a los 7 días', async () => {
      await http()
        .post(`/api/v1/store/support/tickets/access/${guest.accessToken}/messages`)
        .send({ body: 'Gracias, espero la tarifa.' })
        .expect(204);
      const { version } = await prisma().supportTicket.findUniqueOrThrow({ where: { id: guest.id } });
      await http()
        .post(`${BASE}/tickets/${guest.id}/solve`)
        .set('Authorization', await agent())
        .send({ version })
        .expect(200);
      await http()
        .post(`${BASE}/tickets/${guest.id}/solve`)
        .set('Authorization', await agent())
        .send({ version: version + 1 })
        .expect(409);

      const AUTO_CLOSE = '/api/v1/internal/support/auto-close';
      await http().get(AUTO_CLOSE).expect(401);
      const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000);
      await prisma().supportTicket.update({
        where: { id: guest.id },
        data: { solvedAt: eightDaysAgo, pendingSince: eightDaysAgo },
      });
      const run = await http().get(AUTO_CLOSE).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);
      expect(run.body).toEqual({ checked: 1, closed: 1 });
      const view = await http().get(`/api/v1/store/support/tickets/access/${guest.accessToken}`).expect(200);
      expect(view.body.status).toBe('closed');
      const closed = await http()
        .post(`/api/v1/store/support/tickets/access/${guest.accessToken}/messages`)
        .send({ body: 'Otra consulta' })
        .expect(409);
      expect(closed.body.code).toBe('support.ticket_closed');
    });

    it('un cliente con cuenta abre y sigue sus consultas; el personal registra una por WhatsApp', async () => {
      const res = await http()
        .post('/api/v1/customers/auth/register')
        .send({
          email: 'soporte.cliente@correo.pe',
          password: 'brisa marina en chorrillos',
          firstName: 'Mario',
          lastName: 'Quispe',
          acceptTerms: true,
          acceptPrivacy: true,
        })
        .expect(201);
      const token = res.body.accessToken as string;
      const opened = await http()
        .post('/api/v1/store/support/tickets')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'soporte-e2e-cliente')
        .send({ subject: 'Cambio de talla', category: 'returns', body: 'Me quedó grande la polera.' })
        .expect(201);
      expect(opened.body.accessToken).toBeNull();
      expect(lastMailTo('soporte.cliente@correo.pe').text).toContain(
        `https://tienda.test/cuenta/consultas/${opened.body.id}`,
      );

      const mine = await http()
        .get('/api/v1/customers/me/support/tickets')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(mine.body).toMatchObject({ total: 1, items: [{ id: opened.body.id, status: 'open' }] });
      await http()
        .post(`/api/v1/customers/me/support/tickets/${opened.body.id}/messages`)
        .set('Authorization', `Bearer ${token}`)
        .send({ body: 'Es la talla M.' })
        .expect(204);
      const detail = await http()
        .get(`/api/v1/customers/me/support/tickets/${opened.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(detail.body.messages).toHaveLength(2);
      await http()
        .get(`/api/v1/customers/me/support/tickets/${guest.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      const whatsapp = await http()
        .post(`${BASE}/tickets`)
        .set('Authorization', await agent())
        .send({
          channel: 'whatsapp',
          name: 'Julia Ramos',
          email: 'julia.ramos@correo.pe',
          subject: 'Pedido sin llegar',
          category: 'order_status',
          priority: 'urgent',
          body: 'Escribió por WhatsApp: su pedido no llega.',
        })
        .expect(201);
      expect(whatsapp.body).toMatchObject({ channel: 'whatsapp', priority: 'urgent', version: 0 });
      expect(whatsapp.body.messages[0]).toMatchObject({ authorKind: 'customer', channel: 'whatsapp' });
    });

    it('las métricas del mes y los avisos al personal cuentan los tickets', async () => {
      const month = limaDate(new Date()).slice(0, 7);
      const metrics = await http()
        .get(`${BASE}/metrics?month=${month}`)
        .set('Authorization', await agent())
        .expect(200);
      expect(metrics.body).toMatchObject({ month, created: 4, firstResponded: 1 });
      expect(metrics.body.byChannel).toEqual({ web: 2, email: 1, whatsapp: 1 });
      await http()
        .get(`${BASE}/metrics?month=2027-13`)
        .set('Authorization', await agent())
        .expect(422);

      const alerts = await http()
        .get('/api/v1/backoffice/staff-alerts')
        .set('Authorization', await agent())
        .expect(200);
      expect(alerts.body.alerts).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'support.unassigned', count: 3 })]),
      );
    });

    it('la bandeja filtra por estado, prioridad, tema, canal, responsable, plazo y texto', async () => {
      const list = async (query: string) => {
        const res = await http()
          .get(`${BASE}/tickets?${query}`)
          .set('Authorization', await agent())
          .expect(200);
        return res.body as { items: { code: string; channel: string }[]; total: number };
      };
      const all = await list('pageSize=50');
      expect(all.total).toBe(4);
      expect((await list('status=active')).total).toBeLessThanOrEqual(4);
      expect((await list('status=closed')).items.every((t) => t.code.startsWith('TCK-'))).toBe(true);
      expect((await list('channel=whatsapp')).items.map((t) => t.channel)).toEqual(['whatsapp']);
      await list('priority=urgent');
      await list('category=other');
      await list('assignee=me');
      await list('assignee=unassigned');
      await list('deadline=overdue');
      await list('deadline=due_soon');
      const code = all.items[0]!.code;
      expect((await list(`q=${encodeURIComponent(code)}`)).items.map((t) => t.code)).toContain(code);
      await http()
        .get(`${BASE}/tickets?status=nope`)
        .set('Authorization', await agent())
        .expect(422);
    });
  });

  describe('límite por IP', () => {
    const prisma = () => app.get(PrismaService);
    const fromBrowser = (ip: string, secret = BFF_PROXY_SECRET) => ({
      'X-BFF-Secret': secret,
      'X-Client-IP': ip,
    });
    const tryLogin = (headers: Record<string, string>) =>
      http()
        .post('/api/v1/customers/auth/login')
        .set(headers)
        .send({ email: 'limite.ip@correo.pe', password: 'Clave-Equivocada-1' });

    it('bloquea el login tras 10 intentos desde la misma IP del navegador (la que informa el BFF)', async () => {
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        const res = await tryLogin(fromBrowser('203.0.113.50')).expect(401);
        expect(res.headers['x-ratelimit-remaining']).toBe(String(10 - attempt));
      }
      const blocked = await tryLogin(fromBrowser('203.0.113.50')).expect(429);
      expect(blocked.headers['content-type']).toContain('application/problem+json');
      expect(blocked.body).toMatchObject({ code: 'rate_limit.exceeded', status: 429 });
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(590);
      expect(blocked.body.details.retryAfterSeconds).toBe(Number(blocked.headers['retry-after']));

      // Otra IP sigue pudiendo; el contador es por endpoint (registrarse no está bloqueado).
      await tryLogin(fromBrowser('203.0.113.51')).expect(401);
      await http()
        .post('/api/v1/customers/auth/password/forgot')
        .set(fromBrowser('203.0.113.50'))
        .send({ email: 'limite.ip@correo.pe' })
        .expect(202);
      // Sin el secreto del BFF la cabecera no vale: cuenta la IP del socket (loopback, exenta).
      await tryLogin(fromBrowser('203.0.113.50', 'x'.repeat(40))).expect(401);

      // Los intentos guardan la IP del navegador, no la del BFF.
      const ips = await prisma().customerLoginAttempt.findMany({
        where: { email: 'limite.ip@correo.pe' },
        select: { ip: true },
      });
      expect(new Set(ips.map((row) => row.ip))).toEqual(
        new Set(['203.0.113.50', '203.0.113.51', '127.0.0.1']),
      );
    });

    it('limita los cupones probados desde una IP', async () => {
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        await http()
          .post('/api/v1/store/cart/coupons')
          .set(fromBrowser('198.51.100.20'))
          .send({ code: `NOEXISTE${attempt}` });
      }
      const blocked = await http()
        .post('/api/v1/store/cart/coupons')
        .set(fromBrowser('198.51.100.20'))
        .send({ code: 'NOEXISTE11' })
        .expect(429);
      expect(blocked.body.code).toBe('rate_limit.exceeded');
    });
  });
});
