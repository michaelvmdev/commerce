import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CommandBus } from '@nestjs/cqrs';
import { createLocalJWKSet, jwtVerify } from 'jose';
import request from 'supertest';
import {
  approvalRequestedV1,
  approvalWithdrawnV1,
  complaintFiledV1,
  complaintUpdatedV1,
  chargeDisputedV1,
  createIntegrationEvent,
  disputeResolvedV1,
  customerAnonymizedV1,
  orderCancelledV1,
  integrationWebhookHeaders,
  refundCompletedV1,
  returnRequestedV1,
  parseIntegrationEvent,
  staffAlertSchema,
  staffAlertsReportedV1,
  verifyIntegrationWebhook,
} from '@commerce/contracts';
import { DeleteFile, GetFileContent, UploadFile } from '@commerce/files';
import { type DomainError, type Result, UUID_PATTERN, unwrap } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';
import {
  SETTINGS_REPOSITORY,
  type SettingsRepository,
} from '../src/modules/settings/domain/settings.repository';
import { configureApp } from '../src/app.setup';
import { ELECTRONIC_INVOICING } from '../src/modules/billing/application/ports';
import { type FakeElectronicInvoicing } from '../src/modules/billing/infrastructure/pse/fake-electronic-invoicing';
import {
  BootstrapAdminCommand,
  type CreatedStaffUser,
} from '../src/modules/iam/application/user-administration';
import { base32Decode, totpAt } from '../src/modules/iam/infrastructure/security/totp';
import { FakeMarketplaceGateway } from '../src/modules/marketplaces/infrastructure/gateways/fake-marketplace-gateway';
import { EMAIL_SENDER, type EmailMessage } from '../src/shared/application/email';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service';
import { startTestDatabase, type TestDatabase } from './support/database';
import { orderCancelled, orderPaid } from './support/ecommerce-orders';
import { type UblInvoiceSpec, ublInvoiceXml } from './support/ubl-invoices';
import { startEventReceiver } from './support/event-receiver';

const EVENTS_SECRET = 'e2e-integration-secret-0123456789abcdef';
const CRON_SECRET = 'e2e-cron-secret-0123456789';
const BFF_PROXY_SECRET = 'e2e-bff-proxy-secret-0123456789abcdef';

describe('ERP API (e2e con PostgreSQL real)', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let storageDir: string;
  let receiver: Awaited<ReturnType<typeof startEventReceiver>>;
  /** Correos al personal (resumen diario de avisos). */
  const sentEmails: EmailMessage[] = [];

  beforeAll(async () => {
    db = await startTestDatabase();
    // Hace de endpoint de eventos de back-ecommerce (el relay le entrega el outbox).
    receiver = await startEventReceiver();
    storageDir = await mkdtemp(join(tmpdir(), 'erp-files-'));
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: db.url,
      LOG_LEVEL: 'silent',
      FILE_STORAGE_LOCAL_DIR: storageDir,
      IAM_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
      ECOMMERCE_EVENTS_URL: receiver.url.href,
      INTEGRATION_EVENTS_SECRET: EVENTS_SECRET,
      CRON_SECRET,
      // Las pruebas de products revisan el outbox antes de publicar: solo publica el Cron.
      OUTBOX_RELAY_AFTER_REQUEST: 'false',
      // Los comprobantes se envían al PSE solo con el Cron (pruebas deterministas).
      BILLING_SUBMIT_AFTER_ISSUE: 'false',
      // Supertest llega por loopback (exento); el límite por IP se prueba con la IP que informa el BFF.
      BFF_PROXY_SECRET,
      RATE_LIMIT_ALLOWLIST: '127.0.0.1,::1',
      EMAIL_TRANSPORT: 'log',
    });
    // Import dinámico: ConfigModule.forRoot valida el entorno al cargar AppModule,
    // así que debe ocurrir después de apuntar DATABASE_URL al contenedor.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EMAIL_SENDER)
      .useValue({
        provider: 'test',
        send: (message: EmailMessage) => {
          sentEmails.push(message);
          return Promise.resolve({ messageId: `msg-${sentEmails.length}` });
        },
      })
      .compile();
    app = moduleRef.createNestApplication({ bufferLogs: true, rawBody: true });
    configureApp(app, 'Commerce ERP API');
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await db?.stop();
    await receiver?.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

  /** Cookies de un Set-Cookie: nombre → { value, atributos en minúsculas }. */
  function cookiesOf(res: request.Response): Record<string, { value: string; attributes: string }> {
    const header = res.headers['set-cookie'] as unknown as string[] | undefined;
    return Object.fromEntries(
      (header ?? []).map((cookie) => {
        const [pair, ...attributes] = cookie.split(';');
        const [name, ...value] = pair!.split('=');
        return [name!.trim(), { value: value.join('='), attributes: attributes.join(';').toLowerCase() }];
      }),
    );
  }

  /** Cabeceras para /auth/refresh y /auth/logout: cookies de sesión + CSRF (lo que envía el BFF). */
  const sessionHeaders = (session: { refresh: string; csrf: string }) => ({
    Cookie: `erp_refresh=${session.refresh}; erp_csrf=${session.csrf}`,
    'X-CSRF-Token': session.csrf,
  });
  const sessionFrom = (res: request.Response) => {
    const cookies = cookiesOf(res);
    return { refresh: cookies.erp_refresh!.value, csrf: cookies.erp_csrf!.value };
  };

  let adminToken = '';
  /** Usuario con roles sales + billing: lee productos pero no los edita. */
  let salesToken = '';
  const ADMIN_PASSWORD = 'caballo correcto bateria grapa';
  let totpSecret = '';
  const totpNow = () => totpAt(base32Decode(totpSecret), new Date());

  describe('iam: primer admin, contraseña temporal, 2FA obligatorio y refresh rotado', () => {
    let admin: CreatedStaffUser;
    let session: { refresh: string; csrf: string };
    let token = '';
    const bearer = () => ({ Authorization: `Bearer ${token}` });

    it('crea el primer administrador (comando iam:bootstrap-admin) solo una vez', async () => {
      const bus = app.get(CommandBus);
      admin = unwrap(
        await bus.execute<BootstrapAdminCommand, Result<CreatedStaffUser, DomainError>>(
          new BootstrapAdminCommand('admin@empresa.pe', 'Dueña de la Empresa'),
        ),
      );
      const again = await bus.execute<BootstrapAdminCommand, Result<CreatedStaffUser, DomainError>>(
        new BootstrapAdminCommand('otro@empresa.pe', 'Otro'),
      );
      expect(again.ok ? null : again.error.code).toBe('iam.already_bootstrapped');
    });

    it('rechaza credenciales inválidas con 401 Problem Details y WWW-Authenticate', async () => {
      const res = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'admin@empresa.pe', password: 'no es la clave' })
        .expect(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
      expect(res.body).toMatchObject({ code: 'iam.invalid_credentials', status: 401 });
    });

    it('entra con la contraseña temporal: cookies seguras y pasos pendientes', async () => {
      const res = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'ADMIN@empresa.pe', password: admin.temporaryPassword })
        .expect(200);
      expect(res.body).toMatchObject({
        tokenType: 'Bearer',
        pending: ['password_change', 'totp_enrollment'],
      });
      expect(res.headers['cache-control']).toBe('no-store');

      const cookies = cookiesOf(res);
      expect(cookies.erp_refresh!.attributes).toContain('httponly');
      expect(cookies.erp_refresh!.attributes).toContain('secure');
      expect(cookies.erp_refresh!.attributes).toContain('samesite=strict');
      expect(cookies.erp_refresh!.attributes).toContain('path=/api/v1/auth');
      expect(cookies.erp_csrf!.attributes).not.toContain('httponly');
      token = res.body.accessToken;
    });

    it('con pasos pendientes solo permite resolverlos', async () => {
      const blocked = await http().get('/api/v1/settings/effective').set(bearer()).expect(403);
      expect(blocked.body).toMatchObject({
        code: 'auth.pending_steps',
        details: { pending: ['password_change', 'totp_enrollment'] },
      });

      const me = await http().get('/api/v1/auth/me').set(bearer()).expect(200);
      expect(me.body).toMatchObject({
        email: 'admin@empresa.pe',
        status: 'invited',
        roles: ['admin'],
        totpEnabled: false,
      });
      expect(me.body.permissions).toEqual(
        expect.arrayContaining(['erp:users.manage', 'ecommerce:promotions.write']),
      );
    });

    it('cambia la contraseña temporal (valida la política)', async () => {
      const weak = await http()
        .post('/api/v1/auth/password')
        .set(bearer())
        .send({ currentPassword: admin.temporaryPassword, newPassword: 'corta' })
        .expect(422);
      expect(weak.body.code).toBe('iam.password_too_short');

      const res = await http()
        .post('/api/v1/auth/password')
        .set(bearer())
        .send({ currentPassword: admin.temporaryPassword, newPassword: ADMIN_PASSWORD })
        .expect(200);
      expect(res.body.pending).toEqual(['totp_enrollment']);
      token = res.body.accessToken;
      session = sessionFrom(res);
    });

    it('activa 2FA con la app autenticadora', async () => {
      const start = await http().post('/api/v1/auth/totp/enrollment').set(bearer()).expect(201);
      expect(start.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
      totpSecret = start.body.secret;

      const wrong = await http()
        .post('/api/v1/auth/totp/enrollment/confirm')
        .set(bearer())
        .send({ code: totpNow() === '000000' ? '111111' : '000000' })
        .expect(422);
      expect(wrong.body.code).toBe('iam.invalid_totp');
      await http()
        .post('/api/v1/auth/totp/enrollment/confirm')
        .set(bearer())
        .send({ code: totpNow() })
        .expect(204);
    });

    it('el refresh exige CSRF, rota el token y refleja el 2FA activo', async () => {
      const noCsrf = await http()
        .post('/api/v1/auth/refresh')
        .set('Cookie', `erp_refresh=${session.refresh}; erp_csrf=${session.csrf}`)
        .expect(403);
      expect(noCsrf.body.code).toBe('auth.csrf_mismatch');

      const res = await http().post('/api/v1/auth/refresh').set(sessionHeaders(session)).expect(200);
      expect(res.body.pending).toEqual([]);
      const rotated = sessionFrom(res);
      expect(rotated.refresh).not.toBe(session.refresh);

      // Reutilizar el refresh anterior = robo probable: se revoca toda la familia.
      const reused = await http().post('/api/v1/auth/refresh').set(sessionHeaders(session)).expect(401);
      expect(reused.body.code).toBe('iam.refresh_token_reused');
      expect(cookiesOf(reused).erp_refresh!.attributes).toContain('expires=thu, 01 jan 1970');
      await http().post('/api/v1/auth/refresh').set(sessionHeaders(rotated)).expect(401);
    });

    it('con 2FA activo el login pide el código', async () => {
      const missing = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'admin@empresa.pe', password: ADMIN_PASSWORD })
        .expect(401);
      expect(missing.body.code).toBe('iam.totp_required');

      const res = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'admin@empresa.pe', password: ADMIN_PASSWORD, totpCode: totpNow() })
        .expect(200);
      expect(res.body.pending).toEqual([]);
      adminToken = res.body.accessToken;
      session = sessionFrom(res);
    });

    it('publica el JWKS y back-ecommerce puede verificar el token solo con la clave pública', async () => {
      const jwks = await http().get('/api/v1/.well-known/jwks.json').expect(200);
      expect(jwks.headers['cache-control']).toBe('public, max-age=300');
      expect(jwks.body.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
      expect(jwks.body.keys[0]).not.toHaveProperty('d');

      const { payload } = await jwtVerify(adminToken, createLocalJWKSet(jwks.body), {
        issuer: 'commerce-erp',
        audience: 'ecommerce',
      });
      expect(payload).toMatchObject({ email: 'admin@empresa.pe', amr: ['pwd', 'otp'] });
      expect(payload.permissions).toContain('ecommerce:promotions.write');
    });

    it('el admin da de alta personal y gestiona sus roles', async () => {
      const auth = { Authorization: `Bearer ${adminToken}` };
      const created = await http()
        .post('/api/v1/users')
        .set(auth)
        .send({ email: 'luis@empresa.pe', fullName: 'Luis Quispe', roles: ['sales'] })
        .expect(201);
      expect(created.body).toMatchObject({ email: 'luis@empresa.pe', temporaryPassword: expect.any(String) });

      const duplicated = await http()
        .post('/api/v1/users')
        .set(auth)
        .send({ email: 'luis@empresa.pe', fullName: 'Luis Quispe', roles: ['sales'] })
        .expect(409);
      expect(duplicated.body.code).toBe('iam.email_taken');

      await http()
        .put(`/api/v1/users/${created.body.id}/roles`)
        .set(auth)
        .send({ roles: ['sales', 'billing'] })
        .expect(204);
      const assignments = await app
        .get(PrismaService)
        .userRole.findMany({ where: { userId: created.body.id }, include: { role: true } });
      expect(assignments.map((a) => [a.role.code, a.assignedByUserId]).sort()).toEqual([
        ['billing', admin.id],
        ['sales', admin.id],
      ]);
      const own = await http()
        .put(`/api/v1/users/${admin.id}/roles`)
        .set(auth)
        .send({ roles: ['sales'] })
        .expect(403);
      expect(own.body.code).toBe('iam.cannot_change_own_roles');

      // Sin el permiso erp:users.manage no se puede administrar usuarios.
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'luis@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      const changed = await http()
        .post('/api/v1/auth/password')
        .set({ Authorization: `Bearer ${login.body.accessToken}` })
        .send({ currentPassword: created.body.temporaryPassword, newPassword: 'la llama sube al nevado' })
        .expect(200);
      salesToken = changed.body.accessToken;
      const forbidden = await http()
        .post('/api/v1/users')
        .set({ Authorization: `Bearer ${changed.body.accessToken}` })
        .send({ email: 'x@empresa.pe', fullName: 'X Y', roles: [] })
        .expect(403);
      expect(forbidden.body).toMatchObject({
        code: 'auth.missing_permissions',
        details: { missing: ['erp:users.manage'] },
      });
    });

    it('el admin consulta el personal, lo suspende, lo reactiva y restablece su contraseña', async () => {
      const auth = { Authorization: `Bearer ${adminToken}` };
      const created = await http()
        .post('/api/v1/users')
        .set(auth)
        .send({ email: 'rosa@empresa.pe', fullName: 'Rosa Mamani', roles: ['warehouse'] })
        .expect(201);
      const id: string = created.body.id;

      const roles = await http().get('/api/v1/roles').set(auth).expect(200);
      const warehouseRole = roles.body.find((role: { code: string }) => role.code === 'warehouse');
      expect(warehouseRole).toMatchObject({ isSystem: true, userCount: 1 });
      expect(warehouseRole.permissions).toContainEqual({
        code: 'erp:inventory.read',
        description: expect.any(String),
      });

      const list = await http().get('/api/v1/users?q=MAMANI&role=warehouse').set(auth).expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        page: 1,
        items: [{ id, status: 'invited', roles: ['warehouse'] }],
      });
      expect((await http().get('/api/v1/users?status=suspended').set(auth).expect(200)).body.total).toBe(0);

      const login = () =>
        http()
          .post('/api/v1/auth/login')
          .send({ email: 'rosa@empresa.pe', password: created.body.temporaryPassword });
      await login().expect(200);
      const detail = await http().get(`/api/v1/users/${id}`).set(auth).expect(200);
      expect(detail.body).toMatchObject({ activeSessions: 1, mustChangePassword: true, totpEnabled: false });
      expect(detail.body.permissions).toContain('erp:inventory.read');
      expect(detail.body.recentLogins[0]).toMatchObject({ succeeded: true });

      await http().post(`/api/v1/users/${id}/suspend`).set(auth).expect(204);
      expect((await login().expect(401)).body.code).toBe('iam.account_disabled');
      expect((await http().get(`/api/v1/users/${id}`).set(auth).expect(200)).body).toMatchObject({
        status: 'suspended',
        activeSessions: 0,
      });
      const again = await http().post(`/api/v1/users/${id}/suspend`).set(auth).expect(409);
      expect(again.body.code).toBe('iam.account_already_disabled');
      const self = await http().post(`/api/v1/users/${admin.id}/suspend`).set(auth).expect(403);
      expect(self.body.code).toBe('iam.cannot_change_own_account');

      await http().post(`/api/v1/users/${id}/reactivate`).set(auth).expect(204);
      await login().expect(200);
      const reset = await http().post(`/api/v1/users/${id}/password-reset`).set(auth).expect(200);
      expect(reset.headers['cache-control']).toBe('no-store');
      await login().expect(401);
      await http()
        .post('/api/v1/auth/login')
        .send({ email: 'rosa@empresa.pe', password: reset.body.temporaryPassword })
        .expect(200);
      await http().get('/api/v1/users/0193a1b2-c3d4-7e5f-8a6b-999999999999').set(auth).expect(404);

      // Queda suspendida para no cambiar a los destinatarios del resumen de avisos.
      await http().post(`/api/v1/users/${id}/suspend`).set(auth).expect(204);
    });

    it('cerrar sesión revoca el refresh token y borra las cookies', async () => {
      const res = await http().post('/api/v1/auth/logout').set(sessionHeaders(session)).expect(204);
      expect(cookiesOf(res).erp_refresh!.attributes).toContain('expires=thu, 01 jan 1970');
      const after = await http().post('/api/v1/auth/refresh').set(sessionHeaders(session)).expect(401);
      expect(after.body.code).toBe('iam.invalid_refresh_token');
    });
  });

  describe('salud, seguridad y correlation id', () => {
    it('GET /health responde ok con la base de datos arriba', async () => {
      const res = await http().get('/api/v1/health').expect(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.info.database.status).toBe('up');
      expect(res.headers['x-correlation-id']).toMatch(UUID_PATTERN);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });

    it('respeta el correlation id enviado por el BFF', async () => {
      const id = '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b';
      const res = await http().get('/api/v1/health').set('x-correlation-id', id).expect(200);
      expect(res.headers['x-correlation-id']).toBe(id);
    });
  });

  describe('settings (parámetros con vigencia desde las semillas)', () => {
    it('exige el token del personal', async () => {
      const res = await http().get('/api/v1/settings/effective').expect(401);
      expect(res.body.code).toBe('auth.missing_token');
    });

    it('lista los parámetros vigentes en una fecha', async () => {
      const res = await http()
        .get('/api/v1/settings/effective?date=2026-12-10')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      const byKey = Object.fromEntries(
        res.body.settings.map((s: { key: string; value: unknown }) => [s.key, s.value]),
      );
      expect(res.body.date).toBe('2026-12-10');
      expect(byKey.igv_rate).toBe('0.18');
      expect(byKey.uit).toBe('5500');
      expect(byKey.return_window_days).toBe(30);
      expect(byKey.invoice_match_tolerance).toEqual({ percent: 1, amountCents: 100 });
    });

    it('usa el valor que estaba vigente en una fecha pasada', async () => {
      const res = await http()
        .get('/api/v1/settings/tax_parameter/uit?date=2025-06-01')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(res.body).toMatchObject({ key: 'uit', value: '5350', validTo: '2025-12-31' });
    });

    it('responde 404 en Problem Details si no hay valor vigente', async () => {
      const res = await http()
        .get('/api/v1/settings/tax_parameter/no_existe')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body).toMatchObject({ code: 'setting.not_effective', status: 404 });
      expect(res.body.correlationId).toMatch(UUID_PATTERN);
    });

    it('valida la entrada y rechaza parámetros desconocidos (422)', async () => {
      const bad = await http()
        .get('/api/v1/settings/effective?date=10-12-2026')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(422);
      expect(bad.body.errors).toEqual([
        { field: 'date', messages: ['date debe tener el formato YYYY-MM-DD'] },
      ]);
      const extra = await http()
        .get('/api/v1/settings/effective?hack=1')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(422);
      expect(extra.body.errors[0].field).toBe('hack');
      await http()
        .get('/api/v1/settings/otro_tipo/uit')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(422);
    });

    describe('versiones con vigencia y sincronización con la tienda (doc 17 §3.6)', () => {
      const admin = () => ({ Authorization: `Bearer ${adminToken}` });
      const sales = () => ({ Authorization: `Bearer ${salesToken}` });
      const dayFrom = (days: number) => limaDate(new Date(Date.now() + days * 86_400_000));
      const settingsEvents = () =>
        app.get(PrismaService).outboxEvent.findMany({
          where: { eventType: 'SettingsChanged' },
          orderBy: { occurredAt: 'asc' },
        });
      const RETURNS = '/api/v1/settings/business_policy/return_window_days/versions';

      it('programa versiones futuras, auditadas, y publica la foto de la clave a la tienda', async () => {
        const future = dayFrom(40);
        const version = { value: 15, validFrom: future, notes: 'Plazo de campaña' };
        await http().post(RETURNS).send(version).expect(401);
        await http().post(RETURNS).set(sales()).send(version).expect(403);
        const code = async (body: object, path = RETURNS) =>
          (await http().post(path).set(admin()).send(body).expect(422)).body.code;
        expect(await code({ ...version, validFrom: dayFrom(-1) })).toBe('settings.retroactive_change');
        expect(await code({ ...version, value: 0 })).toBe('settings.invalid_value');
        expect(await code(version, '/api/v1/settings/tax_parameter/return_window_days/versions')).toBe(
          'settings.wrong_kind',
        );
        await http()
          .post(RETURNS)
          .set(admin())
          .send({ ...version, notes: 'x' })
          .expect(422);

        const before = (await settingsEvents()).length;
        const created = await http().post(RETURNS).set(admin()).send(version).expect(201);
        expect(created.body).toMatchObject({
          kind: 'business_policy',
          key: 'return_window_days',
          value: 15,
          validFrom: future,
          validTo: null,
        });
        const again = await http().post(RETURNS).set(admin()).send(version).expect(409);
        expect(again.body.code).toBe('settings.version_exists');
        const history = await http().get(RETURNS).set(sales()).expect(200);
        expect(
          history.body.map((v: { value: unknown; validFrom: string }) => [v.value, v.validFrom]),
        ).toEqual([
          [30, '2026-01-01'],
          [15, future],
        ]);

        const events = await settingsEvents();
        expect(events).toHaveLength(before + 1);
        expect(events.at(-1)!.payload).toEqual({
          changes: [
            {
              kind: 'business_policy',
              key: 'return_window_days',
              value: 30,
              validFrom: '2026-01-01',
              validTo: null,
            },
            {
              kind: 'business_policy',
              key: 'return_window_days',
              value: 15,
              validFrom: future,
              validTo: null,
            },
          ],
        });
        const audit = await app.get(PrismaService).auditLog.findFirstOrThrow({
          where: { action: 'settings.version_created' },
          orderBy: { occurredAt: 'desc' },
        });
        expect(audit).toMatchObject({ actorType: 'user', entityType: 'business_policy' });

        const effective = await http()
          .get(`/api/v1/settings/business_policy/return_window_days?date=${future}`)
          .set(admin())
          .expect(200);
        expect(effective.body.value).toBe(15);

        // Una clave que la tienda no usa se versiona sin avisarle.
        await http()
          .post('/api/v1/settings/tax_parameter/uit/versions')
          .set(admin())
          .send({ value: '5600', validFrom: dayFrom(400), notes: 'UIT del próximo año' })
          .expect(201);
        expect(await settingsEvents()).toHaveLength(before + 1);

        // Valor estructurado con fecha de fin (inclusiva).
        const rates = await http()
          .post('/api/v1/settings/tax_parameter/detraction_rates/versions')
          .set(admin())
          .send({
            value: { '037': 0.12 },
            validFrom: dayFrom(10),
            validTo: dayFrom(20),
            notes: 'Tasas temporales',
          })
          .expect(201);
        expect(rates.body).toMatchObject({ value: { '037': 0.12 }, validTo: dayFrom(20) });
        const lastDay = await http()
          .get(`/api/v1/settings/tax_parameter/detraction_rates?date=${dayFrom(20)}`)
          .set(admin())
          .expect(200);
        expect(lastDay.body.value).toEqual({ '037': 0.12 });

        // Dos administradores a la vez: el índice único decide y el segundo no escribe nada.
        const repository = app.get<SettingsRepository>(SETTINGS_REPOSITORY);
        const [existing] = await repository.findAll({ kind: 'business_policy', key: 'return_window_days' });
        const raced = await repository.addVersion(
          { ...existing!, validFrom: future, notes: 'En carrera' },
          { actorId: (await app.get(PrismaService).user.findFirstOrThrow()).id, at: new Date() },
          [],
        );
        expect(raced).toBe(false);
      });

      it('reenvía a la tienda la foto completa de sus parámetros', async () => {
        await http().post('/api/v1/settings/ecommerce-sync').set(sales()).expect(403);
        const before = (await settingsEvents()).length;
        const res = await http().post('/api/v1/settings/ecommerce-sync').set(admin()).expect(200);
        expect(res.body).toEqual({
          keys: [
            'igv_rate',
            'pending_payment_expiry_minutes',
            'return_window_days',
            'support_business_hours',
            'support_sla_targets',
          ],
          company: false,
        });
        const events = await settingsEvents();
        expect(events).toHaveLength(before + 1);
        const keys = (events.at(-1)!.payload as { changes: { key: string }[] }).changes.map((c) => c.key);
        expect(new Set(keys)).toEqual(
          new Set([
            'igv_rate',
            'pending_payment_expiry_minutes',
            'return_window_days',
            'support_business_hours',
            'support_sla_targets',
          ]),
        );
      });
    });
  });

  it('rutas inexistentes responden 404 en Problem Details', async () => {
    const res = await http().get('/api/v1/no-existe').expect(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.type).toBe('about:blank');
  });

  it('publica el documento OpenAPI', async () => {
    const res = await http().get('/api/docs-json').expect(200);
    expect(Object.keys(res.body.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/health',
        '/api/v1/settings/effective',
        '/api/v1/settings/{kind}/{key}',
        '/api/v1/auth/login',
        '/api/v1/auth/refresh',
        '/api/v1/users',
        '/api/v1/.well-known/jwks.json',
        '/api/v1/products',
        '/api/v1/products/{id}',
        '/api/v1/variants/{variantId}/price',
      ]),
    );
  });

  describe('products (maestro, precios con historial y outbox)', () => {
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    let productId = '';
    let variantIds: string[] = [];

    const outboxOf = (aggregateId: string) =>
      app.get(PrismaService).outboxEvent.findMany({ where: { aggregateId }, orderBy: { occurredAt: 'asc' } });

    it('crea categoría, marca y un producto con variantes; escribe ProductCreated en el outbox', async () => {
      const category = await http()
        .post('/api/v1/product-categories')
        .set(admin())
        .send({ code: 'ropa', name: 'Ropa' })
        .expect(201);
      const brand = await http().post('/api/v1/brands').set(admin()).send({ name: 'Marca Perú' }).expect(201);
      await http().post('/api/v1/brands').set(admin()).send({ name: 'MARCA PERÚ' }).expect(409);
      const categories = await http().get('/api/v1/product-categories').set(admin()).expect(200);
      expect(categories.body).toEqual([
        expect.objectContaining({ code: 'ROPA', name: 'Ropa', parentId: null }),
      ]);

      const res = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({
          name: 'Polo básico',
          kind: 'variant',
          categoryId: category.body.id,
          brandId: brand.body.id,
          variants: [
            { sku: 'polo-roj-s', optionValues: { Color: 'Rojo', Talla: 'S' }, barcode: '7751271002141' },
            { sku: 'POLO-ROJ-M', optionValues: { Color: 'Rojo', Talla: 'M' }, weightGrams: 180 },
          ],
        })
        .expect(201);
      expect(res.body).toMatchObject({ id: expect.stringMatching(UUID_PATTERN), version: 0 });
      expect(res.headers.location).toBe(`/api/v1/products/${res.body.id}`);
      productId = res.body.id;
      variantIds = res.body.variantIds;

      const [event] = await outboxOf(productId);
      expect(event).toMatchObject({
        eventType: 'ProductCreated',
        eventVersion: 1,
        aggregateType: 'Product',
        publishedAt: null,
      });
      expect(event!.payload).toMatchObject({
        productId,
        version: 0,
        variants: [{ sku: 'POLO-ROJ-S' }, { sku: 'POLO-ROJ-M' }],
      });

      const variants = await app
        .get(PrismaService)
        .variant.findMany({ where: { productId }, orderBy: { sku: 'asc' } });
      expect(variants.map((v) => [v.sku, v.taxCategory, v.igvAffectationCode, v.baseUomCode])).toEqual([
        ['POLO-ROJ-M', 'gravado', '10', 'NIU'],
        ['POLO-ROJ-S', 'gravado', '10', 'NIU'],
      ]);
    });

    it('rechaza SKUs repetidos, datos inválidos y tipos no soportados', async () => {
      const duplicated = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Otro', kind: 'simple', variants: [{ sku: 'POLO-ROJ-M' }] })
        .expect(409);
      expect(duplicated.body).toMatchObject({
        code: 'products.sku_taken',
        details: { skus: ['POLO-ROJ-M'] },
      });

      const badBarcode = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Taza', kind: 'simple', variants: [{ sku: 'TAZA-1', barcode: '7751271002142' }] })
        .expect(422);
      expect(badBarcode.body.code).toBe('products.invalid_barcode');

      await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Pack', kind: 'bundle', variants: [{ sku: 'PACK-1' }] })
        .expect(422);
    });

    it('lee, busca y edita con concurrencia optimista', async () => {
      const detail = await http().get(`/api/v1/products/${productId}`).set(admin()).expect(200);
      expect(detail.body).toMatchObject({
        name: 'Polo básico',
        kind: 'variant',
        category: { code: 'ROPA' },
        brand: { name: 'Marca Perú' },
        version: 0,
        variants: [
          { sku: 'POLO-ROJ-S', name: 'Polo básico - Rojo / S', barcode: '7751271002141', price: null },
          { sku: 'POLO-ROJ-M', weightGrams: 180, price: null },
        ],
      });

      for (const q of ['polo-roj', '7751271002141', 'básico']) {
        const found = await http().get('/api/v1/products').query({ q, pageSize: 5 }).set(admin()).expect(200);
        expect(found.body).toMatchObject({ page: 1, pageSize: 5, total: 1, items: [{ id: productId }] });
      }
      const none = await http()
        .get('/api/v1/products')
        .query({ q: 'no-existe', status: 'active' })
        .set(admin())
        .expect(200);
      expect(none.body).toMatchObject({ total: 0, items: [] });

      const updated = await http()
        .patch(`/api/v1/products/${productId}`)
        .set(admin())
        .send({ name: 'Polo pima', version: 0 })
        .expect(200);
      expect(updated.body.version).toBe(1);
      const stale = await http()
        .patch(`/api/v1/products/${productId}`)
        .set(admin())
        .send({ name: 'Polo viejo', version: 0 })
        .expect(409);
      expect(stale.body.code).toBe('products.version_mismatch');

      const added = await http()
        .post(`/api/v1/products/${productId}/variants`)
        .set(admin())
        .send({ sku: 'POLO-AZU-M', optionValues: { color: 'Azul', talla: 'M' } })
        .expect(201);
      expect(added.body).toMatchObject({ version: 2 });
      variantIds = added.body.variantIds;
      await http()
        .patch(`/api/v1/products/${productId}/variants/${variantIds[2]}`)
        .set(admin())
        .send({ isSellable: false })
        .expect(200);

      const events = await outboxOf(productId);
      expect(events.map((e) => [e.eventType, (e.payload as { version: number }).version])).toEqual([
        ['ProductCreated', 0],
        ['ProductUpdated', 1],
        ['ProductUpdated', 2],
        ['ProductUpdated', 3],
      ]);
    });

    it('fija precios con IGV, guarda el historial con el autor y publica PriceChanged', async () => {
      const variantId = variantIds[0]!;
      const set = (body: object) => http().put(`/api/v1/variants/${variantId}/price`).set(admin()).send(body);

      expect((await set({ priceCents: 5990, reason: 'Precio de lanzamiento' }).expect(200)).body).toEqual({
        variantId,
        changed: true,
      });
      expect((await set({ priceCents: 5990 }).expect(200)).body.changed).toBe(false);

      const fake = await set({ priceCents: 4990, compareAtPriceCents: 7990 }).expect(422);
      expect(fake.body).toMatchObject({
        code: 'products.compare_at_not_charged',
        details: { highestRecentPriceCents: 5990 },
      });
      await set({ priceCents: 4990, compareAtPriceCents: 5990, minimumPriceCents: 3990 }).expect(200);

      const me = await http().get('/api/v1/auth/me').set(admin()).expect(200);
      const history = await http()
        .get(`/api/v1/variants/${variantId}/price-history`)
        .set(admin())
        .expect(200);
      expect(history.body).toEqual([
        expect.objectContaining({
          priceCents: 4990,
          compareAtPriceCents: 5990,
          validTo: null,
          changedByUserId: me.body.id,
        }),
        expect.objectContaining({
          priceCents: 5990,
          reason: 'Precio de lanzamiento',
          validTo: expect.any(String),
        }),
      ]);

      const detail = await http().get(`/api/v1/products/${productId}`).set(admin()).expect(200);
      expect(detail.body.variants[0].price).toEqual({
        priceCents: 4990,
        compareAtPriceCents: 5990,
        minimumPriceCents: 3990,
        currency: 'PEN',
      });
      const prices = await outboxOf(variantId);
      expect(
        prices.map((e) => [e.eventType, (e.payload as { version: number; priceCents: number }).priceCents]),
      ).toEqual([
        ['PriceChanged', 5990],
        ['PriceChanged', 4990],
      ]);

      await http()
        .put('/api/v1/variants/0193a1b2-c3d4-7e5f-8a6b-00000000dead/price')
        .set(admin())
        .send({ priceCents: 100 })
        .expect(404);
    });

    it('respeta los permisos: ventas lee pero no edita productos ni precios', async () => {
      const sales = { Authorization: `Bearer ${salesToken}` };
      await http().get('/api/v1/products').set(sales).expect(200);
      const write = await http()
        .patch(`/api/v1/products/${productId}`)
        .set(sales)
        .send({ name: 'X' })
        .expect(403);
      expect(write.body.details.missing).toEqual(['erp:products.write']);
      const price = await http()
        .put(`/api/v1/variants/${variantIds[0]}/price`)
        .set(sales)
        .send({ priceCents: 1 })
        .expect(403);
      expect(price.body.details.missing).toEqual(['erp:prices.write']);
      await http().get('/api/v1/products').expect(401);
    });

    it('archivar es definitivo', async () => {
      await http()
        .put(`/api/v1/products/${productId}/variants/${variantIds[1]}/status`)
        .set(admin())
        .send({ status: 'inactive' })
        .expect(200);
      await http()
        .put(`/api/v1/products/${productId}/status`)
        .set(admin())
        .send({ status: 'archived' })
        .expect(200);
      const locked = await http()
        .patch(`/api/v1/products/${productId}`)
        .set(admin())
        .send({ name: 'Otra' })
        .expect(422);
      expect(locked.body.code).toBe('products.archived');
      const archived = await http()
        .get('/api/v1/products')
        .query({ status: 'archived' })
        .set(admin())
        .expect(200);
      expect(archived.body.items[0].variants.every((v: { status: string }) => v.status === 'archived')).toBe(
        true,
      );
    });
  });

  describe('imports (carga masiva de productos por CSV)', () => {
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    const HEADER =
      'grupo;nombre;descripcion;categoria;marca;sku;nombre_variante;opcion_1;valor_1;opcion_2;valor_2;opcion_3;valor_3;codigo_barras;afectacion_igv;vendible;peso_gramos;precio;precio_minimo';
    const upload = (lines: string[], encoding: 'utf8' | 'latin1' = 'utf8', token = adminToken) =>
      http()
        .post('/api/v1/imports/products')
        .set('Authorization', `Bearer ${token}`)
        .attach('file', Buffer.from([HEADER, ...lines].join('\r\n'), encoding), {
          filename: 'productos.csv',
          contentType: 'application/vnd.ms-excel',
        });

    it('descarga la plantilla en UTF-8 con BOM y exige el permiso de importar', async () => {
      const res = await http()
        .get('/api/v1/imports/templates/products')
        .set(admin())
        .buffer(true)
        .expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('plantilla-productos.csv');
      expect(res.text.charCodeAt(0)).toBe(0xfeff);
      expect(res.text).toContain('grupo,nombre,descripcion');
      await http().get('/api/v1/imports').set('Authorization', `Bearer ${salesToken}`).expect(403);
      await upload([';Taza;;;;X-1;;;;;;;;;;;;;'], 'utf8', salesToken).expect(403);
    });

    it('rechaza un archivo con encabezados ajenos a la plantilla sin crear el trabajo', async () => {
      const res = await http()
        .post('/api/v1/imports/products')
        .set(admin())
        .attach('file', Buffer.from('codigo;descripcion\nA;B'), 'otro.csv')
        .expect(422);
      expect(res.body).toMatchObject({
        code: 'imports.invalid_header',
        details: { missing: ['nombre', 'sku'] },
      });
      expect(await app.get(PrismaService).importJob.count()).toBe(0);
    });

    it('simula con errores por fila y no deja ejecutar', async () => {
      const res = await upload([
        'CHOMPA;Chompa de alpaca;;ROPA;Marca Perú;CHOMPA-S;;Talla;S;;;;;;;;;189,90;',
        'CHOMPA;Chompa de alpaca;;;;POLO-ROJ-S;;Talla;M;;;;;;;;;189,90;',
        ';Gorro;;NOEXISTE;;GORRO-1;;;;;;;;;;;;abc;',
      ]).expect(201);
      expect(res.body).toMatchObject({
        entity: 'products',
        mode: 'dry_run',
        status: 'validated',
        totalRows: 3,
        okRows: 0,
        errorRows: 3,
        file: { name: 'productos.csv' },
      });
      const rows = await http()
        .get(`/api/v1/imports/${res.body.id}/rows?status=error`)
        .set(admin())
        .expect(200);
      expect(
        rows.body.items.map((r: { rowNumber: number; errors: { code: string }[] }) => [
          r.rowNumber,
          r.errors.map((e) => e.code),
        ]),
      ).toEqual([
        [2, ['imports.group_has_errors']],
        [3, ['imports.sku_taken']],
        [4, ['imports.invalid_amount']],
      ]);
      const blocked = await http().post(`/api/v1/imports/${res.body.id}/execute`).set(admin()).expect(422);
      expect(blocked.body.code).toBe('imports.has_errors');
      const stored = await app
        .get(PrismaService)
        .fileObject.findUniqueOrThrow({ where: { id: res.body.file.id } });
      expect(stored).toMatchObject({
        classification: 'private',
        ownerType: 'import_job',
        contentType: 'text/csv',
      });
    });

    it('simula y ejecuta: crea productos con variantes y precios y escribe sus eventos', async () => {
      // Windows-1252 (el «CSV» clásico de Excel): las tildes deben llegar bien.
      const simulated = await upload(
        [
          'CHOMPA;Chompa de alpaca;Tejida a mano;ROPA;marca perú;chompa-s;;Talla;S;;;;;;;;450;189,90;150',
          'CHOMPA;;;;;chompa-m;;Talla;M;;;;;;;;480;189,90;',
          ';Llavero Machu Picchu;;;;LLAV-01;;;;;;;;;exonerado;si;;S/ 12.00;',
        ],
        'latin1',
      ).expect(201);
      expect(simulated.body).toMatchObject({ okRows: 3, errorRows: 0 });
      const prisma = app.get(PrismaService);
      expect(
        await prisma.variant.count({ where: { sku: { in: ['CHOMPA-S', 'CHOMPA-M', 'LLAV-01'] } } }),
      ).toBe(0);

      const id = simulated.body.id as string;
      const executed = await http().post(`/api/v1/imports/${id}/execute`).set(admin()).expect(200);
      expect(executed.body).toMatchObject({ mode: 'execute', status: 'completed', okRows: 3, errorRows: 0 });
      expect(executed.body.startedAt).not.toBeNull();

      const chompa = await prisma.product.findFirstOrThrow({
        where: { name: 'Chompa de alpaca' },
        include: { variants: { orderBy: { sku: 'asc' } }, category: true, brand: true },
      });
      expect(chompa).toMatchObject({
        kind: 'variant',
        description: 'Tejida a mano',
        category: { code: 'ROPA' },
        brand: { name: 'Marca Perú' },
      });
      expect(chompa.variants.map((v) => [v.sku, v.weightGrams])).toEqual([
        ['CHOMPA-M', 480],
        ['CHOMPA-S', 450],
      ]);
      const llavero = await prisma.variant.findUniqueOrThrow({ where: { sku: 'LLAV-01' } });
      expect(llavero).toMatchObject({ taxCategory: 'exonerado', igvAffectationCode: '20' });

      const price = await http().get(`/api/v1/products/${chompa.id}`).set(admin()).expect(200);
      expect(
        price.body.variants.map((v: { sku: string; price: { priceCents: number } | null }) => [
          v.sku,
          v.price?.priceCents,
        ]),
      ).toEqual(expect.arrayContaining([['CHOMPA-S', 18_990]]));
      const events = await prisma.outboxEvent.findMany({
        where: { aggregateId: { in: [chompa.id, ...chompa.variants.map((v) => v.id)] } },
      });
      expect(events.map((e) => e.eventType).sort()).toEqual([
        'PriceChanged',
        'PriceChanged',
        'ProductCreated',
      ]);

      const rows = await http().get(`/api/v1/imports/${id}/rows`).set(admin()).expect(200);
      expect(rows.body).toMatchObject({ total: 3, page: 1 });
      expect(rows.body.items[0]).toMatchObject({
        rowNumber: 2,
        status: 'ok',
        createdEntityType: 'variant',
        data: { sku: 'chompa-s', marca: 'marca perú' },
      });

      const again = await http().post(`/api/v1/imports/${id}/execute`).set(admin()).expect(409);
      expect(again.body.code).toBe('imports.already_executed');
      const list = await http().get('/api/v1/imports?entity=products').set(admin()).expect(200);
      expect(list.body).toMatchObject({
        total: 2,
        items: [{ id, status: 'completed' }, { status: 'validated' }],
      });
      await http().get('/api/v1/imports/0193a1b2-c3d4-7e5f-8a6b-00000000dead').set(admin()).expect(404);
    });
  });

  describe('integration (relay del outbox hacia back-ecommerce)', () => {
    const relay = (token?: string) => {
      const req = http().get('/api/v1/internal/outbox/relay');
      return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
    };
    const pending = () => app.get(PrismaService).outboxEvent.findMany({ where: { publishedAt: null } });

    it('el endpoint del Cron exige CRON_SECRET', async () => {
      await relay().expect(401);
      await relay('otro-secreto-cualquiera').expect(401);
      expect(receiver.received).toHaveLength(0);
    });

    it('si back-ecommerce falla, reintenta con espera y guarda el error', async () => {
      const before = await pending();
      expect(before.length).toBeGreaterThan(0);
      receiver.respondWith(503);

      const res = await relay(CRON_SECRET).expect(200);
      expect(res.body).toEqual({ claimed: before.length, published: 0, failed: before.length, parked: 0 });
      const after = await pending();
      expect(after.every((row) => row.attempts === 1 && row.lastError?.startsWith('HTTP 503'))).toBe(true);
      expect(after.every((row) => row.nextAttemptAt.getTime() > Date.now())).toBe(true);

      // Todavía en espera: el siguiente barrido no los toma.
      await relay(CRON_SECRET).expect(200, { claimed: 0, published: 0, failed: 0, parked: 0 });
    });

    it('entrega cada evento firmado, en orden, y lo marca publicado', async () => {
      const prisma = app.get(PrismaService);
      await prisma.outboxEvent.updateMany({
        where: { publishedAt: null },
        data: { nextAttemptAt: new Date(0) },
      });
      receiver.respondWith(200);
      receiver.received.length = 0;
      const total = (await pending()).length;

      const res = await relay(CRON_SECRET).expect(200);
      expect(res.body).toMatchObject({ claimed: total, published: total, failed: 0 });
      expect(await pending()).toHaveLength(0);

      expect(receiver.received).toHaveLength(total);
      const events = [];
      for (const { headers, body } of receiver.received) {
        const verified = await verifyIntegrationWebhook({
          id: headers['webhook-id'],
          timestamp: headers['webhook-timestamp'],
          signature: headers['webhook-signature'],
          body,
          secrets: [EVENTS_SECRET],
          now: new Date(),
        });
        expect(verified).toEqual({ ok: true });
        const parsed = parseIntegrationEvent(JSON.parse(body));
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
          expect(parsed.event.producer).toBe('erp');
          expect(parsed.event.eventId).toBe(headers['webhook-id']);
          events.push(parsed.event);
        }
      }
      const times = events.map((event) => event.occurredAt);
      expect(times).toEqual([...times].sort());
      expect(events.map((event) => event.eventType)).toEqual(
        expect.arrayContaining(['ProductCreated', 'ProductUpdated', 'PriceChanged']),
      );

      // Nada pendiente: un nuevo barrido no envía nada.
      await relay(CRON_SECRET).expect(200, { claimed: 0, published: 0, failed: 0, parked: 0 });
      expect(receiver.received).toHaveLength(total);
    });
  });

  describe('approvals (motor común; solicitudes del e-commerce por eventos firmados)', () => {
    const prisma = () => app.get(PrismaService);
    const REQUEST_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e001';
    let managerToken = '';
    let requesterId = '';

    /** Lo que envía el relay del e-commerce: POST firmado sobre el cuerpo crudo. */
    async function deliver(event: object, status: number, secret = EVENTS_SECRET) {
      const body = JSON.stringify(event);
      const headers = await integrationWebhookHeaders({
        id: (event as { eventId: string }).eventId,
        timestamp: Math.floor(Date.now() / 1000),
        body,
        secret,
      });
      return http()
        .post('/api/v1/integration/ecommerce-events')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(status);
    }

    const requested = (requestId: string, eventId: string, discountPercent: number) =>
      createIntegrationEvent(
        approvalRequestedV1,
        { eventId, occurredAt: new Date() },
        {
          requestId,
          documentType: 'ecommerce_promotion',
          documentId: '0193a1b2-c3d4-7e5f-8a6b-00000000e0aa',
          documentVersion: 1,
          requestedBy: { userId: requesterId, name: 'Luis Quispe' },
          title: 'Promoción CYBER — Cyber 2026',
          summary: [{ label: 'Beneficio', value: '40 % de descuento en el pedido' }],
          facts: { amountCents: null, currency: 'PEN', discountPercent },
          requestedAt: new Date().toISOString(),
        },
      );

    it('da de alta a un gerente (rol manager: decide aprobaciones)', async () => {
      const created = await http()
        .post('/api/v1/users')
        .set({ Authorization: `Bearer ${adminToken}` })
        .send({ email: 'gerente@empresa.pe', fullName: 'Gina Gerente', roles: ['manager'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'gerente@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      const changed = await http()
        .post('/api/v1/auth/password')
        .set({ Authorization: `Bearer ${login.body.accessToken}` })
        .send({ currentPassword: created.body.temporaryPassword, newPassword: 'el condor pasa por el valle' })
        .expect(200);
      managerToken = changed.body.accessToken;
      requesterId = (await prisma().user.findUniqueOrThrow({ where: { email: 'luis@empresa.pe' } })).id;
    });

    it('verifica la firma de los eventos del e-commerce', async () => {
      const event = requested(REQUEST_ID, '0193a1b2-c3d4-7e5f-8a6b-00000000e101', 40);
      await http()
        .post('/api/v1/integration/ecommerce-events')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify(event))
        .expect(401);
      await deliver(event, 401, 'otro-secreto-de-al-menos-32-caracteres!!');
      expect(await prisma().approvalRequest.count()).toBe(0);
    });

    it('crea la solicitud con la política de la semilla y no la duplica', async () => {
      const event = requested(REQUEST_ID, '0193a1b2-c3d4-7e5f-8a6b-00000000e101', 40);
      const res = await deliver(event, 200);
      expect(res.body).toMatchObject({ eventType: 'ApprovalRequested', outcome: 'applied' });
      expect((await deliver(event, 200)).body.outcome).toBe('duplicate');

      const mine = await http()
        .get('/api/v1/approvals/mine')
        .set({ Authorization: `Bearer ${salesToken}` })
        .expect(200);
      expect(mine.body).toMatchObject({
        total: 1,
        items: [{ id: REQUEST_ID, status: 'pending', system: 'ecommerce' }],
      });
      // Quien pidió no decide (ni tiene el permiso).
      await http()
        .get('/api/v1/approvals/requests')
        .set({ Authorization: `Bearer ${salesToken}` })
        .expect(403);
    });

    it('el gerente la ve en su bandeja y la aprueba con la versión que vio', async () => {
      const auth = { Authorization: `Bearer ${managerToken}` };
      const inbox = await http().get('/api/v1/approvals/requests?scope=to_decide').set(auth).expect(200);
      expect(inbox.body.items.map((item: { id: string }) => item.id)).toEqual([REQUEST_ID]);
      const detail = await http().get(`/api/v1/approvals/requests/${REQUEST_ID}`).set(auth).expect(200);
      expect(detail.body).toMatchObject({
        canDecide: true,
        discountPercent: 40,
        policy: { name: expect.stringContaining('30') },
        requestedBy: { userId: requesterId },
      });

      const noComment = await http()
        .post(`/api/v1/approvals/requests/${REQUEST_ID}/reject`)
        .set(auth)
        .send({ version: 0 })
        .expect(422);
      expect(noComment.body.status).toBe(422);
      const stale = await http()
        .post(`/api/v1/approvals/requests/${REQUEST_ID}/approve`)
        .set(auth)
        .send({ version: 3 })
        .expect(409);
      expect(stale.body.code).toBe('approvals.version_mismatch');
      const approved = await http()
        .post(`/api/v1/approvals/requests/${REQUEST_ID}/approve`)
        .set(auth)
        .send({ version: 0, comment: 'Va' })
        .expect(200);
      expect(approved.body).toEqual({ id: REQUEST_ID, status: 'approved', version: 1 });

      const decisions = await prisma().approvalDecision.findMany({ where: { requestId: REQUEST_ID } });
      expect(decisions).toHaveLength(1);
      const [outbox] = await prisma().outboxEvent.findMany({ where: { eventType: 'ApprovalDecided' } });
      expect(outbox).toMatchObject({
        aggregateId: REQUEST_ID,
        payload: { requestId: REQUEST_ID, outcome: 'approved', automatic: false, comment: 'Va' },
      });
      const again = await http()
        .post(`/api/v1/approvals/requests/${REQUEST_ID}/approve`)
        .set(auth)
        .send({ version: 1 })
        .expect(409);
      expect(again.body.code).toBe('approvals.not_pending');
    });

    it('un descuento bajo el umbral se aprueba solo; el retiro de algo desconocido se reintenta', async () => {
      const low = '0193a1b2-c3d4-7e5f-8a6b-00000000e002';
      await deliver(requested(low, '0193a1b2-c3d4-7e5f-8a6b-00000000e102', 10), 200);
      expect(await prisma().approvalRequest.findUniqueOrThrow({ where: { id: low } })).toMatchObject({
        status: 'approved',
        policyId: null,
      });
      const withdrawn = createIntegrationEvent(
        approvalWithdrawnV1,
        { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000e103', occurredAt: new Date() },
        {
          requestId: '0193a1b2-c3d4-7e5f-8a6b-00000000e0ff',
          documentType: 'ecommerce_promotion',
          documentId: 'otra',
          withdrawnBy: { userId: requesterId, name: 'Luis Quispe' },
          reason: null,
          withdrawnAt: new Date().toISOString(),
        },
      );
      expect((await deliver(withdrawn, 409)).body.code).toBe('approvals.request_not_received');
    });

    it('rechazar exige comentario; una solicitud del e-commerce no se retira desde el ERP', async () => {
      const id = '0193a1b2-c3d4-7e5f-8a6b-00000000e003';
      await deliver(requested(id, '0193a1b2-c3d4-7e5f-8a6b-00000000e104', 60), 200);
      const auth = { Authorization: `Bearer ${managerToken}` };
      const rejected = await http()
        .post(`/api/v1/approvals/requests/${id}/reject`)
        .set(auth)
        .send({ version: 0, comment: 'Demasiado descuento' })
        .expect(200);
      expect(rejected.body).toEqual({ id, status: 'rejected', version: 1 });
      const all = await http().get('/api/v1/approvals/requests?status=rejected').set(auth).expect(200);
      expect(all.body.items.map((item: { id: string }) => item.id)).toEqual([id]);

      const other = '0193a1b2-c3d4-7e5f-8a6b-00000000e004';
      await deliver(requested(other, '0193a1b2-c3d4-7e5f-8a6b-00000000e105', 70), 200);
      const cancel = await http()
        .post(`/api/v1/approvals/requests/${other}/cancel`)
        .set({ Authorization: `Bearer ${salesToken}` })
        .send({ version: 0, reason: 'Ya no' })
        .expect(409);
      expect(cancel.body.code).toBe('approvals.cancel_from_origin');
      await http()
        .get(`/api/v1/approvals/requests/${other}`)
        .set({ Authorization: `Bearer ${adminToken}` })
        .expect(200);
    });

    it('editar las políticas del e-commerce publica la foto completa (solo admin)', async () => {
      await http()
        .post('/api/v1/approvals/policies')
        .set({ Authorization: `Bearer ${managerToken}` })
        .send({})
        .expect(403);
      const created = await http()
        .post('/api/v1/approvals/policies')
        .set({ Authorization: `Bearer ${adminToken}` })
        .send({
          documentType: 'ecommerce_promotion',
          name: 'Presupuesto alto',
          conditions: { minAmountCents: 1_000_000 },
          levels: [{ level: 1, roles: ['admin'] }],
          requires2fa: true,
          priority: 20,
          isActive: true,
          validFrom: null,
          validTo: null,
        })
        .expect(201);
      expect(created.body).toEqual({ id: expect.stringMatching(UUID_PATTERN), version: 0 });
      const [event] = await prisma().outboxEvent.findMany({
        where: { eventType: 'ApprovalPoliciesChanged' },
      });
      expect(event!.payload).toMatchObject({
        documentType: 'ecommerce_promotion',
        policies: expect.arrayContaining([
          expect.objectContaining({ name: 'Presupuesto alto', priority: 20 }),
          expect.objectContaining({ conditions: { minDiscountPercent: 30 } }),
        ]),
      });
      const list = await http()
        .get('/api/v1/approvals/policies?documentType=ecommerce_promotion')
        .set({ Authorization: `Bearer ${adminToken}` })
        .expect(200);
      expect(list.body).toHaveLength(2);

      const edit = {
        name: 'Presupuesto alto',
        conditions: { minAmountCents: 2_000_000 },
        levels: [{ level: 1, roles: ['admin'] }],
        requires2fa: true,
        priority: 20,
        isActive: false,
        validFrom: '2026-01-01',
        validTo: null,
      };
      const updated = await http()
        .put(`/api/v1/approvals/policies/${created.body.id}`)
        .set({ Authorization: `Bearer ${adminToken}` })
        .send({ ...edit, version: 0 })
        .expect(200);
      expect(updated.body).toEqual({ id: created.body.id, version: 1 });
      const stale = await http()
        .put(`/api/v1/approvals/policies/${created.body.id}`)
        .set({ Authorization: `Bearer ${adminToken}` })
        .send({ ...edit, version: 0 })
        .expect(409);
      expect(stale.body.code).toBe('approvals.version_mismatch');
    });
  });

  describe('inventory (ledger valorizado, ajustes aprobados y reserva síncrona)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    const ORDER_ID = '0193a1b2-c3d4-7e5f-8a6b-0000000f0001';
    const ORDER_LINE = '0193a1b2-c3d4-7e5f-8a6b-0000000f0011';
    let managerToken = '';
    let variantId = '';
    let warehouseId = '';

    /** Lo que envía el e-commerce antes de cobrar: POST firmado con el mismo secreto de los eventos. */
    async function reserve(body: object, status: number, secret = EVENTS_SECRET) {
      const raw = JSON.stringify(body);
      const headers = await integrationWebhookHeaders({
        id: `res_${(body as { orderId?: string }).orderId ?? 'x'}`,
        timestamp: Math.floor(Date.now() / 1000),
        body: raw,
        secret,
      });
      return http()
        .post('/api/v1/stock-reservations')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(status);
    }

    async function deliver(event: { eventId: string }, status = 200) {
      const raw = JSON.stringify(event);
      const headers = await integrationWebhookHeaders({
        id: event.eventId,
        timestamp: Math.floor(Date.now() / 1000),
        body: raw,
        secret: EVENTS_SECRET,
      });
      return http()
        .post('/api/v1/integration/ecommerce-events')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(status);
    }

    async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
      for (let attempt = 0; attempt < 50; attempt++) {
        const value = await read();
        if (done(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return read();
    }

    const stockOf = async () =>
      (await http().get(`/api/v1/inventory/stock/${variantId}`).set(admin()).expect(200)).body;

    it('prepara un SKU, el almacén de la semilla y al gerente que aprueba', async () => {
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Taza cerámica', kind: 'simple', variants: [{ sku: 'TAZA-INV-1' }] })
        .expect(201);
      variantId = product.body.variantIds[0];
      const warehouses = await http().get('/api/v1/inventory/warehouses').set(admin()).expect(200);
      const alm01 = warehouses.body.find((w: { code: string }) => w.code === 'ALM01');
      expect(alm01.locations.map((l: { code: string }) => l.code)).toEqual(['GENERAL', 'CUARENTENA']);
      warehouseId = alm01.id;
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'gerente@empresa.pe', password: 'el condor pasa por el valle' })
        .expect(200);
      managerToken = login.body.accessToken;
    });

    it('el saldo inicial valoriza el stock, escribe el kardex y publica StockUpdated', async () => {
      const res = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'initial_balance',
          warehouseId,
          reference: 'Apertura',
          lines: [{ variantId, quantity: 10, unitCostCents: 1_250 }],
        })
        .expect(201);
      expect(res.body).toMatchObject({ number: expect.stringMatching(/^INV-\d{6}$/), status: 'posted' });
      const repeated = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({ type: 'initial_balance', warehouseId, lines: [{ variantId, quantity: 1, unitCostCents: 1 }] })
        .expect(409);
      expect(repeated.body.code).toBe('inventory.initial_balance_exists');

      const stock = await stockOf();
      expect(stock).toMatchObject({
        valuation: { quantity: 10, valueCents: 12_500, averageUnitCostCents: 1_250 },
        online: { available: 10, networkReserved: 0, sellable: 10, status: 'in_stock' },
        warehouses: [{ code: 'ALM01', onHand: 10, blocked: 0, available: 10 }],
      });
      const kardex = await http()
        .get(`/api/v1/inventory/movements?variantId=${variantId}`)
        .set(admin())
        .expect(200);
      expect(kardex.body.items).toEqual([
        expect.objectContaining({
          direction: 'in',
          quantity: 10,
          unitCostCents: 1_250,
          totalCostCents: 12_500,
          balanceQuantityAfter: 10,
          sunatOperationType: '16',
        }),
      ]);
      const events = await prisma().outboxEvent.findMany({
        where: { eventType: 'StockUpdated', aggregateId: variantId },
      });
      expect(events.at(-1)?.payload).toMatchObject({
        items: [{ variantId, onlineAvailable: 10, status: 'in_stock' }],
      });
    });

    it('imports: el stock inicial por CSV crea un saldo inicial por almacén, valorizado y en el kardex', async () => {
      const STOCK_HEADER = 'almacen;ubicacion;sku;producto;cantidad;costo_unitario;estado';
      const upload = (lines: string[], token = adminToken) =>
        http()
          .post('/api/v1/imports/initial-stock')
          .set('Authorization', `Bearer ${token}`)
          .attach('file', Buffer.from([STOCK_HEADER, ...lines].join('\r\n'), 'latin1'), {
            filename: 'stock.csv',
            contentType: 'application/vnd.ms-excel',
          });
      const template = await http()
        .get('/api/v1/imports/templates/initial-stock')
        .set(admin())
        .buffer(true)
        .expect(200);
      expect(template.headers['content-disposition']).toContain('plantilla-stock-inicial.csv');
      expect(template.text.charCodeAt(0)).toBe(0xfeff);
      expect(template.text).toContain('almacen,ubicacion,sku,producto,cantidad,costo_unitario,estado');
      await upload(['ALM01;;TAZA-INV-1;;1;1;'], salesToken).expect(403);

      const created = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({
          name: 'Plato hondo',
          kind: 'variant',
          variants: [
            { sku: 'PLATO-CSV-1', optionValues: { Color: 'Blanco' } },
            { sku: 'PLATO-CSV-2', optionValues: { Color: 'Negro' } },
          ],
        })
        .expect(201);
      const [plate1, plate2] = created.body.variantIds as string[];

      const withErrors = await upload([
        'alm01;;plato-csv-1;Plato blanco;12;8,40;',
        'ALM01;CUARENTENA;PLATO-CSV-1;Plato blanco;1;8.40;dañado',
        'ALM01;;TAZA-INV-1;Taza;3;12.50;',
        'ALM99;;PLATO-CSV-2;;1;1;',
      ]).expect(201);
      expect(withErrors.body).toMatchObject({ entity: 'initial_stock', okRows: 2, errorRows: 2 });
      const errorRows = await http()
        .get(`/api/v1/imports/${withErrors.body.id}/rows?status=error`)
        .set(admin())
        .expect(200);
      expect(
        errorRows.body.items.map((r: { rowNumber: number; errors: { code: string }[] }) => [
          r.rowNumber,
          r.errors.map((e) => e.code),
        ]),
      ).toEqual([
        [4, ['imports.stock_already_loaded']],
        [5, ['imports.unknown_warehouse']],
      ]);
      const blocked = await http()
        .post(`/api/v1/imports/${withErrors.body.id}/execute`)
        .set(admin())
        .expect(422);
      expect(blocked.body.code).toBe('imports.has_errors');

      const simulated = await upload([
        'alm01;;plato-csv-1;Plato blanco;12;8,40;',
        'ALM01;CUARENTENA;PLATO-CSV-1;Plato blanco;1;8.40;dañado',
        'ALM01;;PLATO-CSV-2;Plato negro;5;9.00;disponible',
      ]).expect(201);
      expect(simulated.body).toMatchObject({ okRows: 3, errorRows: 0 });
      const id = simulated.body.id as string;
      expect(await prisma().stockMovement.count({ where: { variantId: { in: [plate1!, plate2!] } } })).toBe(
        0,
      );

      // Quien puede importar pero no hacer ajustes de inventario no carga stock.
      const billing = await prisma().role.findUniqueOrThrow({ where: { code: 'billing' } });
      await prisma().rolePermission.create({
        data: { roleId: billing.id, permissionCode: 'erp:imports.run' },
      });
      try {
        const login = await http()
          .post('/api/v1/auth/login')
          .send({ email: 'luis@empresa.pe', password: 'la llama sube al nevado' })
          .expect(200);
        const denied = await http()
          .post(`/api/v1/imports/${id}/execute`)
          .set({ Authorization: `Bearer ${login.body.accessToken}` })
          .expect(403);
        expect(denied.body.detail).toContain('erp:inventory.adjust');
      } finally {
        await prisma().rolePermission.delete({
          where: { roleId_permissionCode: { roleId: billing.id, permissionCode: 'erp:imports.run' } },
        });
      }

      const executed = await http().post(`/api/v1/imports/${id}/execute`).set(admin()).expect(200);
      expect(executed.body).toMatchObject({ status: 'completed', okRows: 3, errorRows: 0 });
      const rows = await http().get(`/api/v1/imports/${id}/rows`).set(admin()).expect(200);
      const documentIds = new Set(rows.body.items.map((r: { createdEntityId: string }) => r.createdEntityId));
      expect(
        rows.body.items.every(
          (r: { createdEntityType: string }) => r.createdEntityType === 'inventory_document',
        ),
      ).toBe(true);
      expect(documentIds.size).toBe(1);
      const document = await http()
        .get(`/api/v1/inventory/documents/${[...documentIds][0]}`)
        .set(admin())
        .expect(200);
      expect(document.body).toMatchObject({
        type: 'initial_balance',
        status: 'posted',
        reference: `Importación ${id}`,
      });

      const plate = (await http().get(`/api/v1/inventory/stock/${plate1}`).set(admin()).expect(200)).body;
      expect(plate).toMatchObject({
        valuation: { quantity: 13, valueCents: 10_920, averageUnitCostCents: 840 },
        online: { available: 12 },
        warehouses: [{ code: 'ALM01', onHand: 13, blocked: 1, available: 12 }],
      });
      const kardex = await http()
        .get(`/api/v1/inventory/movements?variantId=${plate2}`)
        .set(admin())
        .expect(200);
      expect(kardex.body.items).toEqual([
        expect.objectContaining({
          direction: 'in',
          quantity: 5,
          totalCostCents: 4_500,
          sunatOperationType: '16',
        }),
      ]);
      const again = await http().post(`/api/v1/imports/${id}/execute`).set(admin()).expect(409);
      expect(again.body.code).toBe('imports.already_executed');
      const reloaded = await upload(['ALM01;;PLATO-CSV-2;;1;1;']).expect(201);
      expect(reloaded.body.errorRows).toBe(1);
      const list = await http().get('/api/v1/imports?entity=initial_stock').set(admin()).expect(200);
      expect(list.body.total).toBe(3);
    });

    it('una merma espera la aprobación del gerente y se contabiliza al aprobarse', async () => {
      const salesUser = await http()
        .post('/api/v1/inventory/documents')
        .set({ Authorization: `Bearer ${salesToken}` })
        .send({ type: 'shrinkage', warehouseId, reason: 'Rotas', lines: [{ variantId, quantity: 1 }] })
        .expect(403);
      expect(salesUser.body.status).toBe(403);
      const created = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'shrinkage',
          warehouseId,
          reason: 'Tazas rotas en almacén',
          lines: [{ variantId, quantity: 2 }],
        })
        .expect(201);
      expect(created.body.status).toBe('pending_approval');
      expect((await stockOf()).valuation.quantity).toBe(10);

      const auth = { Authorization: `Bearer ${managerToken}` };
      const request = await http()
        .get(`/api/v1/approvals/requests/${created.body.approvalRequestId}`)
        .set(auth)
        .expect(200);
      expect(request.body).toMatchObject({
        documentType: 'inventory_adjustment',
        amountCents: 2_500,
        canDecide: true,
      });
      await http()
        .post(`/api/v1/approvals/requests/${created.body.approvalRequestId}/approve`)
        .set(auth)
        .send({ version: 0 })
        .expect(200);

      const doc = await eventually(
        async () =>
          (await http().get(`/api/v1/inventory/documents/${created.body.id}`).set(admin()).expect(200)).body,
        (body) => body.status !== 'pending_approval',
      );
      expect(doc).toMatchObject({
        status: 'posted',
        postedBy: 'Gina Gerente',
        movements: [{ direction: 'out', quantity: 2, totalCostCents: 2_500, sunatOperationType: '13' }],
      });
      expect((await stockOf()).online).toMatchObject({ available: 8, sellable: 8 });
    });

    it('rechazado, el ajuste se anula sin mover stock', async () => {
      const created = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'theft',
          warehouseId,
          reason: 'Faltante en conteo',
          lines: [{ variantId, quantity: 1 }],
        })
        .expect(201);
      await http()
        .post(`/api/v1/approvals/requests/${created.body.approvalRequestId}/reject`)
        .set({ Authorization: `Bearer ${managerToken}` })
        .send({ version: 0, comment: 'Recontar primero' })
        .expect(200);
      const doc = await eventually(
        async () =>
          (await http().get(`/api/v1/inventory/documents/${created.body.id}`).set(admin()).expect(200)).body,
        (body) => body.status !== 'pending_approval',
      );
      expect(doc).toMatchObject({
        status: 'cancelled',
        cancelReason: 'Rechazado: Recontar primero',
        movements: [],
      });
      expect((await stockOf()).valuation.quantity).toBe(8);
    });

    it('la reserva del e-commerce exige firma, es idempotente y no vende de más', async () => {
      const body = {
        orderId: ORDER_ID,
        channel: 'ecommerce',
        lines: [{ orderLineId: ORDER_LINE, variantId, quantity: 3 }],
      };
      await reserve(body, 401, 'otro-secreto-de-al-menos-32-caracteres!!');
      await reserve({ ...body, lines: [] }, 422);
      const first = await reserve(body, 200);
      expect(first.body).toMatchObject({ status: 'reserved', reservations: [{ orderLineId: ORDER_LINE }] });
      const again = await reserve(body, 200);
      expect(again.body.reservations).toEqual(first.body.reservations);
      expect((await stockOf()).online).toMatchObject({ available: 8, networkReserved: 3, sellable: 5 });

      const changed = await reserve(
        { ...body, lines: [{ orderLineId: ORDER_LINE, variantId, quantity: 4 }] },
        409,
      );
      expect(changed.body.code).toBe('inventory.reservation_mismatch');
      const greedy = await reserve(
        {
          orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0002',
          channel: 'ecommerce',
          lines: [{ orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0021', variantId, quantity: 6 }],
        },
        200,
      );
      expect(greedy.body).toEqual({
        status: 'insufficient_stock',
        lines: [{ variantId, requested: 6, available: 5 }],
      });
    });

    it('OrderPaid crea el pedido de venta y asigna almacén; OrderCancelled lo anula y libera', async () => {
      const paid = orderPaid({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0101',
        orderId: ORDER_ID,
        orderNumber: 1001,
        lines: [{ orderLineId: ORDER_LINE, variantId, sku: 'TAZA-INV-1', quantity: 3 }],
      });
      expect((await deliver(paid)).body).toMatchObject({ eventType: 'OrderPaid', outcome: 'applied' });
      expect((await deliver(paid)).body.outcome).toBe('duplicate');
      const reservations = await http()
        .get(`/api/v1/inventory/reservations?orderId=${ORDER_ID}`)
        .set(admin())
        .expect(200);
      expect(reservations.body.items).toEqual([
        expect.objectContaining({ status: 'allocated', quantity: 3, warehouseCode: 'ALM01' }),
      ]);
      const allocatedStock = await stockOf();
      expect(allocatedStock.online).toMatchObject({ networkReserved: 0, sellable: 5 });
      expect(allocatedStock.warehouses).toEqual([expect.objectContaining({ code: 'ALM01', reserved: 3 })]);
      const list = await http().get('/api/v1/sales/orders?q=WEB-1001').set(admin()).expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [
          { number: 'WEB-1001', status: 'in_fulfillment', customerName: 'Ana Torres', pendingAllocation: 0 },
        ],
      });
      const order = await http()
        .get(`/api/v1/sales/orders/${list.body.items[0].id}`)
        .set(admin())
        .expect(200);
      expect(order.body).toMatchObject({
        channel: 'ecommerce',
        externalReference: ORDER_ID,
        customer: { documentType: 'dni', documentNumber: '45678912', email: 'ana@example.com' },
        warehouse: { code: 'ALM01' },
        payment: { provider: 'culqi', chargeId: 'chr_test_1001' },
        shipTo: { ubigeoCode: '150122' },
        lines: [{ sku: 'TAZA-INV-1', quantity: 3, quantityShipped: 0, reservation: { status: 'allocated' } }],
        shipments: [],
      });

      const cancelled = createIntegrationEvent(
        orderCancelledV1,
        { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0102', occurredAt: new Date() },
        {
          orderId: ORDER_ID,
          orderNumber: 1001,
          reason: 'Cancelado por el cliente',
          cancelledBy: 'staff',
          cancelledAt: new Date().toISOString(),
          wasPaid: true,
        },
      );
      expect((await deliver(cancelled)).body.outcome).toBe('applied');
      expect((await deliver(cancelled)).body.outcome).toBe('duplicate');
      expect((await stockOf()).online).toMatchObject({ networkReserved: 0, sellable: 8 });
      const voided = await http()
        .get(`/api/v1/sales/orders/${list.body.items[0].id}`)
        .set(admin())
        .expect(200);
      expect(voided.body).toMatchObject({ status: 'cancelled', cancelReason: 'Cancelado por el cliente' });
      const cancelledList = await http()
        .get('/api/v1/sales/orders?status=cancelled')
        .set(admin())
        .expect(200);
      expect(cancelledList.body.items).toEqual([
        expect.objectContaining({ number: 'WEB-1001', pendingAllocation: 0 }),
      ]);
    });

    it('el Cron vence las reservas sin pago y devuelve el stock a la tienda', async () => {
      const cron = () => http().get('/api/v1/internal/stock-reservations/expire');
      await cron().expect(401);
      const orderId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0003';
      await reserve(
        {
          orderId,
          channel: 'ecommerce',
          lines: [{ orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0031', variantId, quantity: 2 }],
        },
        200,
      );
      expect((await stockOf()).online.sellable).toBe(6);
      await prisma().stockReservation.updateMany({
        where: { externalOrderId: orderId },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      });
      expect((await cron().set('Authorization', `Bearer ${CRON_SECRET}`).expect(200)).body).toEqual({
        expired: 1,
      });
      expect((await stockOf()).online.sellable).toBe(8);
    });

    it('almacenes: crear con ubicaciones base, editar y agregar ubicaciones (solo admin)', async () => {
      const created = await http()
        .post('/api/v1/inventory/warehouses')
        .set(admin())
        .send({
          code: 'tda01',
          name: 'Tienda Miraflores',
          kind: 'store',
          sellsOnline: false,
          onlineBufferUnits: 0,
          priority: 10,
          isActive: true,
        })
        .expect(201);
      await http()
        .post('/api/v1/inventory/warehouses')
        .set(admin())
        .send({
          code: 'TDA01',
          name: 'Otra',
          kind: 'store',
          sellsOnline: false,
          onlineBufferUnits: 0,
          priority: 10,
          isActive: true,
        })
        .expect(409);
      await http()
        .put(`/api/v1/inventory/warehouses/${created.body.id}`)
        .set(admin())
        .send({ name: 'Tienda Larco', sellsOnline: true, onlineBufferUnits: 2, priority: 10, isActive: true })
        .expect(204);
      await http()
        .post(`/api/v1/inventory/warehouses/${created.body.id}/locations`)
        .set(admin())
        .send({ code: 'vitrina-1', kind: 'picking' })
        .expect(201);
      await http()
        .post(`/api/v1/inventory/warehouses/${created.body.id}/locations`)
        .set({ Authorization: `Bearer ${managerToken}` })
        .send({ code: 'otra', kind: 'picking' })
        .expect(403);
      const warehouses = await http().get('/api/v1/inventory/warehouses').set(admin()).expect(200);
      expect(warehouses.body.find((w: { id: string }) => w.id === created.body.id)).toMatchObject({
        code: 'TDA01',
        name: 'Tienda Larco',
        sellsOnline: true,
        locations: [{ code: 'GENERAL', isDefault: true }, { code: 'CUARENTENA' }, { code: 'VITRINA-1' }],
      });
      const list = await http()
        .get('/api/v1/inventory/stock?q=taza-inv&inStock=true')
        .set(admin())
        .expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [{ sku: 'TAZA-INV-1', onHand: 8, sellable: 8, valueCents: 10_000 }],
      });
      const docs = await http().get('/api/v1/inventory/documents?status=posted').set(admin()).expect(200);
      // Saldo inicial manual, el importado por CSV y la merma aprobada.
      expect(docs.body.total).toBe(3);
    });

    it('consultas con filtros, ids desconocidos y errores de almacén o documento', async () => {
      const unknown = '0193a1b2-c3d4-7e5f-8a6b-0000000fffff';
      const plate = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Plato hondo', kind: 'simple', variants: [{ sku: 'PLATO-INV-1' }] })
        .expect(201);
      const plateId: string = plate.body.variantIds[0];

      // Un SKU sin movimientos: sin costo promedio ni almacenes.
      const empty = await http().get('/api/v1/inventory/stock?q=plato-inv').set(admin()).expect(200);
      expect(empty.body.items).toEqual([
        expect.objectContaining({ sku: 'PLATO-INV-1', onHand: 0, sellable: 0, averageUnitCostCents: null }),
      ]);
      expect(
        (await http().get(`/api/v1/inventory/stock/${plateId}`).set(admin()).expect(200)).body,
      ).toMatchObject({
        valuation: { quantity: 0, averageUnitCostCents: null },
        online: { status: 'out_of_stock' },
        warehouses: [],
      });
      await http().get('/api/v1/inventory/stock/no-es-uuid').set(admin()).expect(404);
      await http().get(`/api/v1/inventory/stock/${unknown}`).set(admin()).expect(404);
      await http().get('/api/v1/inventory/stock?warehouseId=no-es-uuid').set(admin()).expect(422);

      const inAlm01 = await http()
        .get(`/api/v1/inventory/stock?q=inv-1&warehouseId=${warehouseId}&inStock=true`)
        .set(admin())
        .expect(200);
      expect(inAlm01.body.items.map((i: { sku: string }) => i.sku)).toEqual(['TAZA-INV-1']);
      const kardex = await http()
        .get(
          `/api/v1/inventory/movements?variantId=${variantId}&warehouseId=${warehouseId}` +
            '&from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z',
        )
        .set(admin())
        .expect(200);
      expect(kardex.body.total).toBe(2);
      const shrinkages = await http()
        .get(`/api/v1/inventory/documents?type=shrinkage&status=posted&warehouseId=${warehouseId}`)
        .set(admin())
        .expect(200);
      expect(shrinkages.body).toMatchObject({
        total: 1,
        items: [{ type: 'shrinkage', warehouseCode: 'ALM01' }],
      });
      await http().get('/api/v1/inventory/documents/no-es-uuid').set(admin()).expect(404);
      await http().get(`/api/v1/inventory/documents/${unknown}`).set(admin()).expect(404);
      const released = await http()
        .get(`/api/v1/inventory/reservations?status=released&variantId=${variantId}`)
        .set(admin())
        .expect(200);
      expect(released.body.items).toEqual([expect.objectContaining({ status: 'released', quantity: 3 })]);

      // Errores al crear documentos.
      const noWarehouse = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'status_change',
          reason: 'Revisión de calidad',
          warehouseId: unknown,
          lines: [{ variantId, quantity: 1, fromStatus: 'available', toStatus: 'quarantine' }],
        })
        .expect(404);
      expect(noWarehouse.body.code).toBe('inventory.warehouse_not_found');
      const noVariant = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'status_change',
          reason: 'Revisión de calidad',
          warehouseId,
          lines: [{ variantId: unknown, quantity: 1, fromStatus: 'available', toStatus: 'quarantine' }],
        })
        .expect(422);
      expect(noVariant.body.code).toBe('inventory.variant_not_found');
      const tooMany = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'status_change',
          reason: 'Revisión de calidad',
          warehouseId,
          lines: [{ variantId, quantity: 500, fromStatus: 'available', toStatus: 'quarantine' }],
        })
        .expect(422);
      expect(tooMany.body.code).toBe('inventory.insufficient_stock');

      // Errores de almacenes y ubicaciones; editar sin tocar lo online no republica stock.
      const settings = { name: 'X', sellsOnline: false, onlineBufferUnits: 0, priority: 1, isActive: true };
      await http().put('/api/v1/inventory/warehouses/no-es-uuid').set(admin()).send(settings).expect(404);
      await http().put(`/api/v1/inventory/warehouses/${unknown}`).set(admin()).send(settings).expect(404);
      const duplicated = await http()
        .post(`/api/v1/inventory/warehouses/${warehouseId}/locations`)
        .set(admin())
        .send({ code: 'general', kind: 'storage' })
        .expect(409);
      expect(duplicated.body.code).toBe('inventory.location_code_taken');
      const alm01 = (await http().get('/api/v1/inventory/warehouses').set(admin()).expect(200)).body.find(
        (w: { id: string }) => w.id === warehouseId,
      );
      const stockEvents = () => prisma().outboxEvent.count({ where: { eventType: 'StockUpdated' } });
      const before = await stockEvents();
      await http()
        .put(`/api/v1/inventory/warehouses/${warehouseId}`)
        .set(admin())
        .send({
          name: 'Almacén central',
          sellsOnline: alm01.sellsOnline,
          onlineBufferUnits: alm01.onlineBufferUnits,
          priority: alm01.priority,
          isActive: alm01.isActive,
        })
        .expect(204);
      expect(await stockEvents()).toBe(before);
    });

    it('el pago con la reserva vencida toma stock del almacén si hay; si no, queda pendiente', async () => {
      const paidFor = (
        eventId: string,
        orderId: string,
        orderNumber: number,
        line: string,
        quantity: number,
      ) =>
        orderPaid({
          eventId,
          orderId,
          orderNumber,
          lines: [{ orderLineId: line, variantId, sku: 'TAZA-INV-1', quantity }],
        });
      // La reserva del pedido 0003 venció en el Cron: con stock, el pago la vuelve a tomar.
      const late = '0193a1b2-c3d4-7e5f-8a6b-0000000f0003';
      expect(
        (
          await deliver(
            paidFor(
              '0193a1b2-c3d4-7e5f-8a6b-0000000f0103',
              late,
              1003,
              '0193a1b2-c3d4-7e5f-8a6b-0000000f0031',
              2,
            ),
          )
        ).body.outcome,
      ).toBe('applied');
      const reheld = await http()
        .get(`/api/v1/inventory/reservations?orderId=${late}`)
        .set(admin())
        .expect(200);
      expect(reheld.body.items).toEqual([expect.objectContaining({ status: 'allocated', quantity: 2 })]);
      expect((await stockOf()).online).toMatchObject({ networkReserved: 0, sellable: 6 });

      // Otro pedido vence; el Cron sin nada pendiente no hace nada.
      const orderId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0004';
      const line = '0193a1b2-c3d4-7e5f-8a6b-0000000f0041';
      await reserve(
        { orderId, channel: 'ecommerce', lines: [{ orderLineId: line, variantId, quantity: 6 }] },
        200,
      );
      await prisma().stockReservation.updateMany({
        where: { externalOrderId: orderId },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      });
      const cron = () =>
        http()
          .get('/api/v1/internal/stock-reservations/expire')
          .set('Authorization', `Bearer ${CRON_SECRET}`);
      expect((await cron().expect(200)).body).toEqual({ expired: 1 });
      expect((await cron().expect(200)).body).toEqual({ expired: 0 });

      // Cuarentena de 4 tazas (sin aprobación): ya no alcanza para las 6 del pedido.
      const quarantine = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'status_change',
          reason: 'Revisión de calidad',
          warehouseId,
          lines: [{ variantId, quantity: 4, fromStatus: 'available', toStatus: 'quarantine' }],
        })
        .expect(201);
      expect(quarantine.body.status).toBe('posted');
      expect((await stockOf()).online).toMatchObject({ sellable: 2 });

      expect(
        (await deliver(paidFor('0193a1b2-c3d4-7e5f-8a6b-0000000f0104', orderId, 1004, line, 6))).body.outcome,
      ).toBe('applied');
      expect((await stockOf()).online).toMatchObject({ networkReserved: 0, sellable: 2 });
      const short = await http()
        .get(`/api/v1/inventory/reservations?orderId=${orderId}`)
        .set(admin())
        .expect(200);
      expect(short.body.items).toEqual([expect.objectContaining({ quantity: 6 })]);
      expect(short.body.items[0].status).not.toBe('confirmed');
      const pending = await http().get('/api/v1/sales/orders?q=WEB-1004').set(admin()).expect(200);
      expect(pending.body.items).toEqual([
        expect.objectContaining({ status: 'approved', pendingAllocation: 1 }),
      ]);
      const detail = await http()
        .get(`/api/v1/sales/orders/${pending.body.items[0].id}`)
        .set(admin())
        .expect(200);
      expect(detail.body).toMatchObject({
        warehouse: null,
        // La reserva liberada por falta de stock aún no está ligada a la línea del pedido.
        lines: [{ quantity: 6, reservation: null }],
      });
    });

    it('ventas: despacha lo asignado con salida por venta y costo; no se anula lo despachado', async () => {
      const find = async (number: string) => {
        const list = await http().get(`/api/v1/sales/orders?q=${number}`).set(admin()).expect(200);
        return (await http().get(`/api/v1/sales/orders/${list.body.items[0].id}`).set(admin()).expect(200))
          .body;
      };
      const order = await find('WEB-1003');
      expect(order).toMatchObject({ status: 'in_fulfillment', version: 1 });
      const ship = (body: object, status: number, auth = admin()) =>
        http().post(`/api/v1/sales/orders/${order.id}/shipments`).set(auth).send(body).expect(status);

      await ship({ version: 1 }, 403, { Authorization: `Bearer ${salesToken}` });
      expect((await ship({ version: 0 }, 409)).body.code).toBe('sales.version_mismatch');
      expect((await ship({ version: 'x' }, 422)).body.status).toBe(422);
      // Couriers: los crea y edita quien gestiona la configuración.
      const carriers = (body: object, status: number, auth = admin()) =>
        http().post('/api/v1/sales/carriers').set(auth).send(body).expect(status);
      await carriers({ code: 'OLVA', name: 'Olva' }, 403, { Authorization: `Bearer ${salesToken}` });
      const badTemplate = await carriers(
        { code: 'OLVA', name: 'Olva', trackingUrlTemplate: 'https://tracking.olva.example/' },
        422,
      );
      expect(badTemplate.body.code).toBe('sales.invalid_tracking_template');
      const olva = await carriers(
        { code: 'olva', name: 'Olva', trackingUrlTemplate: 'https://tracking.olva.example/?guia={tracking}' },
        201,
      );
      expect(olva.body).toMatchObject({ code: 'OLVA', isActive: true });
      expect((await carriers({ code: 'OLVA', name: 'Otro' }, 409)).body.code).toBe(
        'sales.carrier_code_taken',
      );
      const renamed = await http()
        .put(`/api/v1/sales/carriers/${olva.body.id}`)
        .set(admin())
        .send({
          name: 'Olva Courier',
          trackingUrlTemplate: olva.body.trackingUrlTemplate,
          isActive: true,
        })
        .expect(200);
      expect(renamed.body.name).toBe('Olva Courier');
      await http()
        .put('/api/v1/sales/carriers/0193a1b2-c3d4-7e5f-8a6b-0000000fffff')
        .set(admin())
        .send({ name: 'X', isActive: true })
        .expect(404);
      const list = await http().get('/api/v1/sales/carriers').set(admin()).expect(200);
      expect(list.body).toEqual([expect.objectContaining({ code: 'OLVA', name: 'Olva Courier' })]);

      // Un courier inexistente no deja rastro (la transacción se deshace).
      const unknownCarrier = await ship(
        { version: 1, carrierId: '0193a1b2-c3d4-7e5f-8a6b-0000000fffff', trackingNumber: 'X' },
        422,
      );
      expect(unknownCarrier.body.code).toBe('sales.carrier_not_found');
      expect((await ship({ version: 1, trackingUrl: 'http://inseguro.example/1' }, 422)).body.status).toBe(
        422,
      );

      const before = (await stockOf()).valuation.quantity;
      const shipped = await ship({ version: 1, carrierId: olva.body.id, trackingNumber: ' OLV 123 ' }, 201);
      expect(shipped.body).toMatchObject({
        number: 'WEB-1003-1',
        warehouseId,
        inventoryDocumentNumber: expect.stringMatching(/^INV-\d{6}$/),
        carrierCode: 'OLVA',
        trackingNumber: 'OLV 123',
        trackingUrl: 'https://tracking.olva.example/?guia=OLV%20123',
        shipmentVersion: 0,
        orderStatus: 'shipped',
        orderVersion: 2,
        lines: [{ sku: 'TAZA-INV-1', quantity: 2 }],
      });
      const shipmentEvents = (eventType: string) =>
        prisma().outboxEvent.findMany({ where: { eventType, aggregateId: shipped.body.shipmentId } });
      const [dispatchedEvent] = await shipmentEvents('ShipmentDispatched');
      expect(dispatchedEvent?.payload).toMatchObject({
        orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0003',
        shipmentNumber: 'WEB-1003-1',
        status: 'dispatched',
        carrier: { code: 'OLVA', name: 'Olva Courier' },
        trackingUrl: 'https://tracking.olva.example/?guia=OLV%20123',
        deliveredAt: null,
        items: [{ orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0031', sku: 'TAZA-INV-1', quantity: 2 }],
        version: 0,
      });
      const stock = await stockOf();
      expect(stock.valuation.quantity).toBe(before - 2);
      expect(stock.warehouses).toEqual([expect.objectContaining({ code: 'ALM01', reserved: 0 })]);
      const kardex = await http()
        .get(`/api/v1/inventory/movements?variantId=${variantId}`)
        .set(admin())
        .expect(200);
      // El kardex va del más antiguo al más reciente.
      expect(kardex.body.items.at(-1)).toMatchObject({
        direction: 'out',
        quantity: 2,
        unitCostCents: 1_250,
        sunatOperationType: '01',
      });
      const document = await http()
        .get(`/api/v1/inventory/documents/${shipped.body.inventoryDocumentId}`)
        .set(admin())
        .expect(200);
      expect(document.body).toMatchObject({
        type: 'sale_shipment',
        status: 'posted',
        reference: 'WEB-1003-1',
      });

      const detail = await find('WEB-1003');
      expect(detail).toMatchObject({
        status: 'shipped',
        lines: [{ quantityShipped: 2, unitCostAtSaleCents: 1_250, reservation: { status: 'consumed' } }],
        shipments: [
          {
            number: 'WEB-1003-1',
            status: 'dispatched',
            warehouseCode: 'ALM01',
            carrier: { code: 'OLVA', name: 'Olva Courier' },
            trackingNumber: 'OLV 123',
            deliveredAt: null,
            version: 0,
          },
        ],
      });
      expect((await ship({ version: 2 }, 422)).body.code).toBe('sales.nothing_to_dispatch');

      // Bandeja de seguimiento y entrega manual.
      const inTransit = await http()
        .get('/api/v1/sales/shipments?status=dispatched&q=olv 123')
        .set(admin())
        .expect(200);
      expect(inTransit.body).toMatchObject({
        total: 1,
        items: [
          {
            id: shipped.body.shipmentId,
            salesOrderNumber: 'WEB-1003',
            customerName: 'Ana Torres',
            destination: 'MIRAFLORES, LIMA',
            carrier: { code: 'OLVA' },
            version: 0,
          },
        ],
      });
      const deliverShipment = (body: object, status: number, auth = admin(), id = shipped.body.shipmentId) =>
        http().post(`/api/v1/sales/shipments/${id}/delivery`).set(auth).send(body).expect(status);
      await deliverShipment({ version: 0 }, 403, { Authorization: `Bearer ${salesToken}` });
      expect((await deliverShipment({ version: 3 }, 409)).body.code).toBe('sales.version_mismatch');
      const future = new Date(Date.now() + 3_600_000).toISOString();
      expect((await deliverShipment({ version: 0, deliveredAt: future }, 422)).body.code).toBe(
        'sales.invalid_delivery_date',
      );
      expect((await deliverShipment({ version: 0, deliveredAt: 'ayer' }, 422)).body.status).toBe(422);
      await deliverShipment({ version: 0 }, 404, admin(), '0193a1b2-c3d4-7e5f-8a6b-0000000fffff');
      await deliverShipment({ version: 0 }, 404, admin(), 'no-es-uuid');
      const delivered = await deliverShipment({ version: 0, receivedBy: ' Ana Torres ' }, 200);
      expect(delivered.body).toMatchObject({ status: 'delivered', receivedBy: 'Ana Torres', version: 1 });
      expect((await deliverShipment({ version: 1 }, 409)).body.code).toBe('sales.shipment_already_delivered');
      const [deliveredEvent] = await shipmentEvents('ShipmentDelivered');
      expect(deliveredEvent?.payload).toMatchObject({
        status: 'delivered',
        deliveredAt: delivered.body.deliveredAt,
        receivedBy: 'Ana Torres',
        version: 1,
      });
      expect((await find('WEB-1003')).shipments).toEqual([
        expect.objectContaining({ status: 'delivered', receivedBy: 'Ana Torres', version: 1 }),
      ]);
      const deliveredList = await http()
        .get('/api/v1/sales/shipments?status=delivered')
        .set(admin())
        .expect(200);
      expect(deliveredList.body.items.map((item: { number: string }) => item.number)).toContain('WEB-1003-1');

      // El e-commerce no puede anular lo que ya salió: queda en su outbox (409) sin liberar nada.
      const lateCancel = orderCancelled({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0105',
        orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0003',
        orderNumber: 1003,
      });
      expect((await deliver(lateCancel, 409)).body.code).toBe('sales.order_already_shipped');
      expect((await find('WEB-1003')).status).toBe('shipped');

      // Un manual de inventario no puede crear salidas por venta.
      await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({ type: 'sale_shipment', warehouseId, lines: [{ variantId, quantity: 1 }] })
        .expect(422);
    });

    it('ventas: reintenta abastecer lo pendiente cuando vuelve el stock', async () => {
      const list = await http().get('/api/v1/sales/orders?status=approved').set(admin()).expect(200);
      const pending = list.body.items.find((item: { number: string }) => item.number === 'WEB-1004');
      const allocate = () => http().post(`/api/v1/sales/orders/${pending.id}/allocate`).set(admin());
      expect((await allocate().expect(200)).body).toMatchObject({ pendingLines: 1, status: 'approved' });

      // Vuelven a disponible las 4 tazas en cuarentena: ahora alcanza para las 6.
      await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'status_change',
          reason: 'Revisión aprobada',
          warehouseId,
          lines: [{ variantId, quantity: 4, fromStatus: 'quarantine', toStatus: 'available' }],
        })
        .expect(201);
      const allocated = await allocate().expect(200);
      expect(allocated.body).toMatchObject({ pendingLines: 0, status: 'in_fulfillment' });
      const reservations = await http()
        .get('/api/v1/inventory/reservations?orderId=0193a1b2-c3d4-7e5f-8a6b-0000000f0004')
        .set(admin())
        .expect(200);
      expect(reservations.body.items).toEqual([
        expect.objectContaining({ status: 'allocated', quantity: 6, warehouseCode: 'ALM01' }),
      ]);
      expect((await stockOf()).online).toMatchObject({ networkReserved: 0, sellable: 0 });
      // Lo reservado para pedidos pagados no se puede mandar a cuarentena ni ajustar.
      const blocked = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'status_change',
          reason: 'Revisión de calidad',
          warehouseId,
          lines: [{ variantId, quantity: 1, fromStatus: 'available', toStatus: 'quarantine' }],
        })
        .expect(422);
      expect(blocked.body.code).toBe('inventory.stock_reserved');

      await http().get('/api/v1/sales/orders/no-es-uuid').set(admin()).expect(404);
      await http()
        .post('/api/v1/sales/orders/0193a1b2-c3d4-7e5f-8a6b-0000000fffff/allocate')
        .set(admin())
        .expect(404);
      await http()
        .post('/api/v1/sales/orders/0193a1b2-c3d4-7e5f-8a6b-0000000fffff/shipments')
        .set(admin())
        .send({ version: 0 })
        .expect(404);
      await http()
        .post('/api/v1/sales/orders/no-es-uuid/shipments')
        .set(admin())
        .send({ version: 0 })
        .expect(404);
      await http().get('/api/v1/sales/orders?status=raro').set(admin()).expect(422);
      // El rol de ventas lee pedidos (y reintenta abastecer), pero no despacha.
      await http()
        .get('/api/v1/sales/orders')
        .set({ Authorization: `Bearer ${salesToken}` })
        .expect(200);

      // Despacho indicando el almacén: sale todo el stock de la taza.
      const shipped = await http()
        .post(`/api/v1/sales/orders/${pending.id}/shipments`)
        .set(admin())
        .send({ version: allocated.body.version, warehouseId })
        .expect(201);
      expect(shipped.body).toMatchObject({ number: 'WEB-1004-1', orderStatus: 'shipped' });
      expect((await stockOf()).warehouses).toEqual([
        expect.objectContaining({ code: 'ALM01', onHand: 0, reserved: 0 }),
      ]);
    });

    it('ventas: una factura a empresa crea el cliente con RUC; sin stock queda pendiente y se anula', async () => {
      const orderId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0006';
      const ecommerceCustomerId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0600';
      const paid = orderPaid({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0106',
        orderId,
        orderNumber: 1006,
        ecommerceCustomerId,
        invoice: {
          kind: 'factura',
          documentType: 'ruc',
          documentNumber: '20100070970',
          name: 'Comercial Andina S.A.C.',
          fiscalAddress: 'Av. Arequipa 1234, Lima',
        },
        lines: [
          { orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0061', variantId, sku: 'TAZA-INV-1', quantity: 1 },
          {
            orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0062',
            variantId,
            sku: 'TAZA-INV-1',
            quantity: 1,
            discountCents: 2_490,
          },
        ],
      });
      expect((await deliver(paid)).body.outcome).toBe('applied');
      const customer = await prisma().customer.findUniqueOrThrow({
        where: { documentType_documentNumber: { documentType: 'ruc', documentNumber: '20100070970' } },
      });
      expect(customer).toMatchObject({
        kind: 'b2c',
        name: 'Comercial Andina S.A.C.',
        fiscalAddress: 'Av. Arequipa 1234, Lima',
        ecommerceCustomerId,
      });
      const list = await http().get('/api/v1/sales/orders?q=20100070970').set(admin()).expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          number: 'WEB-1006',
          invoiceKind: 'factura',
          status: 'approved',
          pendingAllocation: 2,
        }),
      ]);
      const cancelled = orderCancelled({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0107',
        orderId,
        orderNumber: 1006,
        reason: 'Sin stock',
      });
      expect((await deliver(cancelled)).body.outcome).toBe('applied');
      const unpaid = orderCancelled({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0108',
        orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0007',
        orderNumber: 1007,
        wasPaid: false,
      });
      expect((await deliver(unpaid)).body.outcome).not.toBe('applied');
      const early = orderCancelled({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0109',
        orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0008',
        orderNumber: 1008,
      });
      expect((await deliver(early, 409)).body.code).toBe('sales.order_not_received');
    });

    it('facturación: boleta/factura al pagar, nota al cancelar y envío al PSE por el Cron', async () => {
      const sales = () => ({ Authorization: `Bearer ${salesToken}` });
      const cron = (secret?: string) => {
        const req = http().get('/api/v1/internal/billing/submit');
        return secret === undefined ? req : req.set('Authorization', `Bearer ${secret}`);
      };
      const order = await prisma().salesOrder.findFirstOrThrow({ where: { number: 'WEB-1006' } });
      const ofOrder = await http()
        .get(`/api/v1/billing/invoices?salesOrderId=${order.id}`)
        .set(sales())
        .expect(200);
      // La factura de OrderPaid y la nota de crédito de OrderCancelled, en cola.
      expect(ofOrder.body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ docType: 'factura', fullNumber: 'F001-00000001', status: 'queued' }),
          expect.objectContaining({
            docType: 'nota_credito',
            fullNumber: 'FC01-00000001',
            status: 'queued',
            reference: 'F001-00000001',
          }),
        ]),
      );
      const factura = ofOrder.body.items.find((i: { docType: string }) => i.docType === 'factura');
      const note = ofOrder.body.items.find((i: { docType: string }) => i.docType === 'nota_credito');
      const detail = await http().get(`/api/v1/billing/invoices/${factura.id}`).set(sales()).expect(200);
      expect(detail.body).toMatchObject({
        sunatDocCode: '01',
        customer: { documentType: 'ruc', documentNumber: '20100070970', address: 'Av. Arequipa 1234, Lima' },
        totals: {
          totalCents: 2_490 + 1_000,
          igvCents: 380 + 153,
          taxableBaseCents: 2_110 + 847,
          freeCents: 0,
        },
        lines: [
          expect.objectContaining({
            sku: 'TAZA-INV-1',
            unitPrice: '24.900000',
            unitValue: '21.101695',
            totalCents: 2_490,
          }),
          expect.objectContaining({ totalCents: 0, discountCents: 2_110, igvAffectationCode: '10' }),
          expect.objectContaining({ sku: null, uomCode: 'ZZ', totalCents: 1_000, igvCents: 153 }),
        ],
        history: [expect.objectContaining({ status: 'queued' })],
      });
      const lines = await prisma().salesOrderLine.findMany({ where: { salesOrderId: order.id } });
      expect(lines.every((line) => Number(line.quantityInvoiced) === Number(line.quantity))).toBe(true);

      // Sin los datos de la empresa no se envía nada: queda para reintentar.
      await cron().expect(401);
      const first = await cron(CRON_SECRET).expect(200);
      expect(first.body).toMatchObject({ accepted: 0 });
      expect(first.body.failed).toBeGreaterThan(0);
      expect(first.body.waiting).toBeGreaterThan(0);
      const failed = await http().get(`/api/v1/billing/invoices/${factura.id}`).set(sales()).expect(200);
      expect(failed.body).toMatchObject({
        status: 'queued',
        retryCount: 1,
        lastError: expect.stringContaining('empresa'),
      });

      const company = {
        ruc: '20100070970',
        legalName: 'Comercio Perú S.A.C.',
        tradeName: 'Comercio',
        fiscalAddress: 'Av. Larco 123, Miraflores, Lima',
        email: 'ventas@comercio.pe',
        phone: '01 444 5555',
        website: 'https://comercio.pe',
      };
      await http().get('/api/v1/settings/company').set(sales()).expect(404);
      await http().put('/api/v1/settings/company').set(sales()).send(company).expect(403);
      const badRuc = await http()
        .put('/api/v1/settings/company')
        .set(admin())
        .send({ ...company, ruc: '20100070971' })
        .expect(422);
      expect(badRuc.body.code).toBe('ruc.invalid_check_digit');
      await http().put('/api/v1/settings/company').set(admin()).send(company).expect(200);
      expect((await http().get('/api/v1/settings/company').set(sales()).expect(200)).body).toMatchObject({
        ruc: '20100070970',
        phone: '01 444 5555',
        website: 'https://comercio.pe',
      });
      // La tienda recibe la empresa (identidad legal) y el cambio queda auditado.
      const profileEvent = await prisma().outboxEvent.findFirstOrThrow({
        where: { eventType: 'CompanyProfileChanged' },
      });
      expect(profileEvent.payload).toMatchObject({ ruc: '20100070970', legalName: 'Comercio Perú S.A.C.' });
      expect(await prisma().auditLog.count({ where: { action: 'settings.company_updated' } })).toBe(1);

      // Reintento manual: la factura sale ya; luego su nota (que esperaba a la factura).
      await http().post(`/api/v1/billing/invoices/${factura.id}/retry`).set(sales()).expect(200);
      await prisma().invoice.updateMany({
        where: { status: 'queued', id: { not: note.id } },
        data: { nextAttemptAt: new Date(0) },
      });
      const second = await cron(CRON_SECRET).expect(200);
      expect(second.body.accepted).toBeGreaterThan(0);
      expect(second.body.failed).toBe(0);
      await http().post(`/api/v1/billing/invoices/${note.id}/retry`).set(sales()).expect(200);
      await prisma().invoice.updateMany({
        where: { status: 'queued' },
        data: { nextAttemptAt: new Date(0) },
      });
      const third = await cron(CRON_SECRET).expect(200);
      expect(third.body).toMatchObject({ failed: 0, waiting: 0 });
      expect(third.body.accepted).toBeGreaterThan(0);

      const voided = await http().get(`/api/v1/billing/invoices/${factura.id}`).set(sales()).expect(200);
      expect(voided.body).toMatchObject({
        status: 'voided',
        retryCount: 0,
        lastError: null,
        pse: { provider: 'fake', responseCode: '0', hashCode: expect.any(String) },
        notes: [{ id: note.id, fullNumber: 'FC01-00000001', status: 'accepted', totalCents: 3_490 }],
        history: [
          expect.objectContaining({ status: 'queued' }),
          expect.objectContaining({ status: 'accepted' }),
          expect.objectContaining({
            status: 'voided',
            message: 'Anulado con la nota de crédito FC01-00000001',
          }),
        ],
      });
      expect(voided.body.pse.qrText).toMatch(
        /^20100070970\|01\|F001\|1\|5\.33\|34\.90\|\d{4}-\d{2}-\d{2}\|6\|20100070970\|/,
      );
      const noteDetail = await http().get(`/api/v1/billing/invoices/${note.id}`).set(sales()).expect(200);
      expect(noteDetail.body).toMatchObject({
        sunatDocCode: '07',
        noteReasonCode: '01',
        noteReason: 'Sin stock',
        referenceInvoice: { id: factura.id, fullNumber: 'F001-00000001', status: 'voided' },
      });
      const issued = await prisma().outboxEvent.findMany({
        where: { eventType: 'InvoiceIssued', aggregateId: { in: [factura.id, note.id] } },
        orderBy: { occurredAt: 'asc' },
      });
      expect(issued.map((event) => event.payload)).toEqual([
        expect.objectContaining({
          invoiceId: factura.id,
          orderId: order.externalReference,
          docType: 'factura',
          sunatStatus: 'accepted',
        }),
        expect.objectContaining({
          invoiceId: note.id,
          docType: 'nota_credito',
          totalCents: 3_490,
          reference: { invoiceId: factura.id, docType: 'factura', series: 'F001', number: 1 },
          reason: 'Sin stock',
        }),
      ]);
      const salesDetail = await http().get(`/api/v1/sales/orders/${order.id}`).set(admin()).expect(200);
      expect(salesDetail.body.invoices).toEqual([
        expect.objectContaining({ docType: 'factura', number: 'F001-00000001', status: 'voided' }),
        expect.objectContaining({ docType: 'nota_credito', number: 'FC01-00000001', status: 'accepted' }),
      ]);

      // Consultas: por número, tipo, estado y fechas; ids desconocidos.
      const byNumber = await http().get('/api/v1/billing/invoices?q=F001-1').set(sales()).expect(200);
      expect(byNumber.body.items.map((i: { id: string }) => i.id)).toEqual([factura.id]);
      const byCustomer = await http()
        .get('/api/v1/billing/invoices?q=andina&docType=nota_credito')
        .set(sales())
        .expect(200);
      expect(byCustomer.body.items.map((i: { id: string }) => i.id)).toEqual([note.id]);
      const today = new Date().toISOString().slice(0, 10);
      const byStatus = await http()
        .get(`/api/v1/billing/invoices?status=voided&from=2026-01-01&to=2099-12-31&q=20100070970`)
        .set(sales())
        .expect(200);
      expect(byStatus.body).toMatchObject({ total: 1, items: [{ id: factura.id }] });
      await http().get(`/api/v1/billing/invoices?from=${today}x`).set(sales()).expect(422);
      await http().get('/api/v1/billing/invoices/no-es-un-id').set(sales()).expect(404);
      await http().get(`/api/v1/billing/invoices/${ORDER_ID}`).set(sales()).expect(404);
      await http().post(`/api/v1/billing/invoices/${ORDER_ID}/retry`).set(sales()).expect(404);
      const notPending = await http()
        .post(`/api/v1/billing/invoices/${factura.id}/retry`)
        .set(sales())
        .expect(422);
      expect(notPending.body.code).toBe('billing.not_pending');
      const all = await http().get('/api/v1/billing/invoices').set(admin()).expect(200);
      expect(all.body.total).toBeGreaterThan(0);
    });

    it('facturación: un rechazo de SUNAT permite volver a emitir; el PSE caído se reintenta', async () => {
      const sales = () => ({ Authorization: `Bearer ${salesToken}` });
      const pse = app.get<FakeElectronicInvoicing>(ELECTRONIC_INVOICING);
      const orderId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0009';
      const paid = orderPaid({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0110',
        orderId,
        orderNumber: 1009,
        shippingCents: 0,
        lines: [
          { orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0091', variantId, sku: 'TAZA-INV-1', quantity: 1 },
        ],
      });
      expect((await deliver(paid)).body.outcome).toBe('applied');
      const order = await prisma().salesOrder.findFirstOrThrow({ where: { externalReference: orderId } });
      const list = async () =>
        (await http().get(`/api/v1/billing/invoices?salesOrderId=${order.id}`).set(sales()).expect(200)).body
          .items;
      const [boleta] = await list();
      expect(boleta).toMatchObject({ docType: 'boleta', status: 'queued', totalCents: 2_490 });
      const due = () =>
        prisma().invoice.updateMany({ where: { id: boleta.id }, data: { nextAttemptAt: new Date(0) } });
      const cron = () =>
        http().get('/api/v1/internal/billing/submit').set('Authorization', `Bearer ${CRON_SECRET}`);

      pse.simulate('failed');
      await due();
      expect((await cron().expect(200)).body).toMatchObject({ failed: 1 });
      pse.simulate('pending');
      await http().post(`/api/v1/billing/invoices/${boleta.id}/retry`).set(sales()).expect(200);
      expect((await cron().expect(200)).body).toMatchObject({ pending: 1 });
      expect((await list())[0]).toMatchObject({ status: 'sent', retryCount: 0, lastError: null });
      pse.simulate('rejected');
      await due();
      expect((await cron().expect(200)).body).toMatchObject({ rejected: 1 });
      expect((await list())[0]).toMatchObject({ status: 'rejected', lastError: 'Rechazo simulado' });

      // El rechazado no existe para SUNAT: el mismo OrderPaid (reintento) emite otra boleta.
      const again = { ...paid, eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0111' };
      expect((await deliver(again)).body.outcome).toBe('applied');
      const reissued = await list();
      expect(reissued).toHaveLength(2);
      expect(reissued.map((i: { status: string }) => i.status).sort()).toEqual(['queued', 'rejected']);
      expect((await deliver(again)).body.outcome).toBe('duplicate');
    });

    it('devoluciones: la recepción llega aprobada, la inspección devuelve al stock y el reembolso emite la nota parcial', async () => {
      const sales = () => ({ Authorization: `Bearer ${salesToken}` });
      const orderId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0003';
      const orderLineId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0031';
      const returnId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0d01';
      const requested = (eventId: string, overrides: { orderId?: string } = {}) =>
        createIntegrationEvent(
          returnRequestedV1,
          { eventId, occurredAt: new Date() },
          {
            returnId,
            returnNumber: 1,
            orderId: overrides.orderId ?? orderId,
            orderNumber: 1003,
            reason: {
              code: 'size_fit',
              name: 'Talla',
              storePaysShipping: false,
              restockable: true,
              isDefect: false,
            },
            comment: 'Me queda chico',
            customer: { name: 'Ana Torres', email: 'ana@example.com' },
            items: [{ orderLineId, sku: 'TAZA-INV-1', quantity: 1, refundCents: 2_490 }],
            shippingRefundCents: 0,
            approvedAt: new Date(Date.now() - 60_000).toISOString(),
          },
        );
      // Sin pedido de venta todavía: el e-commerce reintenta.
      const early = requested('0193a1b2-c3d4-7e5f-8a6b-0000000f0120', {
        orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000fffff',
      });
      expect((await deliver(early, 409)).body.code).toBe('returns.order_not_received');
      expect((await deliver(requested('0193a1b2-c3d4-7e5f-8a6b-0000000f0121'))).body.outcome).toBe('applied');
      expect((await deliver(requested('0193a1b2-c3d4-7e5f-8a6b-0000000f0122'))).body.outcome).toBe(
        'duplicate',
      );

      const inbox = await http().get('/api/v1/returns?status=awaiting&q=DEV-1').set(sales()).expect(200);
      expect(inbox.body).toMatchObject({
        total: 1,
        page: 1,
        items: [
          { number: 'DEV-1', salesOrderNumber: 'WEB-1003', customerName: 'Ana Torres', status: 'awaiting' },
        ],
      });
      const receiptId = inbox.body.items[0].id;
      const detail = await http().get(`/api/v1/returns/${receiptId}`).set(sales()).expect(200);
      expect(detail.body).toMatchObject({
        number: 'DEV-1',
        status: 'awaiting',
        warehouseId,
        customerComment: 'Me queda chico',
        items: [{ sku: 'TAZA-INV-1', quantity: 1, unitCostCents: 1_250, accepted: null }],
        version: 0,
      });
      await http().get('/api/v1/returns/0193a1b2-c3d4-7e5f-8a6b-0000000fffff').set(sales()).expect(404);

      const itemId = detail.body.items[0].id;
      const inspect = (body: object, status: number, auth = admin()) =>
        http().post(`/api/v1/returns/${receiptId}/inspection`).set(auth).send(body).expect(status);
      const resellable = { itemId, condition: 'resellable', accepted: true, destination: 'stock' };
      await inspect({ version: 0, items: [resellable] }, 403, sales());
      expect((await inspect({ version: 3, items: [resellable] }, 409)).body.code).toBe(
        'returns.version_mismatch',
      );
      expect(
        (await inspect({ version: 0, items: [{ ...resellable, condition: 'damaged' }] }, 422)).body.code,
      ).toBe('returns.not_resellable');
      expect(
        (await inspect({ version: 0, items: [{ ...resellable, condition: 'roto' }] }, 422)).body.status,
      ).toBe(422);

      const before = (await stockOf()).valuation.quantity;
      const inspected = await inspect({ version: 0, items: [{ ...resellable, notes: 'Sin uso' }] }, 200);
      expect(inspected.body).toMatchObject({
        status: 'inspected',
        inventoryDocumentId: expect.any(String),
        items: [{ accepted: true, condition: 'resellable', destination: 'stock', notes: 'Sin uso' }],
        version: 1,
      });
      expect((await inspect({ version: 1, items: [resellable] }, 409)).body.code).toBe(
        'returns.already_inspected',
      );
      expect((await stockOf()).valuation.quantity).toBe(before + 1);
      const kardex = await http()
        .get(`/api/v1/inventory/movements?variantId=${variantId}`)
        .set(admin())
        .expect(200);
      expect(kardex.body.items.at(-1)).toMatchObject({
        direction: 'in',
        quantity: 1,
        unitCostCents: 1_250,
        sunatOperationType: '05',
      });
      const document = await http()
        .get(`/api/v1/inventory/documents/${inspected.body.inventoryDocumentId}`)
        .set(admin())
        .expect(200);
      expect(document.body).toMatchObject({ type: 'customer_return', status: 'posted', reference: 'DEV-1' });
      const line = await prisma().salesOrderLine.findFirstOrThrow({ where: { externalLineId: orderLineId } });
      expect(Number(line.quantityReturned)).toBe(1);
      const [inspectedEvent] = await prisma().outboxEvent.findMany({
        where: { eventType: 'ReturnInspected', aggregateId: receiptId },
      });
      expect(inspectedEvent?.payload).toMatchObject({
        returnId,
        orderId,
        receiptNumber: 'DEV-1',
        items: [{ orderLineId, quantity: 1, condition: 'resellable', accepted: true, notes: 'Sin uso' }],
      });

      // El reembolso de la tienda emite la nota de crédito parcial (motivo 07) sobre la boleta.
      const refund = (eventId: string) =>
        createIntegrationEvent(
          refundCompletedV1,
          { eventId, occurredAt: new Date() },
          {
            refundId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0d02',
            returnId,
            orderId,
            orderNumber: 1003,
            amountCents: 2_490,
            refundedAt: new Date().toISOString(),
            items: [{ orderLineId, quantity: 1, totalCents: 2_490, taxCents: 380 }],
            shipping: null,
            cancelsOrder: false,
          },
        );
      expect((await deliver(refund('0193a1b2-c3d4-7e5f-8a6b-0000000f0123'))).body.outcome).toBe('applied');
      expect((await deliver(refund('0193a1b2-c3d4-7e5f-8a6b-0000000f0124'))).body.outcome).toBe('duplicate');
      const order = await prisma().salesOrder.findFirstOrThrow({ where: { externalReference: orderId } });
      const invoices = await http()
        .get(`/api/v1/billing/invoices?salesOrderId=${order.id}&docType=nota_credito`)
        .set(sales())
        .expect(200);
      expect(invoices.body.items).toEqual([
        expect.objectContaining({
          docType: 'nota_credito',
          totalCents: 2_490,
          reference: expect.stringMatching(/^B001-/),
        }),
      ]);
      const note = await http()
        .get(`/api/v1/billing/invoices/${invoices.body.items[0].id}`)
        .set(sales())
        .expect(200);
      expect(note.body).toMatchObject({
        noteReasonCode: '07',
        lines: [{ sku: 'TAZA-INV-1', quantity: 1, totalCents: 2_490, igvCents: 380 }],
      });

      // Otra devolución de la unidad que queda: llega dañada y no se acepta (sin movimiento de stock).
      const second = createIntegrationEvent(
        returnRequestedV1,
        { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0125', occurredAt: new Date() },
        {
          returnId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0d03',
          returnNumber: 2,
          orderId,
          orderNumber: 1003,
          reason: {
            code: 'changed_mind',
            name: 'Cambié de opinión',
            storePaysShipping: false,
            restockable: true,
            isDefect: false,
          },
          comment: null,
          customer: { name: 'Ana Torres', email: 'ana@example.com' },
          items: [{ orderLineId, sku: 'TAZA-INV-1', quantity: 1, refundCents: 2_490 }],
          shippingRefundCents: 0,
          approvedAt: new Date(Date.now() - 60_000).toISOString(),
        },
      );
      expect((await deliver(second)).body.outcome).toBe('applied');
      const all = await http().get('/api/v1/returns').set(sales()).expect(200);
      expect(all.body.items.map((r: { number: string; status: string }) => [r.number, r.status])).toEqual([
        ['DEV-2', 'awaiting'],
        ['DEV-1', 'inspected'],
      ]);
      const secondId = all.body.items[0].id;
      const secondDetail = await http().get(`/api/v1/returns/${secondId}`).set(sales()).expect(200);
      const stockBefore = (await stockOf()).valuation.quantity;
      const receivedAt = new Date(Date.now() - 30_000).toISOString();
      const rejected = await http()
        .post(`/api/v1/returns/${secondId}/inspection`)
        .set(admin())
        .send({
          version: 0,
          receivedAt,
          items: [
            {
              itemId: secondDetail.body.items[0].id,
              condition: 'damaged',
              accepted: false,
              destination: null,
              notes: 'Llegó rota y usada',
            },
          ],
        })
        .expect(200);
      expect(rejected.body).toMatchObject({
        status: 'inspected',
        receivedAt,
        inventoryDocumentId: null,
        items: [{ accepted: false, destination: null, notes: 'Llegó rota y usada' }],
      });
      expect((await stockOf()).valuation.quantity).toBe(stockBefore);
      expect(
        Number(
          (await prisma().salesOrderLine.findFirstOrThrow({ where: { externalLineId: orderLineId } }))
            .quantityReturned,
        ),
      ).toBe(1);
      const inspectedList = await http()
        .get('/api/v1/returns?status=inspected&q=ana@example')
        .set(sales())
        .expect(200);
      expect(inspectedList.body.total).toBe(2);
    });

    it('cobros de Culqi: cuenta por cobrar por cargo, reembolso, liquidación cruzada, depósito y cierre diario', async () => {
      const sales = () => ({ Authorization: `Bearer ${salesToken}` });
      const limaDay = (daysAgo: number) =>
        new Date(Date.now() - 5 * 3_600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10);
      const twoDaysAgo = limaDay(2);
      const yesterday = limaDay(1);
      const paidOn = new Date(`${twoDaysAgo}T17:00:00.000Z`);
      const pay = (orderNumber: number, suffix: string, feeCents: number | null) =>
        orderPaid({
          eventId: `0193a1b2-c3d4-7e5f-8a6b-0000000f0e${suffix}`,
          orderId: `0193a1b2-c3d4-7e5f-8a6b-0000000f0f${suffix}`,
          orderNumber,
          paidAt: paidOn,
          shippingCents: 0,
          feeCents,
          lines: [
            {
              orderLineId: `0193a1b2-c3d4-7e5f-8a6b-0000000f0c${suffix}`,
              variantId,
              sku: 'TAZA-INV-1',
              quantity: 1,
            },
          ],
        });

      // La devolución del pedido 1003 ya bajó su cuenta por cobrar.
      const web1003 = await http().get('/api/v1/receivables?q=WEB-1003').set(sales()).expect(200);
      expect(web1003.body.items).toEqual([
        expect.objectContaining({ chargeId: 'chr_test_1003', creditedCents: 2_490, status: 'open' }),
      ]);

      // OrderPaid crea la cuenta por cobrar a Culqi con la comisión informada.
      expect((await deliver(pay(1010, '10', 380))).body.outcome).toBe('applied');
      const listed = await http().get('/api/v1/receivables?q=chr_test_1010').set(sales()).expect(200);
      expect(listed.body.items).toEqual([
        expect.objectContaining({
          salesOrderNumber: 'WEB-1010',
          customerName: 'Ana Torres',
          totalCents: 2_490,
          estimatedFeeCents: 380,
          balanceCents: 2_490,
          status: 'open',
        }),
      ]);
      const receivableId = listed.body.items[0].id;

      // Un reembolso manual (sin devolución) baja lo que Culqi debe y billing emite la nota por el monto.
      const manualRefund = (eventId: string) =>
        createIntegrationEvent(
          refundCompletedV1,
          { eventId, occurredAt: paidOn },
          {
            refundId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0d10',
            returnId: null,
            orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0f10',
            orderNumber: 1010,
            amountCents: 500,
            refundedAt: new Date(paidOn.getTime() + 3_600_000).toISOString(),
            items: [],
            shipping: null,
            cancelsOrder: false,
          },
        );
      expect((await deliver(manualRefund('0193a1b2-c3d4-7e5f-8a6b-0000000f0e30'))).body.outcome).toBe(
        'applied',
      );
      expect((await deliver(manualRefund('0193a1b2-c3d4-7e5f-8a6b-0000000f0e31'))).body.outcome).toBe(
        'duplicate',
      );
      const web1010 = await prisma().salesOrder.findFirstOrThrow({ where: { number: 'WEB-1010' } });
      const manualNotes = await http()
        .get(`/api/v1/billing/invoices?salesOrderId=${web1010.id}&docType=nota_credito`)
        .set(admin())
        .expect(200);
      expect(manualNotes.body.items).toEqual([
        expect.objectContaining({ docType: 'nota_credito', totalCents: 500 }),
      ]);
      const manualNote = await http()
        .get(`/api/v1/billing/invoices/${manualNotes.body.items[0].id}`)
        .set(admin())
        .expect(200);
      expect(manualNote.body).toMatchObject({
        noteReasonCode: '04',
        noteReason: 'Reembolso del pedido WEB-1010',
        totals: expect.objectContaining({ totalCents: 500, igvCents: 76 }),
      });

      // Contracargo informado por la tienda: se acredita y, ganado, se revierte (el saldo vuelve a 1 990).
      const disputeId = '0193a1b2-c3d4-7e5f-8a6b-0000000f0d11';
      const resolved = (eventId: string, outcome: 'won' | 'lost', id = disputeId) =>
        createIntegrationEvent(
          disputeResolvedV1,
          { eventId, occurredAt: paidOn },
          {
            disputeId: id,
            orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0f10',
            orderNumber: 1010,
            provider: 'culqi',
            chargeId: 'chr_test_1010',
            amountCents: 300,
            outcome,
            resolvedAt: new Date(paidOn.getTime() + 7_200_000).toISOString(),
          },
        );
      expect((await deliver(resolved('0193a1b2-c3d4-7e5f-8a6b-0000000f0e32', 'won'), 409)).body.code).toBe(
        'receivables.chargeback_not_found',
      );
      const chargeDisputed = (eventId: string) =>
        createIntegrationEvent(
          chargeDisputedV1,
          { eventId, occurredAt: paidOn },
          {
            disputeId,
            orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0f10',
            orderNumber: 1010,
            paymentId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0d12',
            provider: 'culqi',
            chargeId: 'chr_test_1010',
            providerDisputeId: 'dsp_test_1',
            amountCents: 300,
            currency: 'PEN',
            reason: 'Cliente desconoce el cargo',
            openedAt: new Date(paidOn.getTime() + 5_400_000).toISOString(),
          },
        );
      expect((await deliver(chargeDisputed('0193a1b2-c3d4-7e5f-8a6b-0000000f0e33'))).body.outcome).toBe(
        'applied',
      );
      expect((await deliver(chargeDisputed('0193a1b2-c3d4-7e5f-8a6b-0000000f0e34'))).body.outcome).toBe(
        'duplicate',
      );
      const withDispute = await http().get(`/api/v1/receivables/${receivableId}`).set(sales()).expect(200);
      expect(withDispute.body).toMatchObject({ creditedCents: 800, balanceCents: 1_690 });
      expect((await deliver(resolved('0193a1b2-c3d4-7e5f-8a6b-0000000f0e35', 'lost'))).body.outcome).toBe(
        'applied',
      );
      expect((await deliver(resolved('0193a1b2-c3d4-7e5f-8a6b-0000000f0e36', 'won'))).body.outcome).toBe(
        'applied',
      );
      expect((await deliver(resolved('0193a1b2-c3d4-7e5f-8a6b-0000000f0e37', 'won'))).body.outcome).toBe(
        'duplicate',
      );
      const reversed = await prisma().receivableCredit.findMany({
        where: { receivableId, externalId: `dispute:${disputeId}` },
        orderBy: { kind: 'asc' },
      });
      expect(reversed.map((credit) => [credit.kind, Number(credit.amountCents)])).toEqual([
        ['chargeback', 300],
        ['reversal', 300],
      ]);
      expect(
        (await http().get(`/api/v1/receivables/${receivableId}`).set(sales()).expect(200)).body,
      ).toMatchObject({ creditedCents: 500, balanceCents: 1_990 });

      // Liquidación de ayer: paga el cargo, descuenta el reembolso y trae un cargo que aún no llega.
      const settlement = {
        externalId: 'LQ-E2E-1',
        settlementDate: yesterday,
        declaredNetCents: 2_490 - 380 - 68 - 500 + 2_490,
        items: [
          { kind: 'charge', chargeId: 'chr_test_1010', amountCents: 2_490, feeCents: 380, feeTaxCents: 68 },
          { kind: 'refund', chargeId: 'chr_test_1010', amountCents: 500 },
          { kind: 'charge', chargeId: 'chr_test_1011', amountCents: 2_490 },
        ],
      };
      await http().post('/api/v1/receivables/settlements').set(sales()).send(settlement).expect(403);
      await http()
        .post('/api/v1/receivables/settlements')
        .set(admin())
        .send({ ...settlement, declaredNetCents: 1 })
        .expect(422);
      const registered = await http()
        .post('/api/v1/receivables/settlements')
        .set(admin())
        .send(settlement)
        .expect(201);
      expect(registered.body).toMatchObject({
        status: 'exception',
        grossCents: 4_980,
        feesCents: 380,
        feesTaxCents: 68,
        refundsCents: 500,
        netCents: 4_032,
        version: 0,
      });
      expect(
        registered.body.items.map((i: { matched: boolean; exception: string | null }) => [
          i.matched,
          i.exception,
        ]),
      ).toEqual([
        [true, null],
        [true, null],
        [false, 'No hay un cobro registrado con ese cargo'],
      ]);
      const settlementId = registered.body.id;
      await http().post('/api/v1/receivables/settlements').set(admin()).send(settlement).expect(409);
      const blocked = await http()
        .post(`/api/v1/receivables/settlements/${settlementId}/deposit`)
        .set(admin())
        .send({ version: 0, depositedAt: new Date().toISOString() })
        .expect(422);
      expect(blocked.body.code).toBe('receivables.settlement_has_exceptions');

      const detail = await http().get(`/api/v1/receivables/${receivableId}`).set(sales()).expect(200);
      expect(detail.body).toMatchObject({
        creditedCents: 500,
        paidCents: 1_990,
        balanceCents: 0,
        status: 'paid',
        credits: [
          { kind: 'refund', amountCents: 500, returnExternalId: null },
          { kind: 'chargeback', amountCents: 300 },
          { kind: 'reversal', amountCents: 300 },
        ],
      });
      expect(detail.body.settlements.map((row: { kind: string }) => row.kind).sort()).toEqual([
        'charge',
        'refund',
      ]);
      const outstanding = await http()
        .get('/api/v1/receivables?outstanding=true&pageSize=100')
        .set(sales())
        .expect(200);
      const outstandingCharges = outstanding.body.items.map((row: { chargeId: string }) => row.chargeId);
      expect(outstandingCharges).toContain('chr_test_1003');
      expect(outstandingCharges).not.toContain('chr_test_1010');

      // Cierre de hace dos días: el reembolso manual tiene su nota de crédito, sin excepciones.
      const run = await http()
        .post('/api/v1/receivables/closings')
        .set(admin())
        .send({ date: twoDaysAgo })
        .expect(200);
      expect(run.body).toMatchObject({
        date: twoDaysAgo,
        status: 'ok',
        summary: { paidOrders: 1, salesCents: 2_490, chargesCents: 2_490, refundsCents: 500 },
        exceptions: [],
      });
      const closed = await http()
        .post(`/api/v1/receivables/closings/${twoDaysAgo}/close`)
        .set(admin())
        .send({})
        .expect(200);
      expect(closed.body).toMatchObject({ status: 'closed', closedBy: { name: expect.any(String) } });
      await http().post('/api/v1/receivables/closings').set(admin()).send({ date: twoDaysAgo }).expect(409);
      expect(
        (await http().get(`/api/v1/receivables/closings/${twoDaysAgo}`).set(sales()).expect(200)).body.summary
          .closingNotes,
      ).toBeNull();
      await http().get('/api/v1/receivables/closings/2001-01-01').set(sales()).expect(404);

      // El Cron calcula ayer: la fila sin cruzar es una excepción.
      await http().get('/api/v1/internal/receivables/daily-closing').expect(401);
      const cron = () =>
        http()
          .get('/api/v1/internal/receivables/daily-closing')
          .set('Authorization', `Bearer ${CRON_SECRET}`);
      const before = await cron().expect(200);
      expect(before.body.date).toBe(yesterday);
      expect(before.body.exceptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check: 'settlement_item_unmatched',
            reference: 'LQ-E2E-1 / chr_test_1011',
          }),
        ]),
      );
      // Con excepciones no se cierra sin explicar por qué.
      const unexplained = await http()
        .post(`/api/v1/receivables/closings/${yesterday}/close`)
        .set(admin())
        .send({})
        .expect(422);
      expect(unexplained.body.code).toBe('receivables.closing_notes_required');

      // Llega el cobro que faltaba: se vuelve a cruzar, se deposita y el día queda sin esas excepciones.
      expect((await deliver(pay(1011, '11', null))).body.outcome).toBe('applied');
      await http()
        .post(`/api/v1/receivables/settlements/${settlementId}/rematch`)
        .set(admin())
        .send({ version: 5 })
        .expect(409);
      const rematched = await http()
        .post(`/api/v1/receivables/settlements/${settlementId}/rematch`)
        .set(admin())
        .send({ version: 0 })
        .expect(200);
      expect(rematched.body).toMatchObject({ status: 'matched', version: 1 });
      const deposited = await http()
        .post(`/api/v1/receivables/settlements/${settlementId}/deposit`)
        .set(admin())
        .send({ version: 1, depositedAt: new Date().toISOString(), reference: 'OP-778899' })
        .expect(200);
      expect(deposited.body).toMatchObject({
        status: 'deposited',
        depositReference: 'OP-778899',
        version: 2,
      });
      const after = await cron().expect(200);
      expect(after.body.exceptions.map((e: { check: string }) => e.check)).not.toContain(
        'settlement_item_unmatched',
      );
      expect(after.body.exceptions.map((e: { check: string }) => e.check)).not.toContain(
        'settlement_not_deposited',
      );

      const settlements = await http()
        .get(`/api/v1/receivables/settlements?status=deposited&from=${yesterday}&to=${yesterday}`)
        .set(sales())
        .expect(200);
      expect(settlements.body.items).toEqual([
        expect.objectContaining({ externalId: 'LQ-E2E-1', items: 3, unmatchedItems: 0, netCents: 4_032 }),
      ]);
      const settlementDetail = await http()
        .get(`/api/v1/receivables/settlements/${settlementId}`)
        .set(sales())
        .expect(200);
      expect(settlementDetail.body.createdBy).toMatchObject({ name: expect.any(String) });
      const closings = await http()
        .get(`/api/v1/receivables/closings?from=${twoDaysAgo}&to=${yesterday}`)
        .set(sales())
        .expect(200);
      expect(closings.body.items.map((c: { date: string }) => c.date)).toEqual([yesterday, twoDaysAgo]);
      await http()
        .get('/api/v1/receivables/settlements/0193a1b2-c3d4-7e5f-8a6b-0000000fffff')
        .set(sales())
        .expect(404);
      await http().get('/api/v1/receivables/no-existe').set(sales()).expect(404);
      await http().get('/api/v1/receivables?status=paid').set(sales()).expect(200);

      // Listas sin filtros, fechas o ids que no existen.
      const allSettlements = await http().get('/api/v1/receivables/settlements').set(sales()).expect(200);
      expect(allSettlements.body.total).toBe(1);
      expect((await http().get('/api/v1/receivables/closings').set(sales()).expect(200)).body.total).toBe(2);
      await http().get('/api/v1/receivables/closings/2026-13-45').set(sales()).expect(404);
      await http().get('/api/v1/receivables/settlements/no-es-un-id').set(sales()).expect(404);
      await http().get('/api/v1/receivables/0193a1b2-c3d4-7e5f-8a6b-0000000fffff').set(sales()).expect(404);
      const missing = await http()
        .post('/api/v1/receivables/settlements/0193a1b2-c3d4-7e5f-8a6b-0000000fffff/rematch')
        .set(admin())
        .send({ version: 0 })
        .expect(404);
      expect(missing.body.code).toBe('receivables.settlement_not_found');
      const rerun = await http().post('/api/v1/receivables/closings').set(admin()).send({}).expect(200);
      expect(rerun.body.date).toBe(yesterday);

      // Un reembolso de un pedido que el ERP aún no conoce se reintenta (cancela el pedido: billing
      // espera la anulación y es receivables quien pide reintentar).
      const orphan = createIntegrationEvent(
        refundCompletedV1,
        { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0e40', occurredAt: new Date() },
        {
          refundId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0d40',
          returnId: null,
          orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000f0f40',
          orderNumber: 1040,
          amountCents: 100,
          refundedAt: new Date().toISOString(),
          items: [],
          shipping: null,
          cancelsOrder: true,
        },
      );
      expect((await deliver(orphan, 409)).body.code).toBe('receivables.charge_not_found');

      // Un contracargo en otra liquidación: se acredita y se descuenta a la vez.
      expect((await deliver(pay(1012, '12', null))).body.outcome).toBe('applied');
      const withChargeback = await http()
        .post('/api/v1/receivables/settlements')
        .set(admin())
        .send({
          externalId: 'LQ-E2E-2',
          settlementDate: yesterday,
          declaredNetCents: 2_490 - 1_000,
          items: [
            { kind: 'charge', chargeId: 'chr_test_1012', amountCents: 2_490 },
            { kind: 'chargeback', chargeId: 'chr_test_1010', amountCents: 1_000 },
          ],
        })
        .expect(201);
      expect(withChargeback.body).toMatchObject({
        status: 'matched',
        chargebacksCents: 1_000,
        netCents: 1_490,
      });
      const disputed = await http().get(`/api/v1/receivables/${receivableId}`).set(sales()).expect(200);
      expect(disputed.body).toMatchObject({ creditedCents: 1_500, paidCents: 990, balanceCents: 0 });
      // Reembolso, contracargo de la tienda con su reversión y el que solo trajo la liquidación.
      expect(disputed.body.credits.map((c: { kind: string }) => c.kind).sort()).toEqual([
        'chargeback',
        'chargeback',
        'refund',
        'reversal',
      ]);
    });

    it('CustomerAnonymized anonimiza lo no fiscal de los pedidos y del cliente B2C (ARCO)', async () => {
      const db = app.get(PrismaService);
      const ordered = '0193a1b2-c3d4-7e5f-8a6b-0000000f0003';
      const anonymized = (eventId: string, orderIds: string[]) =>
        createIntegrationEvent(
          customerAnonymizedV1,
          { eventId, occurredAt: new Date() },
          {
            requestId: '0193a1b2-c3d4-7e5f-8a6b-0000000aa001',
            customerId: null,
            orderIds,
            anonymizedAt: '2026-12-17T15:00:00.000Z',
          },
        );
      // Un pedido que el ERP no recibió todavía: la tienda reintenta.
      const early = anonymized('0193a1b2-c3d4-7e5f-8a6b-0000000aa101', [
        ordered,
        '0193a1b2-c3d4-7e5f-8a6b-0000000aa999',
      ]);
      expect((await deliver(early, 409)).body).toMatchObject({
        code: 'sales.orders_not_received',
        details: { missing: ['0193a1b2-c3d4-7e5f-8a6b-0000000aa999'] },
      });

      const event = anonymized('0193a1b2-c3d4-7e5f-8a6b-0000000aa102', [ordered]);
      expect((await deliver(event)).body.outcome).toBe('applied');
      expect((await deliver(event)).body.outcome).toBe('duplicate');

      const order = await db.salesOrder.findFirstOrThrow({
        where: { externalReference: ordered },
        include: { customer: true, shipments: true, invoices: true },
      });
      expect(order.shipToAddress).toMatchObject({
        recipientName: 'Anonimizado',
        phone: '',
        addressLine1: 'Anonimizado',
        reference: null,
        ubigeoCode: '150122',
        district: 'MIRAFLORES',
      });
      expect(order.invoiceData).toMatchObject({
        documentNumber: '45678912',
        name: 'Ana Torres',
        email: '',
        phone: '',
        ecommerceCustomerId: null,
      });
      expect(order.customer).toMatchObject({
        documentNumber: '45678912',
        name: 'Ana Torres',
        email: null,
        phone: null,
        status: 'anonymized',
        anonymizedAt: new Date('2026-12-17T15:00:00.000Z'),
      });
      expect(
        order.shipments.map((s) => (s.deliveryProof as { receivedBy?: unknown } | null)?.receivedBy ?? null),
      ).toEqual(order.shipments.map(() => null));
      const notes = await db.shipmentEvent.findMany({
        where: { shipment: { salesOrderId: order.id }, description: { startsWith: 'Recibió ' } },
      });
      expect(notes).toHaveLength(0);
      // El comprobante emitido conserva sus datos fiscales; solo pierde el correo.
      for (const invoice of order.invoices) {
        expect(invoice).toMatchObject({ customerDocNumber: '45678912', customerEmail: null });
      }

      // Si vuelve a comprar, el cliente vuelve a estar activo con sus nuevos datos.
      expect(
        (
          await deliver(
            orderPaid({
              eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000aa103',
              orderId: '0193a1b2-c3d4-7e5f-8a6b-0000000aa003',
              orderNumber: 1099,
              lines: [
                {
                  orderLineId: '0193a1b2-c3d4-7e5f-8a6b-0000000aa031',
                  variantId,
                  sku: 'TAZA-INV-1',
                  quantity: 1,
                },
              ],
            }),
          )
        ).body.outcome,
      ).toBe('applied');
      expect(await db.customer.findUniqueOrThrow({ where: { id: order.customerId! } })).toMatchObject({
        status: 'active',
        anonymizedAt: null,
        email: 'ana@example.com',
      });
    });
  });

  describe('purchasing (proveedores, órdenes de compra aprobadas y recepción al stock)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    let buyerToken = '';
    let managerToken = '';
    let supplierId = '';
    let variantId = '';
    let warehouseId = '';
    let orderId = '';
    let lineId = '';
    const buyer = () => ({ Authorization: `Bearer ${buyerToken}` });
    const manager = () => ({ Authorization: `Bearer ${managerToken}` });

    async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const value = await read();
        if (done(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return read();
    }
    const orderOf = async () =>
      (await http().get(`/api/v1/purchasing/orders/${orderId}`).set(buyer()).expect(200)).body;

    it('da de alta a un comprador que también recibe en almacén', async () => {
      const created = await http()
        .post('/api/v1/users')
        .set(admin())
        .send({ email: 'compras@empresa.pe', fullName: 'Carla Compras', roles: ['purchasing', 'warehouse'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'compras@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      const changed = await http()
        .post('/api/v1/auth/password')
        .set({ Authorization: `Bearer ${login.body.accessToken}` })
        .send({ currentPassword: created.body.temporaryPassword, newPassword: 'la llama come pasto en puno' })
        .expect(200);
      buyerToken = changed.body.accessToken;
      managerToken = (
        await http()
          .post('/api/v1/auth/login')
          .send({ email: 'gerente@empresa.pe', password: 'el condor pasa por el valle' })
          .expect(200)
      ).body.accessToken;
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Polo algodón', kind: 'simple', variants: [{ sku: 'POLO-OC-1' }] })
        .expect(201);
      variantId = product.body.variantIds[0];
      const warehouses = await http().get('/api/v1/inventory/warehouses').set(admin()).expect(200);
      warehouseId = warehouses.body.find((w: { code: string }) => w.code === 'ALM01').id;
    });

    it('registra al proveedor como prospecto, valida el RUC y lo activa', async () => {
      const body = {
        documentType: 'ruc',
        documentNumber: '20100070970',
        legalName: 'Distribuidora Andina S.A.C.',
        paymentTermsDays: 30,
        contacts: [{ name: 'Carla Ventas', email: 'carla@andina.pe', isPrimary: true }],
      };
      const created = await http().post('/api/v1/purchasing/suppliers').set(buyer()).send(body).expect(201);
      supplierId = created.body.id;
      const repeated = await http().post('/api/v1/purchasing/suppliers').set(buyer()).send(body).expect(409);
      expect(repeated.body.code).toBe('purchasing.supplier_exists');
      const invalid = await http()
        .post('/api/v1/purchasing/suppliers')
        .set(buyer())
        .send({ ...body, documentNumber: '20100070971' })
        .expect(422);
      expect(invalid.body.code).toBe('ruc.invalid_check_digit');
      await http()
        .post('/api/v1/purchasing/suppliers')
        .set(manager())
        .send({ ...body, documentNumber: '20601234565' })
        .expect(403);

      // Prospecto: todavía no se le compra.
      const early = await http()
        .post('/api/v1/purchasing/orders')
        .set(buyer())
        .send({ supplierId, warehouseId, lines: [{ variantId, quantity: 1, unitPrice: '1' }] })
        .expect(422);
      expect(early.body.code).toBe('purchasing.supplier_not_active');

      await http()
        .put(`/api/v1/purchasing/suppliers/${supplierId}/status`)
        .set(buyer())
        .send({ version: 0, status: 'active' })
        .expect(200);
      const list = await http().get('/api/v1/purchasing/suppliers?q=andina').set(manager()).expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [{ id: supplierId, status: 'active', openOrders: 0 }],
      });
    });

    it('la cuenta bancaria queda pendiente hasta que otra persona la verifica con 2FA', async () => {
      const added = await http()
        .post(`/api/v1/purchasing/suppliers/${supplierId}/bank-accounts`)
        .set(buyer())
        .send({
          version: 1,
          bankName: 'BCP',
          currency: 'PEN',
          accountNumber: '193-1234567-0-12',
          cci: '00219300123456701234',
          holderName: 'Distribuidora Andina S.A.C.',
        })
        .expect(201);
      expect(added.body).toMatchObject({ verificationStatus: 'pending', version: 2 });
      const requestId = added.body.approvalRequestId;

      const withoutOtp = await http()
        .post(`/api/v1/approvals/requests/${requestId}/approve`)
        .set(manager())
        .send({ version: 0 })
        .expect(403);
      expect(withoutOtp.body.code).toBe('approvals.second_factor_required');
      await http()
        .post(`/api/v1/approvals/requests/${requestId}/approve`)
        .set(admin())
        .send({ version: 0 })
        .expect(200);

      const supplier = await eventually(
        async () =>
          (await http().get(`/api/v1/purchasing/suppliers/${supplierId}`).set(buyer()).expect(200)).body,
        (body) => body.bankAccounts[0].verificationStatus !== 'pending',
      );
      expect(supplier.bankAccounts[0]).toMatchObject({
        verificationStatus: 'verified',
        verificationMethod: 'approval',
      });
      const row = await prisma().supplierBankAccount.findFirstOrThrow({ where: { supplierId } });
      expect(row.verifiedByUserId).not.toBe(row.createdByUserId);
    });

    it('crea la OC en borrador con IGV y la aprueba el gerente por monto', async () => {
      const created = await http()
        .post('/api/v1/purchasing/orders')
        .set(buyer())
        .send({
          supplierId,
          warehouseId,
          expectedAt: '2027-01-05',
          lines: [{ variantId, purchaseUomCode: 'CJA', uomFactor: 12, quantity: 10, unitPrice: '120.50' }],
        })
        .expect(201);
      expect(created.body).toMatchObject({
        number: expect.stringMatching(/^OC-\d{6}$/),
        status: 'draft',
        version: 0,
      });
      orderId = created.body.id;
      const draft = await orderOf();
      expect(draft).toMatchObject({
        currency: 'PEN',
        paymentTermsDays: 30,
        subtotalCents: 120_500,
        taxCents: 21_690,
        totalCents: 142_190,
        lines: [
          { sku: 'POLO-OC-1', description: 'Polo algodón (POLO-OC-1)', quantity: 10, quantityPending: 10 },
        ],
      });
      lineId = draft.lines[0].id;

      const badPrice = await http()
        .put(`/api/v1/purchasing/orders/${orderId}`)
        .set(buyer())
        .send({ version: 0, supplierId, warehouseId, lines: [{ variantId, quantity: 1, unitPrice: 'abc' }] })
        .expect(422);
      expect(badPrice.body.code).toBe('purchasing.invalid_price');
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/send`)
        .set(buyer())
        .send({ version: 0 })
        .expect(409);

      const submitted = await http()
        .post(`/api/v1/purchasing/orders/${orderId}/submit`)
        .set(buyer())
        .send({ version: 0 })
        .expect(200);
      expect(submitted.body).toMatchObject({ status: 'pending_approval', version: 1 });
      const pending = await orderOf();
      const request = await http()
        .get(`/api/v1/approvals/requests/${pending.approval.requestId}`)
        .set(manager())
        .expect(200);
      expect(request.body).toMatchObject({
        documentType: 'purchase_order',
        amountCents: 142_190,
        canDecide: true,
      });
      await http()
        .post(`/api/v1/approvals/requests/${pending.approval.requestId}/approve`)
        .set(manager())
        .send({ version: 0 })
        .expect(200);
      const approved = await eventually(orderOf, (body) => body.status !== 'pending_approval');
      expect(approved).toMatchObject({ status: 'approved', version: 2, approval: { status: 'approved' } });

      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/send`)
        .set(buyer())
        .send({ version: 2 })
        .expect(200);
    });

    it('recibe en parte: lo aceptado entra al stock al costo de la OC y lo rechazado queda pendiente', async () => {
      const received = await http()
        .post(`/api/v1/purchasing/orders/${orderId}/receipts`)
        .set(buyer())
        .send({
          version: 3,
          supplierGuideSeries: 'T001',
          supplierGuideNumber: '123',
          lines: [
            { orderLineId: lineId, quantityReceived: 6, quantityRejected: 1, rejectionReason: 'Caja mojada' },
          ],
        })
        .expect(201);
      expect(received.body).toMatchObject({
        orderVersion: 4,
        receipt: { number: expect.stringMatching(/^REC-\d{6}$/), inventoryDocumentId: expect.any(String) },
      });

      const order = await orderOf();
      expect(order).toMatchObject({
        status: 'partially_received',
        lines: [{ quantityReceived: 5, quantityPending: 5 }],
        receipts: [{ supplierGuide: 'T001-123', unitsAccepted: 5, unitsRejected: 1 }],
      });
      const kardex = await http()
        .get(`/api/v1/inventory/movements?variantId=${variantId}`)
        .set(admin())
        .expect(200);
      expect(kardex.body.items).toEqual([
        expect.objectContaining({
          direction: 'in',
          quantity: 60,
          unitCostCents: 1_004,
          sunatOperationType: '02',
        }),
      ]);
      const receipt = await http()
        .get(`/api/v1/purchasing/receipts/${received.body.receipt.id}`)
        .set(buyer())
        .expect(200);
      expect(receipt.body).toMatchObject({
        inventoryDocumentNumber: expect.stringMatching(/^INV-\d{6}$/),
        lines: [
          { sku: 'POLO-OC-1', quantityAccepted: 5, rejectionReason: 'Caja mojada', unitCost: '120.500000' },
        ],
      });
      const search = await http().get('/api/v1/purchasing/receipts?q=T001-123').set(buyer()).expect(200);
      expect(search.body.total).toBe(1);

      const over = await http()
        .post(`/api/v1/purchasing/orders/${orderId}/receipts`)
        .set(buyer())
        .send({ version: 4, lines: [{ orderLineId: lineId, quantityReceived: 6 }] })
        .expect(422);
      expect(over.body.code).toBe('purchasing.over_receipt');
      const stale = await http()
        .post(`/api/v1/purchasing/orders/${orderId}/receipts`)
        .set(buyer())
        .send({ version: 3, lines: [{ orderLineId: lineId, quantityReceived: 1 }] })
        .expect(409);
      expect(stale.body.code).toBe('purchasing.version_mismatch');
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/receipts`)
        .set(manager())
        .send({ version: 4, lines: [{ orderLineId: lineId, quantityReceived: 1 }] })
        .expect(403);
    });

    it('se cierra con faltante y ya no se puede anular ni recibir', async () => {
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/cancel`)
        .set(buyer())
        .send({ version: 4, reason: 'Ya no se necesita' })
        .expect(409);
      const closed = await http()
        .post(`/api/v1/purchasing/orders/${orderId}/close`)
        .set(buyer())
        .send({ version: 4, reason: 'El proveedor no tiene más stock' })
        .expect(200);
      expect(closed.body).toMatchObject({ status: 'closed_short', version: 5 });
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/receipts`)
        .set(buyer())
        .send({ version: 5, lines: [{ orderLineId: lineId, quantityReceived: 1 }] })
        .expect(409);
      const list = await http().get('/api/v1/purchasing/orders?status=closed_short').set(buyer()).expect(200);
      expect(list.body.items).toEqual([expect.objectContaining({ id: orderId, totalCents: 142_190 })]);
    });

    it('en dólares con descuento y línea exonerada; se anula, se filtra y se edita el proveedor', async () => {
      await prisma().exchangeRate.create({
        data: {
          date: new Date('2026-01-02T00:00:00Z'),
          currency: 'USD',
          source: 'sunat',
          buy: '3.740000',
          sell: '3.750000',
        },
      });
      const book = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({
          name: 'Libro de cocina',
          kind: 'simple',
          variants: [{ sku: 'LIBRO-OC-1', taxCategory: 'exonerado' }],
        })
        .expect(201);
      const bookId = book.body.variantIds[0];
      const created = await http()
        .post('/api/v1/purchasing/orders')
        .set(buyer())
        .send({
          supplierId,
          warehouseId,
          currency: 'USD',
          paymentTermsDays: 0,
          notes: 'Importación local',
          lines: [
            { variantId, quantity: 4, unitPrice: '10', discountPercent: '12.5' },
            {
              variantId: bookId,
              quantity: 1,
              unitPrice: '5.5',
              taxCategory: 'exonerado',
              expectedAt: '2027-02-01',
            },
          ],
        })
        .expect(201);
      const usd = (await http().get(`/api/v1/purchasing/orders/${created.body.id}`).set(buyer()).expect(200))
        .body;
      expect(usd).toMatchObject({
        currency: 'USD',
        exchangeRate: '3.750000',
        subtotalCents: 4_050,
        taxCents: 630,
        totalCents: 4_680,
        totalPenCents: 17_550,
        lines: [{ discountPercent: '12.50' }, { taxCategory: 'exonerado', expectedAt: '2027-02-01' }],
      });
      const cancelled = await http()
        .post(`/api/v1/purchasing/orders/${created.body.id}/cancel`)
        .set(buyer())
        .send({ version: 0, reason: 'Se compró en otra orden' })
        .expect(200);
      expect(cancelled.body.status).toBe('cancelled');

      const filtered = await http()
        .get(
          `/api/v1/purchasing/orders?q=andina&supplierId=${supplierId}&warehouseId=${warehouseId}&status=cancelled`,
        )
        .set(buyer())
        .expect(200);
      expect(filtered.body.items.map((o: { id: string }) => o.id)).toEqual([created.body.id]);
      const byNumber = await http().get(`/api/v1/purchasing/orders?q=${usd.number}`).set(buyer()).expect(200);
      expect(byNumber.body.total).toBe(1);
      const receipts = await http()
        .get(
          `/api/v1/purchasing/receipts?purchaseOrderId=${orderId}&warehouseId=${warehouseId}&from=2020-01-01T00:00:00Z&to=2100-01-01T00:00:00Z`,
        )
        .set(buyer())
        .expect(200);
      expect(receipts.body.total).toBe(1);
      const suppliers = await http()
        .get('/api/v1/purchasing/suppliers?status=active&kind=goods&q=20100070')
        .set(buyer())
        .expect(200);
      expect(suppliers.body.items).toEqual([expect.objectContaining({ id: supplierId, openOrders: 0 })]);
      await http().get('/api/v1/purchasing/orders/no-es-un-id').set(buyer()).expect(404);
      await http().get('/api/v1/purchasing/receipts/no-es-un-id').set(buyer()).expect(404);

      const current = (
        await http().get(`/api/v1/purchasing/suppliers/${supplierId}`).set(buyer()).expect(200)
      ).body;
      const updated = await http()
        .put(`/api/v1/purchasing/suppliers/${supplierId}`)
        .set(buyer())
        .send({
          version: current.version,
          legalName: 'Distribuidora Andina S.A.C.',
          tradeName: 'Andina',
          paymentTermsDays: 45,
          contacts: [{ name: 'Pedro Cobranzas', role: 'Cobranzas', phone: '987654321', isPrimary: true }],
        })
        .expect(200);
      const edited = (await http().get(`/api/v1/purchasing/suppliers/${supplierId}`).set(buyer()).expect(200))
        .body;
      expect(edited).toMatchObject({ paymentTermsDays: 45, contacts: [{ name: 'Pedro Cobranzas' }] });
      const deactivated = await http()
        .post(
          `/api/v1/purchasing/suppliers/${supplierId}/bank-accounts/${edited.bankAccounts[0].id}/deactivate`,
        )
        .set(buyer())
        .send({ version: updated.body.version })
        .expect(200);
      expect(deactivated.body.version).toBe(updated.body.version + 1);
    });
  });

  describe('payables (facturas de proveedor desde el XML, match de 3 vías y detracciones)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    let cxpToken = '';
    let buyerToken = '';
    let managerToken = '';
    let supplierId = '';
    let orderId = '';
    let orderLineId = '';
    let matchedId = '';
    let exceptionId = '';
    let expenseId = '';
    const cxp = () => ({ Authorization: `Bearer ${cxpToken}` });
    const buyer = () => ({ Authorization: `Bearer ${buyerToken}` });
    const manager = () => ({ Authorization: `Bearer ${managerToken}` });
    const SUPPLIER_RUC = '20601234565';
    const OUR_RUC = '20100070970';
    const polo = (quantity: number) => ({
      description: 'Polo piqué azul',
      quantity: String(quantity),
      unitValue: '25.00',
      lineExtensionCents: quantity * 2_500,
      igvCents: quantity * 450,
      sellersItemCode: 'POLO-CXP-1',
    });

    async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const value = await read();
        if (done(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return read();
    }
    const invoiceOf = async (id: string) =>
      (await http().get(`/api/v1/payables/invoices/${id}`).set(cxp()).expect(200)).body;
    const upload = (spec: Partial<UblInvoiceSpec>, fields: Record<string, string> = {}) => {
      const xml = ublInvoiceXml({
        id: 'F001-00000123',
        issueDate: '2026-01-15',
        supplierRuc: SUPPLIER_RUC,
        supplierName: 'Textiles del Sur S.A.C.',
        customerRuc: OUR_RUC,
        lines: [polo(10)],
        ...spec,
      });
      const req = http()
        .post('/api/v1/payables/invoices')
        .set(cxp())
        .attach('file', Buffer.from(xml), 'factura.xml');
      for (const [name, value] of Object.entries(fields)) req.field(name, value);
      return req;
    };
    const decide = async (invoiceId: string, decision: 'approve' | 'reject', comment?: string) => {
      const invoice = await invoiceOf(invoiceId);
      const request = await http()
        .get(`/api/v1/approvals/requests/${invoice.approvalRequestId}`)
        .set(manager())
        .expect(200);
      await http()
        .post(`/api/v1/approvals/requests/${invoice.approvalRequestId}/${decision}`)
        .set(manager())
        .send({ version: request.body.version, comment })
        .expect(200);
      return request.body;
    };

    it('prepara una OC recibida de un proveedor nuevo y una persona de cuentas por pagar', async () => {
      const created = await http()
        .post('/api/v1/users')
        .set(admin())
        .send({ email: 'cxp@empresa.pe', fullName: 'Paula Pagos', roles: ['payables'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'cxp@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      cxpToken = (
        await http()
          .post('/api/v1/auth/password')
          .set({ Authorization: `Bearer ${login.body.accessToken}` })
          .send({
            currentPassword: created.body.temporaryPassword,
            newPassword: 'el pago llega a fin de mes',
          })
          .expect(200)
      ).body.accessToken;
      const loginAs = async (email: string, password: string) =>
        (await http().post('/api/v1/auth/login').send({ email, password }).expect(200)).body
          .accessToken as string;
      buyerToken = await loginAs('compras@empresa.pe', 'la llama come pasto en puno');
      managerToken = await loginAs('gerente@empresa.pe', 'el condor pasa por el valle');

      const supplier = await http()
        .post('/api/v1/purchasing/suppliers')
        .set(buyer())
        .send({ documentType: 'ruc', documentNumber: SUPPLIER_RUC, legalName: 'Textiles del Sur S.A.C.' })
        .expect(201);
      supplierId = supplier.body.id;
      await http()
        .put(`/api/v1/purchasing/suppliers/${supplierId}/status`)
        .set(buyer())
        .send({ version: 0, status: 'active' })
        .expect(200);
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Polo piqué', kind: 'simple', variants: [{ sku: 'POLO-CXP-1' }] })
        .expect(201);
      const warehouses = await http().get('/api/v1/inventory/warehouses').set(admin()).expect(200);
      const warehouseId = warehouses.body.find((w: { code: string }) => w.code === 'ALM01').id;
      const order = await http()
        .post('/api/v1/purchasing/orders')
        .set(buyer())
        .send({
          supplierId,
          warehouseId,
          lines: [{ variantId: product.body.variantIds[0], quantity: 10, unitPrice: '25' }],
        })
        .expect(201);
      orderId = order.body.id;
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/submit`)
        .set(buyer())
        .send({ version: 0 })
        .expect(200);
      const pending = (await http().get(`/api/v1/purchasing/orders/${orderId}`).set(buyer()).expect(200))
        .body;
      orderLineId = pending.lines[0].id;
      await http()
        .post(`/api/v1/approvals/requests/${pending.approval.requestId}/approve`)
        .set(manager())
        .send({ version: 0 })
        .expect(200);
      await eventually(
        async () => (await http().get(`/api/v1/purchasing/orders/${orderId}`).set(buyer()).expect(200)).body,
        (body) => body.status === 'approved',
      );
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/send`)
        .set(buyer())
        .send({ version: 2 })
        .expect(200);
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/receipts`)
        .set(buyer())
        .send({ version: 3, lines: [{ orderLineId, quantityReceived: 10 }] })
        .expect(201);
    });

    it('registra la factura que cuadra con la OC: lista para pagar y con el XML guardado', async () => {
      await upload({}, { purchaseOrderId: orderId }).set(buyer()).expect(403);
      const registered = await upload({}, { purchaseOrderId: orderId, notes: 'Llegó con la guía' }).expect(
        201,
      );
      expect(registered.body).toMatchObject({
        number: 'F001-123',
        status: 'validated',
        matchStatus: 'matched',
        approval: null,
        version: 0,
      });
      matchedId = registered.body.id;
      const invoice = await invoiceOf(matchedId);
      expect(invoice).toMatchObject({
        supplier: { id: supplierId, documentNumber: SUPPLIER_RUC },
        purchaseOrder: { id: orderId },
        taxPeriod: limaDate(new Date()).slice(0, 7),
        totalCents: 29_500,
        taxableBaseCents: 25_000,
        igvCents: 4_500,
        conformity: null,
        notes: 'Llegó con la guía',
        createdBy: { name: 'Paula Pagos' },
        lines: [
          {
            quantity: '10.0000',
            unitPrice: '25.000000',
            variant: { sku: 'POLO-CXP-1' },
            purchaseOrderLineId: orderLineId,
            match: { result: 'match', priceDifferenceCents: null },
          },
        ],
        payable: {
          netToPayCents: 29_500,
          status: 'open',
          installments: [{ number: 1, dueDate: '2026-01-15', amountCents: 29_500, status: 'open' }],
        },
        detraction: null,
        files: [{ kind: 'xml', fileId: expect.any(String) }],
      });
      const file = await prisma().fileObject.findUniqueOrThrow({ where: { id: invoice.files[0].fileId } });
      expect(file).toMatchObject({
        classification: 'fiscal',
        ownerType: 'supplier_invoice',
        ownerId: matchedId,
      });
      const line = await prisma().purchaseOrderLine.findUniqueOrThrow({ where: { id: orderLineId } });
      expect(line.quantityInvoiced.toFixed(0)).toBe('10');

      const repeated = await upload({}, { purchaseOrderId: orderId }).expect(409);
      expect(repeated.body.code).toBe('payables.invoice_exists');
      const notOurs = await upload({ id: 'F001-900', customerRuc: '20555555551' }).expect(422);
      expect(notOurs.body.code).toBe('payables.not_addressed_to_us');
      const unknown = await upload({ id: 'F001-901', supplierRuc: '20111111117' }).expect(422);
      expect(unknown.body.code).toBe('payables.supplier_not_registered');
      const broken = await http()
        .post('/api/v1/payables/invoices')
        .set(cxp())
        .attach('file', Buffer.from('<Invoice>'), 'roto.xml')
        .expect(422);
      expect(broken.body.code).toBe('payables.invalid_xml');
      const mapping = await upload(
        { id: 'F001-902' },
        { purchaseOrderId: orderId, lineMapping: '{"x":1}' },
      ).expect(422);
      expect(mapping.body.code).toBe('payables.invalid_line_mapping');
    });

    it('una factura con más de lo recibido queda retenida hasta que el gerente aprueba la excepción', async () => {
      const registered = await upload(
        { id: 'F001-124', lines: [polo(2)] },
        {
          purchaseOrderId: orderId,
          lineMapping: JSON.stringify([{ lineNumber: 1, purchaseOrderLineId: orderLineId }]),
        },
      ).expect(201);
      expect(registered.body).toMatchObject({
        status: 'on_hold',
        matchStatus: 'exception',
        approval: 'pending',
      });
      exceptionId = registered.body.id;
      const held = await invoiceOf(exceptionId);
      expect(held.lines[0].match).toMatchObject({ result: 'qty_diff', quantityDifference: '2.0000' });
      expect(held.payable).toMatchObject({
        status: 'on_hold',
        holdReason: expect.stringContaining('Por aprobar'),
      });

      const request = await decide(exceptionId, 'reject', 'Falta la guía de las 2 unidades');
      expect(request).toMatchObject({
        documentType: 'supplier_invoice',
        amountCents: 5_900,
        canDecide: true,
      });
      const rejected = await eventually(
        () => invoiceOf(exceptionId),
        (body) => body.approval !== 'pending',
      );
      expect(rejected).toMatchObject({
        approval: 'rejected',
        statusReason: 'Rechazada: Falta la guía de las 2 unidades',
        status: 'on_hold',
      });

      await http()
        .post(`/api/v1/payables/invoices/${exceptionId}/approval`)
        .set(cxp())
        .send({ version: rejected.version - 1 })
        .expect(409);
      const again = await http()
        .post(`/api/v1/payables/invoices/${exceptionId}/approval`)
        .set(cxp())
        .send({ version: rejected.version })
        .expect(200);
      expect(again.body).toMatchObject({ approval: 'pending' });
      await decide(exceptionId, 'approve');
      const approved = await eventually(
        () => invoiceOf(exceptionId),
        (body) => body.approval === 'approved',
      );
      expect(approved).toMatchObject({
        status: 'validated',
        matchStatus: 'approved_exception',
        payable: { status: 'open' },
      });

      const cancelled = await http()
        .post(`/api/v1/payables/invoices/${exceptionId}/cancel`)
        .set(cxp())
        .send({ version: approved.version, reason: 'El proveedor la anuló con nota de crédito' })
        .expect(200);
      expect(cancelled.body.status).toBe('cancelled');
      const line = await prisma().purchaseOrderLine.findUniqueOrThrow({ where: { id: orderLineId } });
      expect(line.quantityInvoiced.toFixed(0)).toBe('10');
      const stored = await prisma().payable.findFirstOrThrow({ where: { supplierInvoiceId: exceptionId } });
      expect(stored.status).toBe('cancelled');
    });

    it('un gasto al crédito con detracción: aprobación, disconformidad y depósito de la detracción', async () => {
      const registered = await upload(
        {
          id: 'F002-77',
          lines: [
            {
              description: 'Mantenimiento de montacargas',
              quantity: '1',
              unitValue: '1000',
              lineExtensionCents: 100_000,
              igvCents: 18_000,
            },
          ],
          detraction: { code: '020', percent: '12.00', amountCents: 14_160, account: '00-101-123456' },
          credit: {
            installments: [
              { amountCents: 51_920, dueDate: '2026-02-15' },
              { amountCents: 51_920, dueDate: '2099-03-15' },
            ],
          },
        },
        { notes: 'Servicio de diciembre' },
      ).expect(201);
      expect(registered.body).toMatchObject({
        status: 'on_hold',
        matchStatus: 'not_required',
        approval: 'pending',
      });
      expenseId = registered.body.id;
      await decide(expenseId, 'approve');
      const approved = await eventually(
        () => invoiceOf(expenseId),
        (body) => body.approval === 'approved',
      );
      expect(approved).toMatchObject({
        status: 'validated',
        paymentForm: 'credito',
        conformity: 'pending',
        conformityDeadline: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        payable: { netToPayCents: 103_840, installments: [{ amountCents: 51_920 }, { amountCents: 51_920 }] },
        detraction: {
          code: '020',
          amountCents: 14_160,
          status: expect.stringMatching(/pending|overdue/),
          depositAccount: '00-101-123456',
        },
      });

      const disconformity = await http()
        .post(`/api/v1/payables/invoices/${expenseId}/disconformity`)
        .set(cxp())
        .send({ version: approved.version, reason: 'El montacargas sigue fallando' })
        .expect(200);
      expect(disconformity.body.status).toBe('on_hold');
      expect((await invoiceOf(expenseId)).conformity).toBe('disconformity');

      const pending = await http().get('/api/v1/payables/detractions').set(cxp()).expect(200);
      const detraction = pending.body.items.find(
        (d: { invoice: { id: string } }) => d.invoice.id === expenseId,
      );
      expect(detraction).toMatchObject({
        ratePercent: '12.0000',
        baseAmountCents: 118_000,
        supplier: { id: supplierId },
      });
      const bad = await http()
        .post(`/api/v1/payables/detractions/${detraction.id}/deposit`)
        .set(cxp())
        .send({ version: detraction.invoice.version, depositedAt: '2025-12-31', certificateNumber: '123' })
        .expect(422);
      expect(bad.body.code).toBe('payables.invalid_deposit_date');
      await http()
        .post(`/api/v1/payables/detractions/${detraction.id}/deposit`)
        .set(cxp())
        .send({
          version: detraction.invoice.version,
          depositedAt: limaDate(new Date()),
          certificateNumber: '74125896',
        })
        .expect(200);
      const deposited = await http()
        .get('/api/v1/payables/detractions?status=deposited')
        .set(cxp())
        .expect(200);
      expect(deposited.body.items).toEqual([
        expect.objectContaining({ id: detraction.id, certificateNumber: '74125896' }),
      ]);
      const overdue = await http().get('/api/v1/payables/detractions?status=overdue').set(cxp()).expect(200);
      expect(overdue.body.total).toBe(0);
    });

    it('lista facturas y cuentas por pagar con filtros y la antigüedad de saldos', async () => {
      const byNumber = await http().get('/api/v1/payables/invoices?q=F001-00000123').set(cxp()).expect(200);
      expect(byNumber.body.items.map((i: { id: string }) => i.id)).toEqual([matchedId]);
      const bySupplier = await http()
        .get(`/api/v1/payables/invoices?q=textiles&supplierId=${supplierId}&from=2026-01-01&to=2026-12-31`)
        .set(cxp())
        .expect(200);
      expect(bySupplier.body.total).toBe(3);
      const held = await http()
        .get('/api/v1/payables/invoices?status=on_hold&matchStatus=not_required')
        .set(cxp())
        .expect(200);
      expect(held.body.items.map((i: { id: string }) => i.id)).toEqual([expenseId]);

      const open = await http()
        .get(`/api/v1/payables?status=open&supplierId=${supplierId}&currency=PEN`)
        .set(cxp())
        .expect(200);
      expect(open.body.items).toEqual([
        expect.objectContaining({
          invoice: { id: matchedId, number: 'F001-123' },
          balanceCents: 29_500,
          nextDueDate: '2026-01-15',
        }),
      ]);
      const overdue = await http()
        .get('/api/v1/payables?overdue=true&dueTo=2026-12-31')
        .set(cxp())
        .expect(200);
      expect(overdue.body.items.map((p: { invoice: { id: string } }) => p.invoice.id).sort()).toEqual(
        [matchedId, expenseId].sort(),
      );

      // Compras ve la OC pero no las cuentas por pagar; el gerente las lee todas.
      await http().get('/api/v1/payables/aging').set(buyer()).expect(403);
      await http().get('/api/v1/payables/aging').set(manager()).expect(200);
      const buckets = await http().get('/api/v1/payables/aging').set(cxp()).expect(200);
      const pen = buckets.body.find((b: { currency: string }) => b.currency === 'PEN');
      expect(pen).toMatchObject({ onHoldCents: 103_840 });
      expect(
        pen.notDueCents + pen.days1To30Cents + pen.days31To60Cents + pen.days61To90Cents + pen.over90Cents,
      ).toBeGreaterThanOrEqual(29_500);

      await http().get('/api/v1/payables/invoices/no-es-un-id').set(cxp()).expect(404);
      const missing = await http()
        .post('/api/v1/payables/detractions/00000000-0000-7000-8000-000000000000/deposit')
        .set(cxp())
        .send({ version: 0, depositedAt: '2026-01-20', certificateNumber: '1' })
        .expect(404);
      expect(missing.body.code).toBe('payables.detraction_not_found');
    });
  });

  describe('treasury (lotes de pago con control dual y pagos que bajan las cuentas por pagar)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    let treasuryToken = '';
    let buyerToken = '';
    let managerToken = '';
    let cxpToken = '';
    let supplierId = '';
    let sourceAccountId = '';
    let installmentId = '';
    let invoiceId = '';
    let batchId = '';
    const treasury = () => ({ Authorization: `Bearer ${treasuryToken}` });
    const buyer = () => ({ Authorization: `Bearer ${buyerToken}` });
    const manager = () => ({ Authorization: `Bearer ${managerToken}` });
    const cxp = () => ({ Authorization: `Bearer ${cxpToken}` });
    const today = () => limaDate(new Date());

    async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const value = await read();
        if (done(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return read();
    }
    const batchOf = async (id: string) =>
      (await http().get(`/api/v1/treasury/batches/${id}`).set(treasury()).expect(200)).body;
    const decide = async (
      requestId: string,
      decision: 'approve' | 'reject',
      token: () => Record<string, string>,
      comment?: string,
    ) => {
      const request = await http().get(`/api/v1/approvals/requests/${requestId}`).set(token()).expect(200);
      return http()
        .post(`/api/v1/approvals/requests/${requestId}/${decision}`)
        .set(token())
        .send({ version: request.body.version, comment });
    };
    const prepare = (amountCents?: number) =>
      http()
        .post('/api/v1/treasury/batches')
        .set(treasury())
        .send({
          companyBankAccountId: sourceAccountId,
          scheduledDate: today(),
          lines: [{ installmentId, amountCents }],
        });

    it('da de alta a tesorería, la cuenta de la empresa y la cuenta verificada del proveedor', async () => {
      const created = await http()
        .post('/api/v1/users')
        .set(admin())
        .send({ email: 'tesoreria@empresa.pe', fullName: 'Tomás Tesorería', roles: ['treasury'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'tesoreria@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      treasuryToken = (
        await http()
          .post('/api/v1/auth/password')
          .set({ Authorization: `Bearer ${login.body.accessToken}` })
          .send({ currentPassword: created.body.temporaryPassword, newPassword: 'la caja chica no alcanza' })
          .expect(200)
      ).body.accessToken;
      const loginAs = async (email: string, password: string) =>
        (await http().post('/api/v1/auth/login').send({ email, password }).expect(200)).body
          .accessToken as string;
      buyerToken = await loginAs('compras@empresa.pe', 'la llama come pasto en puno');
      managerToken = await loginAs('gerente@empresa.pe', 'el condor pasa por el valle');
      cxpToken = await loginAs('cxp@empresa.pe', 'el pago llega a fin de mes');

      const account = {
        bankName: 'BCP',
        kind: 'current',
        currency: 'PEN',
        accountNumber: '191-7654321-0-55',
        cci: '00219100765432105555',
        accountingAccount: '1041',
      };
      await http().post('/api/v1/treasury/bank-accounts').set(treasury()).send(account).expect(403);
      const source = await http()
        .post('/api/v1/treasury/bank-accounts')
        .set(admin())
        .send(account)
        .expect(201);
      sourceAccountId = source.body.id;
      const repeated = await http()
        .post('/api/v1/treasury/bank-accounts')
        .set(admin())
        .send(account)
        .expect(409);
      expect(repeated.body.code).toBe('treasury.bank_account_exists');
      const detraction = await http()
        .post('/api/v1/treasury/bank-accounts')
        .set(admin())
        .send({ ...account, kind: 'detraction', currency: 'USD', accountNumber: '00-000-111111' })
        .expect(422);
      expect(detraction.body.code).toBe('treasury.invalid_currency');
      const usd = await http()
        .post('/api/v1/treasury/bank-accounts')
        .set(admin())
        .send({ ...account, currency: 'USD', accountNumber: '191-7654321-1-77', cci: undefined })
        .expect(201);
      await http()
        .put(`/api/v1/treasury/bank-accounts/${usd.body.id}`)
        .set(admin())
        .send({ bankName: 'BCP', isActive: false })
        .expect(200);
      const accounts = await http().get('/api/v1/treasury/bank-accounts').set(treasury()).expect(200);
      expect(accounts.body).toEqual([
        expect.objectContaining({ id: sourceAccountId, isActive: true, sourceOfBatches: 0 }),
        expect.objectContaining({ id: usd.body.id, isActive: false }),
      ]);

      const suppliers = await http()
        .get('/api/v1/purchasing/suppliers?q=20601234565')
        .set(buyer())
        .expect(200);
      supplierId = suppliers.body.items[0].id;
      const supplier = (
        await http().get(`/api/v1/purchasing/suppliers/${supplierId}`).set(buyer()).expect(200)
      ).body;

      // Sin cuenta verificada todavía: no se puede armar el lote.
      const pending = await http()
        .get(`/api/v1/treasury/installments?supplierId=${supplierId}`)
        .set(treasury())
        .expect(200);
      expect(pending.body.items).toEqual([
        expect.objectContaining({ payableToAccount: false, availableCents: 29_500 }),
      ]);
      installmentId = pending.body.items[0].installmentId;
      invoiceId = pending.body.items[0].invoice.id;
      const noAccount = await prepare().expect(422);
      expect(noAccount.body.code).toBe('treasury.supplier_account_missing');

      const added = await http()
        .post(`/api/v1/purchasing/suppliers/${supplierId}/bank-accounts`)
        .set(buyer())
        .send({
          version: supplier.version,
          bankName: 'Interbank',
          currency: 'PEN',
          accountNumber: '200-3001234567',
          cci: '00320000300123456701',
          holderName: 'Textiles del Sur S.A.C.',
        })
        .expect(201);
      await decide(added.body.approvalRequestId, 'approve', admin).then((res) =>
        expect(res.status).toBe(200),
      );
      await eventually(
        async () =>
          (await http().get(`/api/v1/purchasing/suppliers/${supplierId}`).set(buyer()).expect(200)).body,
        (body) => body.bankAccounts[0].verificationStatus === 'verified',
      );
    });

    it('arma un lote parcial que reserva la cuota y no deja tomar más de su saldo', async () => {
      const created = await prepare(10_000).expect(201);
      expect(created.body).toMatchObject({
        number: expect.stringMatching(/^LP-\d{6}$/),
        status: 'draft',
        totalCents: 10_000,
        version: 0,
      });
      batchId = created.body.id;
      const over = await prepare(20_000).expect(422);
      expect(over.body.code).toBe('treasury.amount_exceeds_balance');
      const installments = await http()
        .get('/api/v1/treasury/installments?currency=PEN&dueTo=2026-12-31')
        .set(treasury())
        .expect(200);
      expect(installments.body.items).toEqual([
        expect.objectContaining({
          installmentId,
          reservedCents: 10_000,
          availableCents: 19_500,
          overdue: true,
          payableToAccount: true,
          invoice: { id: invoiceId, number: 'F001-123', totalCents: 29_500 },
        }),
      ]);
      const batch = await batchOf(batchId);
      expect(batch).toMatchObject({
        status: 'draft',
        sourceAccount: { id: sourceAccountId, bankName: 'BCP' },
        preparedBy: { name: 'Tomás Tesorería' },
        paymentList: [
          {
            number: expect.stringMatching(/^PG-\d{6}$/),
            status: 'draft',
            amountCents: 10_000,
            medium: null,
            paymentDate: null,
            supplierAccount: { bankName: 'Interbank', holderName: 'Textiles del Sur S.A.C.' },
            allocations: [{ installmentId, invoice: { number: 'F001-123' }, amountCents: 10_000 }],
          },
        ],
      });
      await http().post('/api/v1/treasury/batches').set(cxp()).send({}).expect(403);
    });

    it('lo aprueba otra persona con 2FA y el pago registrado baja la cuenta por pagar', async () => {
      const submitted = await http()
        .post(`/api/v1/treasury/batches/${batchId}/submit`)
        .set(treasury())
        .send({ version: 0 })
        .expect(200);
      expect(submitted.body).toMatchObject({ status: 'pending_approval', version: 1 });
      const pending = await batchOf(batchId);
      const withoutOtp = await decide(pending.approvalRequestId, 'approve', manager);
      expect(withoutOtp.status).toBe(403);
      await decide(pending.approvalRequestId, 'approve', admin).then((res) => expect(res.status).toBe(200));
      const approved = await eventually(
        () => batchOf(batchId),
        (body) => body.status === 'approved',
      );
      expect(approved).toMatchObject({ version: 2, approvedAt: expect.any(String) });
      const paymentId = approved.paymentList[0].id;
      const path = `/api/v1/treasury/batches/${batchId}/payments/${paymentId}`;

      const noOperation = await http()
        .post(`${path}/execution`)
        .set(treasury())
        .send({ version: 2, paymentDate: today(), medium: 'transfer' })
        .expect(422);
      expect(noOperation.body.code).toBe('treasury.operation_number_required');
      const stale = await http()
        .post(`${path}/execution`)
        .set(treasury())
        .send({ version: 1, paymentDate: today(), medium: 'transfer', operationNumber: '1' })
        .expect(409);
      expect(stale.body.code).toBe('treasury.version_mismatch');
      const done = await http()
        .post(`${path}/execution`)
        .set(treasury())
        .send({
          version: 2,
          paymentDate: today(),
          medium: 'transfer',
          operationNumber: '00123456',
          bankFeeCents: 500,
        })
        .expect(200);
      expect(done.body).toMatchObject({ status: 'completed', version: 3 });
      expect((await batchOf(batchId)).paymentList[0]).toMatchObject({
        status: 'sent',
        medium: 'transfer',
        operationNumber: '00123456',
        paymentDate: today(),
        bankFeeCents: 500,
      });

      const invoice = (await http().get(`/api/v1/payables/invoices/${invoiceId}`).set(cxp()).expect(200))
        .body;
      expect(invoice.payable).toMatchObject({
        paidCents: 10_000,
        status: 'partially_paid',
        installments: [{ paidCents: 10_000, status: 'partially_paid' }],
      });
      const cancel = await http()
        .post(`/api/v1/payables/invoices/${invoiceId}/cancel`)
        .set(cxp())
        .send({ version: invoice.version, reason: 'La anula el proveedor' })
        .expect(422);
      expect(cancel.body.code).toBe('payables.invoice_has_payments');
      const payments = await http()
        .get(`/api/v1/treasury/payments?supplierId=${supplierId}&status=sent&from=2026-01-01&to=2099-12-31`)
        .set(treasury())
        .expect(200);
      expect(payments.body.items).toEqual([
        expect.objectContaining({ id: paymentId, amountCents: 10_000, operationNumber: '00123456' }),
      ]);
      await expect(
        prisma().supplierPayment.update({ where: { id: paymentId }, data: { amountCents: 1n } }),
      ).rejects.toThrow();
    });

    it('un lote rechazado vuelve a borrador y anulado libera la cuota', async () => {
      const created = await prepare().expect(201);
      expect(created.body.totalCents).toBe(19_500);
      const id = created.body.id;
      await http()
        .post(`/api/v1/treasury/batches/${id}/submit`)
        .set(treasury())
        .send({ version: 0 })
        .expect(200);
      const pending = await batchOf(id);
      const early = await http()
        .post(`/api/v1/treasury/batches/${id}/cancel`)
        .set(treasury())
        .send({ version: 1, reason: 'Se paga después' })
        .expect(409);
      expect(early.body.code).toBe('treasury.approval_pending');
      await decide(pending.approvalRequestId, 'reject', admin, 'Esperar la nota de crédito');
      const rejected = await eventually(
        () => batchOf(id),
        (body) => body.status === 'draft',
      );
      expect(rejected.statusReason).toBe('Rechazado: Esperar la nota de crédito');
      const cancelled = await http()
        .post(`/api/v1/treasury/batches/${id}/cancel`)
        .set(treasury())
        .send({ version: rejected.version, reason: 'Se paga después' })
        .expect(200);
      expect(cancelled.body.status).toBe('cancelled');
      const free = await http()
        .get(`/api/v1/treasury/installments?supplierId=${supplierId}`)
        .set(treasury())
        .expect(200);
      expect(free.body.items[0]).toMatchObject({ reservedCents: 0, availableCents: 19_500 });
      const list = await http().get('/api/v1/treasury/batches?status=cancelled').set(treasury()).expect(200);
      expect(list.body.items.map((b: { id: string }) => b.id)).toEqual([id]);
      await http().get('/api/v1/treasury/batches/no-es-un-id').set(treasury()).expect(404);
    });

    it('un pago fallido libera la cuota y el efectivo bajo el umbral no exige operación', async () => {
      const approvedBatch = async (amountCents: number) => {
        const created = await prepare(amountCents).expect(201);
        await http()
          .post(`/api/v1/treasury/batches/${created.body.id}/submit`)
          .set(treasury())
          .send({ version: 0 })
          .expect(200);
        const pending = await batchOf(created.body.id);
        await decide(pending.approvalRequestId, 'approve', admin).then((res) => expect(res.status).toBe(200));
        return eventually(
          () => batchOf(created.body.id),
          (body) => body.status === 'approved',
        );
      };
      const failing = await approvedBatch(5_000);
      const failed = await http()
        .post(`/api/v1/treasury/batches/${failing.id}/payments/${failing.paymentList[0].id}/failure`)
        .set(treasury())
        .send({ version: failing.version, reason: 'Cuenta del proveedor cerrada' })
        .expect(200);
      expect(failed.body.status).toBe('completed');
      expect((await batchOf(failing.id)).paymentList[0]).toMatchObject({
        status: 'failed',
        failureReason: 'Cuenta del proveedor cerrada',
        medium: null,
        paymentDate: null,
      });
      const free = await http()
        .get(`/api/v1/treasury/installments?supplierId=${supplierId}`)
        .set(treasury())
        .expect(200);
      expect(free.body.items[0]).toMatchObject({ reservedCents: 0, availableCents: 19_500 });

      const cash = await approvedBatch(1_000);
      await http()
        .post(`/api/v1/treasury/batches/${cash.id}/payments/${cash.paymentList[0].id}/execution`)
        .set(treasury())
        .send({ version: cash.version, paymentDate: today(), medium: 'cash' })
        .expect(200);
      const failedList = await http()
        .get('/api/v1/treasury/payments?status=failed')
        .set(treasury())
        .expect(200);
      expect(failedList.body.items).toEqual([expect.objectContaining({ paymentDate: null, medium: null })]);
      const invoice = (await http().get(`/api/v1/payables/invoices/${invoiceId}`).set(cxp()).expect(200))
        .body;
      expect(invoice.payable).toMatchObject({ paidCents: 11_000, status: 'partially_paid' });
      const alerts = await http().get('/api/v1/staff-alerts').set(treasury()).expect(200);
      expect(alerts.body.alerts.map((a: { code: string }) => a.code)).not.toContain(
        'treasury.batches_to_execute',
      );
    });
  });

  describe('conciliación bancaria (extractos, cruce automático y partidas en tránsito)', () => {
    const prisma = () => app.get(PrismaService);
    let treasuryToken = '';
    let buyerToken = '';
    let accountId = '';
    let statementId = '';
    const treasury = () => ({ Authorization: `Bearer ${treasuryToken}` });
    const today = () => limaDate(new Date());
    const lineOf = (
      detail: { items: { id: string; description: string; matches: Record<string, unknown>[] }[] },
      text: string,
    ) => detail.items.find((item) => item.description.includes(text))!;
    const detailOf = async (id: string) =>
      (await http().get(`/api/v1/treasury/statements/${id}`).set(treasury()).expect(200)).body;

    beforeAll(async () => {
      const loginAs = async (email: string, password: string) =>
        (await http().post('/api/v1/auth/login').send({ email, password }).expect(200)).body
          .accessToken as string;
      treasuryToken = await loginAs('tesoreria@empresa.pe', 'la caja chica no alcanza');
      buyerToken = await loginAs('compras@empresa.pe', 'la llama come pasto en puno');
      accountId = (
        await prisma().companyBankAccount.findUniqueOrThrow({ where: { accountNumber: '191-7654321-0-55' } })
      ).id;
    });

    it('importa el extracto cuadrado y cruza pagos, liquidaciones de Culqi y detracciones', async () => {
      const detraction = await prisma().detraction.findFirstOrThrow({
        where: { certificateNumber: '74125896' },
      });
      const detractionCents = Number(detraction.amountCents);
      const lines = [
        { description: 'TRANSF 00123456 PROVEEDOR', amountCents: -10_000, balanceCents: 990_000 },
        { description: 'ABONO CULQI', reference: 'OP-778899', amountCents: 4_032 },
        { description: 'ABONO CULQI LIQUIDACION', amountCents: 1_490 },
        { description: 'DEPOSITO DETRACCION CONST 74125896', amountCents: -detractionCents },
        { description: 'ITF', amountCents: -5 },
        { description: 'COMISION MANTENIMIENTO', amountCents: -1_500 },
        { description: 'ABONO NO IDENTIFICADO', amountCents: 2_000 },
      ].map((line) => ({ date: today(), ...line }));
      const net = lines.reduce((sum, line) => sum + line.amountCents, 0);
      const statement = {
        periodFrom: today(),
        periodTo: today(),
        openingBalanceCents: 1_000_000,
        closingBalanceCents: 1_000_000 + net,
        lines,
      };
      const path = `/api/v1/treasury/bank-accounts/${accountId}/statements`;
      await http()
        .post(path)
        .set({ Authorization: `Bearer ${buyerToken}` })
        .send(statement)
        .expect(403);
      const unbalanced = await http()
        .post(path)
        .set(treasury())
        .send({ ...statement, closingBalanceCents: 1 })
        .expect(422);
      expect(unbalanced.body.code).toBe('treasury.statement_unbalanced');
      const imported = await http().post(path).set(treasury()).send(statement).expect(201);
      expect(imported.body).toMatchObject({ lines: 7, autoReconciled: 4 });
      statementId = imported.body.id;
      const again = await http().post(path).set(treasury()).send(statement).expect(409);
      expect(again.body.code).toBe('treasury.statement_overlap');

      const detail = await detailOf(statementId);
      expect(detail).toMatchObject({ lines: 7, reconciledLines: 4, pendingLines: 3, currency: 'PEN' });
      expect(lineOf(detail, 'TRANSF').matches).toEqual([
        expect.objectContaining({
          type: 'supplier_payment',
          amountCents: -10_000,
          label: expect.stringMatching(/^PG-/),
        }),
      ]);
      expect(lineOf(detail, 'DETRACCION').matches[0]).toMatchObject({
        type: 'detraction',
        reconciledBy: 'Tomás Tesorería',
      });
      const confirmed = await http()
        .get('/api/v1/treasury/payments?status=confirmed')
        .set(treasury())
        .expect(200);
      expect(confirmed.body.items).toEqual([
        expect.objectContaining({ amountCents: 10_000, operationNumber: '00123456' }),
      ]);
      // La liquidación cruzada sin depósito quedó depositada con la fecha y enlazada a la línea del banco.
      const settlement = await prisma().pspSettlement.findFirstOrThrow({ where: { externalId: 'LQ-E2E-2' } });
      expect(settlement).toMatchObject({
        status: 'deposited',
        bankStatementLineId: lineOf(detail, 'LIQUIDACION').id,
      });
      expect(detail.outstanding.map((item: { id: string }) => item.id)).not.toContain(settlement.id);
    });

    it('concilia a mano con sugerencias, deshace y avisa lo que falta', async () => {
      const detail = await detailOf(statementId);
      const reconcile = (text: string, matches: object[]) =>
        http()
          .post(`/api/v1/treasury/statement-lines/${lineOf(detail, text).id}/reconciliation`)
          .set(treasury())
          .send({ matches });
      expect((await reconcile('ITF', [{ type: 'itf', amountCents: -5 }])).status).toBe(200);
      const wrong = await reconcile('MANTENIMIENTO', [{ type: 'bank_fee', amountCents: -1_400 }]);
      expect(wrong.status).toBe(422);
      expect(wrong.body.code).toBe('treasury.reconciliation_amount_mismatch');
      expect((await reconcile('MANTENIMIENTO', [{ type: 'bank_fee', amountCents: -1_500 }])).status).toBe(
        200,
      );
      const noNote = await reconcile('NO IDENTIFICADO', [{ type: 'other', amountCents: 2_000 }]);
      expect(noNote.body.code).toBe('treasury.reconciliation_note_required');
      expect((await reconcile('ITF', [{ type: 'itf', amountCents: -5 }])).status).toBe(409);

      // Deshacer el pago lo devuelve a `sent`; vuelve a conciliarse a mano desde las sugerencias.
      const transfer = lineOf(detail, 'TRANSF');
      await http()
        .delete(`/api/v1/treasury/statement-lines/${transfer.id}/reconciliation`)
        .set(treasury())
        .expect(200);
      await http()
        .delete(`/api/v1/treasury/statement-lines/${transfer.id}/reconciliation`)
        .set(treasury())
        .expect(409);
      const candidates = await http()
        .get(`/api/v1/treasury/statement-lines/${transfer.id}/candidates`)
        .set(treasury())
        .expect(200);
      const [best] = candidates.body.candidates;
      expect(best).toMatchObject({
        type: 'supplier_payment',
        exactAmount: true,
        mentioned: true,
        status: 'sent',
      });
      expect((await detailOf(statementId)).outstanding).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: best.id, amountCents: -10_000 })]),
      );
      expect(
        (await reconcile('TRANSF', [{ type: 'supplier_payment', entityId: best.id, amountCents: -10_000 }]))
          .status,
      ).toBe(200);

      const removal = await http()
        .delete(`/api/v1/treasury/statements/${statementId}`)
        .set(treasury())
        .expect(409);
      expect(removal.body.code).toBe('treasury.statement_has_reconciliations');
      const rerun = await http()
        .post(`/api/v1/treasury/statements/${statementId}/auto-match`)
        .set(treasury())
        .expect(200);
      expect(rerun.body).toEqual({ autoReconciled: 0 });
      const list = await http()
        .get(`/api/v1/treasury/statements?bankAccountId=${accountId}`)
        .set(treasury())
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({ id: statementId, pendingLines: 1, pendingAmountCents: 2_000 }),
      ]);
      const alerts = await http().get('/api/v1/staff-alerts').set(treasury()).expect(200);
      expect(alerts.body.alerts).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'treasury.unreconciled_lines', count: 1 })]),
      );
      await http()
        .get('/api/v1/treasury/statements/0193a1b2-c3d4-7e5f-8a6b-0000000fffff')
        .set(treasury())
        .expect(404);
      const all = await http().get('/api/v1/treasury/statements').set(treasury()).expect(200);
      expect(all.body.total).toBeGreaterThanOrEqual(1);
      await http().get('/api/v1/treasury/statements/no-es-un-id').set(treasury()).expect(404);
      await http().delete('/api/v1/treasury/statements/no-es-un-id').set(treasury()).expect(404);
      await http().post('/api/v1/treasury/statements/no-es-un-id/auto-match').set(treasury()).expect(404);
      await http()
        .post('/api/v1/treasury/statement-lines/0193a1b2-c3d4-7e5f-8a6b-0000000fffff/reconciliation')
        .set(treasury())
        .send({ matches: [{ type: 'itf', amountCents: -5 }] })
        .expect(404);
      await http().get('/api/v1/treasury/statement-lines/no-es-un-id/candidates').set(treasury()).expect(404);
    });

    it('borra un extracto importado por error mientras no tenga conciliaciones', async () => {
      const usd = await prisma().companyBankAccount.findUniqueOrThrow({
        where: { accountNumber: '191-7654321-1-77' },
      });
      const body = {
        periodFrom: today(),
        periodTo: today(),
        openingBalanceCents: 0,
        closingBalanceCents: 0,
        lines: [],
      };
      const inactive = await http()
        .post(`/api/v1/treasury/bank-accounts/${usd.id}/statements`)
        .set(treasury())
        .send(body)
        .expect(422);
      expect(inactive.body.code).toBe('treasury.bank_account_inactive');
      await http()
        .put(`/api/v1/treasury/bank-accounts/${usd.id}`)
        .set({ Authorization: `Bearer ${adminToken}` })
        .send({ bankName: 'BCP', isActive: true })
        .expect(200);
      const empty = await http()
        .post(`/api/v1/treasury/bank-accounts/${usd.id}/statements`)
        .set(treasury())
        .send({
          periodFrom: today(),
          periodTo: today(),
          openingBalanceCents: 0,
          closingBalanceCents: 0,
          lines: [],
        })
        .expect(201);
      expect(empty.body).toMatchObject({ lines: 0, autoReconciled: 0 });
      await http().delete(`/api/v1/treasury/statements/${empty.body.id}`).set(treasury()).expect(200);
      await http().get(`/api/v1/treasury/statements/${empty.body.id}`).set(treasury()).expect(404);
      await http().delete(`/api/v1/treasury/statements/${empty.body.id}`).set(treasury()).expect(404);
    });
  });

  describe('reports (ventas y margen, inventario, IGV del periodo y mermas)', () => {
    const prisma = () => app.get(PrismaService);
    let managerToken = '';
    let buyerToken = '';
    const manager = () => ({ Authorization: `Bearer ${managerToken}` });
    const today = () => limaDate(new Date());
    const yearAgo = () => {
      const date = new Date(`${today()}T12:00:00Z`);
      date.setUTCDate(date.getUTCDate() - 365);
      return date.toISOString().slice(0, 10);
    };
    const sumOf = <T>(rows: T[], field: keyof T) =>
      rows.reduce((total, row) => total + Number(row[field]), 0);

    beforeAll(async () => {
      const loginAs = async (email: string, password: string) =>
        (await http().post('/api/v1/auth/login').send({ email, password }).expect(200)).body
          .accessToken as string;
      managerToken = await loginAs('gerente@empresa.pe', 'el condor pasa por el valle');
      buyerToken = await loginAs('compras@empresa.pe', 'la llama come pasto en puno');
    });

    it('ventas: los grupos suman los totales y cuentan los pedidos no anulados', async () => {
      const range = `from=${yearAgo()}&to=${today()}`;
      await http()
        .get(`/api/v1/reports/sales?${range}`)
        .set({ Authorization: `Bearer ${buyerToken}` })
        .expect(403);
      const byMonth = await http()
        .get(`/api/v1/reports/sales?${range}&groupBy=month`)
        .set(manager())
        .expect(200);
      const orders = await prisma().salesOrder.count({
        where: {
          status: { notIn: ['draft', 'cancelled'] },
          placedAt: { gte: new Date(`${yearAgo()}T05:00:00Z`) },
        },
      });
      expect(orders).toBeGreaterThan(0);
      expect(byMonth.body).toMatchObject({ from: yearAgo(), to: today(), groupBy: 'month' });
      expect(byMonth.body.totals.orders).toBe(orders);
      for (const field of [
        'totalCents',
        'igvCents',
        'discountCents',
        'costCents',
        'shippedNetCents',
      ] as const) {
        expect(sumOf(byMonth.body.rows, field)).toBe(byMonth.body.totals[field]);
      }
      const totals = byMonth.body.totals;
      expect(totals.netCents).toBe(totals.totalCents - totals.igvCents);
      expect(totals.marginCents).toBe(totals.shippedNetCents - totals.costCents);
      expect(totals.averageOrderCents).toBe(Math.round(totals.orderTotalCents / orders));

      const byProduct = await http()
        .get(`/api/v1/reports/sales?${range}&groupBy=product`)
        .set(manager())
        .expect(200);
      expect(sumOf(byProduct.body.rows, 'totalCents')).toBe(totals.totalCents);
      const totalsInOrder = byProduct.body.rows.map((row: { totalCents: number }) => row.totalCents);
      expect(totalsInOrder).toEqual([...totalsInOrder].sort((a: number, b: number) => b - a));
      const byCategory = await http()
        .get(`/api/v1/reports/sales?${range}&groupBy=category`)
        .set(manager())
        .expect(200);
      expect(sumOf(byCategory.body.rows, 'units')).toBe(totals.units);
      const byDay = await http().get(`/api/v1/reports/sales?groupBy=day`).set(manager()).expect(200);
      expect(byDay.body.from).toBe(`${today().slice(0, 7)}-01`);

      const tooLong = await http()
        .get('/api/v1/reports/sales?from=2024-01-01&to=2025-06-01')
        .set(manager())
        .expect(422);
      expect(tooLong.body.code).toBe('reports.range_too_long');
      await http().get('/api/v1/reports/sales?groupBy=week').set(manager()).expect(422);
    });

    it('valorización: actual por categoría y almacén, a una fecha e inventario sin movimiento', async () => {
      const current = await http().get('/api/v1/reports/inventory-valuation').set(manager()).expect(200);
      const valued = await prisma().stockValuation.aggregate({
        where: { quantity: { gt: 0 } },
        _sum: { totalValueCents: true },
        _count: true,
      });
      expect(current.body).toMatchObject({ date: null, groupBy: 'category' });
      expect(current.body.total).toMatchObject({
        valueCents: Number(valued._sum.totalValueCents),
        skus: valued._count,
      });
      expect(sumOf(current.body.rows, 'valueCents')).toBe(current.body.total.valueCents);

      const byWarehouse = await http()
        .get('/api/v1/reports/inventory-valuation?groupBy=warehouse')
        .set(manager())
        .expect(200);
      expect(byWarehouse.body.rows.length).toBeGreaterThan(0);
      expect(Math.abs(byWarehouse.body.total.valueCents - current.body.total.valueCents)).toBeLessThanOrEqual(
        byWarehouse.body.rows.length * valued._count,
      );
      const asOfToday = await http()
        .get(`/api/v1/reports/inventory-valuation?date=${today()}`)
        .set(manager())
        .expect(200);
      expect(asOfToday.body.total.skus).toBe(valued._count);
      expect(Math.abs(asOfToday.body.total.valueCents - current.body.total.valueCents)).toBeLessThanOrEqual(
        valued._count,
      );
      const before = await http()
        .get('/api/v1/reports/inventory-valuation?date=2020-01-01')
        .set(manager())
        .expect(200);
      expect(before.body).toMatchObject({ rows: [], total: { valueCents: 0, skus: 0 } });
      const warehouseAtDate = await http()
        .get('/api/v1/reports/inventory-valuation?date=2026-01-01&groupBy=warehouse')
        .set(manager())
        .expect(422);
      expect(warehouseAtDate.body.code).toBe('reports.warehouse_needs_current');

      // Todo lo del inventario de prueba entró hoy: nada lleva 30 días sin venderse.
      const dead = await http().get('/api/v1/reports/dead-stock?days=30').set(manager()).expect(200);
      expect(dead.body).toMatchObject({ days: 30, items: [], total: 0, valueCents: 0, page: 1 });
      const invalid = await http().get('/api/v1/reports/dead-stock?days=5').set(manager()).expect(422);
      expect(invalid.body.code).toBe('reports.invalid_days');
    });

    it('IGV del periodo: débito de lo emitido menos crédito de lo registrado', async () => {
      const report = await http().get('/api/v1/reports/igv').set(manager()).expect(200);
      const period = today().slice(0, 7);
      expect(report.body).toMatchObject({ period, from: `${period}-01` });
      const [emitted] = await prisma().$queryRaw<{ igv: bigint | null }[]>`
        SELECT SUM(CASE WHEN doc_type = 'nota_credito' THEN -igv_cents ELSE igv_cents END) AS igv
          FROM invoices WHERE to_char(issue_date, 'YYYY-MM') = ${period} AND status NOT IN ('draft', 'rejected')`;
      const [registered] = await prisma().$queryRaw<{ igv: bigint | null }[]>`
        SELECT SUM(igv_cents) AS igv FROM supplier_invoices
         WHERE tax_period = ${period} AND status NOT IN ('draft', 'cancelled')`;
      const { settlement } = report.body;
      expect(settlement.debitCents).toBe(Number(emitted!.igv ?? 0n));
      expect(settlement.creditCents).toBe(Number(registered!.igv ?? 0n));
      expect(settlement.igvPayableCents - settlement.creditBalanceCents).toBe(
        settlement.debitCents - settlement.creditCents,
      );
      expect(sumOf(report.body.sales, 'igvCents')).toBe(settlement.debitCents);
      const future = await http().get('/api/v1/reports/igv?period=2099-01').set(manager()).expect(422);
      expect(future.body.code).toBe('reports.invalid_period');
    });

    it('mermas y desmedros del año con el límite de 10 UIT', async () => {
      const report = await http().get('/api/v1/reports/losses').set(manager()).expect(200);
      const [losses] = await prisma().$queryRaw<{ value: bigint | null }[]>`
        SELECT SUM(m.total_cost_cents) AS value FROM inventory_documents d
          JOIN stock_movements m ON m.document_id = d.id
         WHERE d.type IN ('shrinkage', 'damage', 'theft', 'internal_consumption')
           AND d.status = 'posted' AND m.direction = 'out'`;
      expect(report.body).toMatchObject({
        year: Number(today().slice(0, 4)),
        totalValueCents: Number(losses!.value ?? 0n),
        desmedroLimitCents: 5_500_000,
        notaryRequired: false,
      });
      expect(report.body.rows.map((row: { kind: string }) => row.kind)).toEqual([
        'shrinkage',
        'damage',
        'theft',
        'internal_consumption',
      ]);
      expect(
        report.body.rows.find((row: { kind: string }) => row.kind === 'shrinkage').documents,
      ).toBeGreaterThan(0);
      await http().get('/api/v1/reports/losses?year=1990').set(manager()).expect(422);
    });
  });

  describe('complaints (gestión interna del Libro de Reclamaciones)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    const COMPLAINT_ID = '0193a1b2-c3d4-7e5f-8a6b-0000000c0001';
    let agentToken = '';
    let agentId = '';
    let caseId = '';
    const agent = () => ({ Authorization: `Bearer ${agentToken}` });

    async function deliver(event: { eventId: string }, status = 200) {
      const raw = JSON.stringify(event);
      const headers = await integrationWebhookHeaders({
        id: event.eventId,
        timestamp: Math.floor(Date.now() / 1000),
        body: raw,
        secret: EVENTS_SECRET,
      });
      return http()
        .post('/api/v1/integration/ecommerce-events')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(status);
    }

    // Fecha de Lima, como el semáforo (con la fecha UTC falla de 19:00 a 24:00 de Lima).
    const dueOn = limaDate(new Date(Date.now() - 2 * 86_400_000));
    const filed = createIntegrationEvent(
      complaintFiledV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000c0101', occurredAt: new Date() },
      {
        complaintId: COMPLAINT_ID,
        code: '2026-000042',
        kind: 'claim',
        consumer: {
          name: 'Rosa Díaz',
          documentType: 'dni',
          documentNumber: '45678912',
          address: 'Av. Lima 123, Lima',
          phone: '987654321',
          email: 'rosa@example.com',
          isMinor: false,
          guardianName: null,
        },
        good: {
          type: 'product',
          description: 'Polo azul talla M',
          amountClaimedCents: 4_990,
          orderNumber: '10077',
          orderId: null,
        },
        detail: 'El polo llegó roto',
        consumerRequest: 'Cambio por uno nuevo',
        responseChannel: 'email',
        filedAt: new Date().toISOString(),
        // Venció hace dos días: aparece en la bandeja de vencidas.
        dueOn,
      },
    );
    const updated = (status: 'in_review' | 'answered' | 'closed', version: number) =>
      createIntegrationEvent(
        complaintUpdatedV1,
        { eventId: `0193a1b2-c3d4-7e5f-8a6b-0000000c020${version}`, occurredAt: new Date() },
        {
          complaintId: COMPLAINT_ID,
          code: '2026-000042',
          status,
          response: status === 'in_review' ? null : 'Le enviamos un polo nuevo',
          respondedAt: status === 'in_review' ? null : new Date().toISOString(),
          closedAt: status === 'closed' ? new Date().toISOString() : null,
          version,
        },
      );

    it('da de alta a quien atiende reclamos (rol customer_service)', async () => {
      const created = await http()
        .post('/api/v1/users')
        .set(admin())
        .send({ email: 'reclamos@empresa.pe', fullName: 'Carla Reclamos', roles: ['customer_service'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'reclamos@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      const changed = await http()
        .post('/api/v1/auth/password')
        .set({ Authorization: `Bearer ${login.body.accessToken}` })
        .send({ currentPassword: created.body.temporaryPassword, newPassword: 'la llama mira el lago azul' })
        .expect(200);
      agentToken = changed.body.accessToken;
      agentId = (await prisma().user.findUniqueOrThrow({ where: { email: 'reclamos@empresa.pe' } })).id;
    });

    it('ComplaintUpdated antes de la hoja pide reintentar; ComplaintFiled la abre una sola vez', async () => {
      await deliver(updated('in_review', 2), 409);
      expect((await deliver(filed)).body.outcome).toBe('applied');
      expect((await deliver(filed)).body.outcome).toBe('duplicate');
      expect((await deliver(updated('in_review', 2))).body.outcome).toBe('applied');

      const list = await http().get('/api/v1/complaints?deadline=overdue').set(agent()).expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [
          {
            code: '2026-000042',
            status: 'in_progress',
            orderNumber: '10077',
            assignee: null,
            actions: 1,
            deadline: { state: 'overdue', daysLeft: -2 },
          },
        ],
      });
      caseId = list.body.items[0].id;
      const dueSoon = await http().get('/api/v1/complaints?deadline=due_soon').set(agent()).expect(200);
      expect(dueSoon.body.total).toBe(0);
      const byDocument = await http().get('/api/v1/complaints?q=45678912').set(agent()).expect(200);
      expect(byDocument.body.total).toBe(1);
      await http()
        .get('/api/v1/complaints')
        .set({ Authorization: `Bearer ${salesToken}` })
        .expect(403);
    });

    it('asigna con la versión vista y registra acciones con autor', async () => {
      await http()
        .post(`/api/v1/complaints/${caseId}/assignment`)
        .set(agent())
        .send({ version: 0, userId: agentId })
        .expect(409);
      // Quien no gestiona reclamos no puede ser responsable.
      const salesUser = await prisma().user.findUniqueOrThrow({ where: { email: 'luis@empresa.pe' } });
      await http()
        .post(`/api/v1/complaints/${caseId}/assignment`)
        .set(agent())
        .send({ version: 1, userId: salesUser.id })
        .expect(422);
      const assigned = await http()
        .post(`/api/v1/complaints/${caseId}/assignment`)
        .set(agent())
        .send({ version: 1, userId: agentId })
        .expect(200);
      expect(assigned.body).toMatchObject({
        version: 2,
        assignee: { userId: agentId, name: 'Carla Reclamos' },
      });

      const contacted = await http()
        .post(`/api/v1/complaints/${caseId}/actions`)
        .set(agent())
        .send({ kind: 'contact', note: 'Llamé a la clienta: acepta el cambio' })
        .expect(201);
      expect(contacted.body.version).toBe(3);
      await http()
        .post(`/api/v1/complaints/${caseId}/actions`)
        .set(agent())
        .send({ kind: 'status', note: 'Inventado' })
        .expect(422);

      const mine = await http().get('/api/v1/complaints?assignee=me').set(agent()).expect(200);
      expect(mine.body.items.map((i: { id: string }) => i.id)).toEqual([caseId]);
      const unassigned = await http().get('/api/v1/complaints?assignee=unassigned').set(agent()).expect(200);
      expect(unassigned.body.total).toBe(0);
    });

    it('proyecta la respuesta y el cierre de la tienda; cerrada no se reasigna; el historial no se edita', async () => {
      expect((await deliver(updated('answered', 3))).body.outcome).toBe('applied');
      expect((await deliver(updated('closed', 5))).body.outcome).toBe('applied');
      expect((await deliver(updated('answered', 3))).body.outcome).toBe('stale');

      const detail = await http().get(`/api/v1/complaints/${caseId}`).set(agent()).expect(200);
      expect(detail.body).toMatchObject({
        status: 'closed',
        sourceVersion: 5,
        response: 'Le enviamos un polo nuevo',
        sheet: { code: '2026-000042', consumer: { documentNumber: '45678912' }, dueOn },
        deadline: { state: 'answered_late', daysLeft: null },
      });
      expect(detail.body.actions.map((a: { kind: string }) => a.kind)).toEqual([
        'status',
        'assignment',
        'contact',
        'status',
        'status',
      ]);
      await http()
        .post(`/api/v1/complaints/${caseId}/assignment`)
        .set(agent())
        .send({ version: detail.body.version, userId: null })
        .expect(409);
      await http().get('/api/v1/complaints/0193a1b2-c3d4-7e5f-8a6b-0000000c9999').set(agent()).expect(404);

      await expect(prisma().complaintAction.deleteMany({ where: { caseId } })).rejects.toThrow();
      expect(await prisma().complaintAction.count({ where: { caseId } })).toBe(5);
    });
  });

  describe('avisos al personal (bandeja y resumen diario, ADR 0005)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    const DIGEST = '/api/v1/internal/staff-alerts/digest';
    const PARKED_ID = '0193a1b2-c3d4-7e5f-8a6b-0000000a1e01';
    let agentToken = '';
    const agent = () => ({ Authorization: `Bearer ${agentToken}` });

    async function deliver(event: { eventId: string }, status = 200) {
      const raw = JSON.stringify(event);
      const headers = await integrationWebhookHeaders({
        id: event.eventId,
        timestamp: Math.floor(Date.now() / 1000),
        body: raw,
        secret: EVENTS_SECRET,
      });
      return http()
        .post('/api/v1/integration/ecommerce-events')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(status);
    }

    const report = (eventId: string, reportedAt: Date) =>
      createIntegrationEvent(
        staffAlertsReportedV1,
        { eventId, occurredAt: reportedAt },
        {
          reportedAt: reportedAt.toISOString(),
          version: reportedAt.getTime(),
          alerts: [
            {
              code: 'returns.pending_approval',
              system: 'ecommerce',
              severity: 'warning',
              permission: 'ecommerce:returns.manage',
              title: '2 devoluciones por aprobar',
              count: 2,
              oldestAt: reportedAt.toISOString(),
              items: [{ id: 'r-1', label: 'Devolución #7 · pedido #10031', at: reportedAt.toISOString() }],
            },
          ],
        },
      );

    afterAll(async () => {
      await prisma().outboxEvent.deleteMany({ where: { id: PARKED_ID } });
    });

    it('prepara una hoja vencida, un evento estacionado y quien atiende reclamos', async () => {
      await deliver(
        createIntegrationEvent(
          complaintFiledV1,
          { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000a1e11', occurredAt: new Date() },
          {
            complaintId: '0193a1b2-c3d4-7e5f-8a6b-0000000a1e12',
            code: '2026-000777',
            kind: 'grievance',
            consumer: {
              name: 'Pedro Avisos',
              documentType: 'dni',
              documentNumber: '41234567',
              address: 'Jr. Cusco 456, Lima',
              phone: null,
              email: 'pedro@example.com',
              isMinor: false,
              guardianName: null,
            },
            good: {
              type: 'service',
              description: 'Atención',
              amountClaimedCents: null,
              orderNumber: null,
              orderId: null,
            },
            detail: 'No me respondieron',
            consumerRequest: 'Respuesta',
            responseChannel: 'email',
            filedAt: new Date().toISOString(),
            dueOn: limaDate(new Date(Date.now() - 3 * 86_400_000)),
          },
        ),
      );
      await prisma().outboxEvent.create({
        data: {
          id: PARKED_ID,
          aggregateType: 'product',
          aggregateId: 'p-avisos',
          eventType: 'ProductUpdated',
          payload: {},
          occurredAt: new Date(Date.now() - 86_400_000),
          attempts: 10,
          lastError: 'HTTP 500',
        },
      });
      const created = await http()
        .post('/api/v1/users')
        .set(admin())
        .send({ email: 'avisos@empresa.pe', fullName: 'Ana Avisos', roles: ['customer_service'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'avisos@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      agentToken = (
        await http()
          .post('/api/v1/auth/password')
          .set({ Authorization: `Bearer ${login.body.accessToken}` })
          .send({ currentPassword: created.body.temporaryPassword, newPassword: 'el sol sale por el este' })
          .expect(200)
      ).body.accessToken;
    });

    it('la bandeja muestra a cada uno lo que puede atender, ordenado por gravedad', async () => {
      const mine = await http().get('/api/v1/staff-alerts').expect(401);
      expect(mine.body.status).toBe(401);
      const own = await http().get('/api/v1/staff-alerts').set(agent()).expect(200);
      expect(own.body.alerts.map((a: { code: string }) => a.code)).toEqual(
        expect.arrayContaining(['complaints.overdue', 'complaints.unassigned']),
      );
      expect(
        own.body.alerts.every((a: { permission: string }) => a.permission === 'erp:complaints.manage'),
      ).toBe(true);
      const overdue = own.body.alerts.find((a: { code: string }) => a.code === 'complaints.overdue');
      expect(overdue.items).toEqual(
        expect.arrayContaining([expect.objectContaining({ label: '2026-000777 · Pedro Avisos' })]),
      );

      // El administrador tiene todos los permisos: corre todas las consultas del ERP.
      const all = await http().get('/api/v1/staff-alerts').set(admin()).expect(200);
      for (const alert of all.body.alerts) expect(staffAlertSchema.safeParse(alert).success).toBe(true);
      const severities = all.body.alerts.map((a: { severity: string }) =>
        ['critical', 'warning', 'info'].indexOf(a.severity),
      );
      expect(severities).toEqual([...severities].sort((a: number, b: number) => a - b));
      expect(
        all.body.alerts.find((a: { code: string }) => a.code === 'integration.outbox_parked'),
      ).toMatchObject({
        severity: 'critical',
        items: expect.arrayContaining([
          expect.objectContaining({ id: PARKED_ID, label: 'ProductUpdated · product p-avisos' }),
        ]),
      });
    });

    it('guarda la foto de avisos de la tienda solo si es más nueva', async () => {
      const now = new Date();
      const first = report('0193a1b2-c3d4-7e5f-8a6b-0000000a1e21', now);
      expect((await deliver(first)).body.outcome).toBe('applied');
      expect((await deliver(first)).body.outcome).toBe('duplicate');
      const older = report('0193a1b2-c3d4-7e5f-8a6b-0000000a1e22', new Date(now.getTime() - 60_000));
      expect((await deliver(older)).body.outcome).toBe('stale');
      const stored = await prisma().staffAlertReport.findUniqueOrThrow({ where: { source: 'ecommerce' } });
      expect(Number(stored.version)).toBe(now.getTime());
    });

    it('el resumen diario manda a cada uno sus avisos del ERP y de la tienda, una vez al día', async () => {
      await http().get(DIGEST).expect(401);
      sentEmails.length = 0;
      const run = await http().get(DIGEST).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);
      expect(run.body).toMatchObject({ date: limaDate(new Date()), storeReport: 'fresh', failed: 0 });
      expect(run.body.sent).toBeGreaterThanOrEqual(2);

      const toAgent = sentEmails.find((m) => m.to === 'avisos@empresa.pe')!;
      expect(toAgent.subject).toMatch(/^Avisos del \d{2}\/\d{2}\/\d{4}: \d+ por atender \(\d+ crític/);
      expect(toAgent.text).toContain('2026-000777 · Pedro Avisos');
      expect(toAgent.text).toContain('2 devoluciones por aprobar (Tienda)');
      expect(toAgent.text).not.toContain('estacionado');
      expect(toAgent.idempotencyKey).toMatch(/^staff-digest:[0-9a-f-]{36}:\d{4}-\d{2}-\d{2}$/);
      expect(toAgent.text).toContain('http://localhost:3003/avisos');

      const adminUser = await prisma().user.findFirstOrThrow({
        where: { roles: { some: { role: { code: 'admin' } } } },
        orderBy: { createdAt: 'asc' },
      });
      const toAdmin = sentEmails.find((m) => m.to === adminUser.email)!;
      expect(toAdmin.text).toContain('evento a la tienda estacionado');

      const digests = await prisma().staffAlertDigest.findMany({ where: { status: 'sent' } });
      expect(digests).toHaveLength(run.body.sent);

      const again = await http().get(DIGEST).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);
      expect(again.body.sent).toBe(0);
    });

    it('sin foto reciente de la tienda, avisa a los administradores y no manda avisos viejos', async () => {
      await prisma().staffAlertReport.update({
        where: { source: 'ecommerce' },
        data: { reportedAt: new Date(Date.now() - 3 * 86_400_000) },
      });
      await prisma().staffAlertDigest.deleteMany({});
      sentEmails.length = 0;
      const run = await http().get(DIGEST).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);
      expect(run.body.storeReport).toBe('stale');
      const toAgent = sentEmails.find((m) => m.to === 'avisos@empresa.pe')!;
      expect(toAgent.text).not.toContain('devoluciones por aprobar');
      expect(
        sentEmails.some((m) => m.text.includes('La tienda no envía su reporte de avisos desde el')),
      ).toBe(true);
      expect(toAgent.text).not.toContain('La tienda no envía');
    });
  });

  describe('files (adaptador Prisma + disco local)', () => {
    const content = new TextEncoder().encode('%PDF-1.7 comprobante');

    describe('adjuntos de documentos (/files, permisos por tipo de dueño)', () => {
      const prisma = () => app.get(PrismaService);
      const admin = () => ({ Authorization: `Bearer ${adminToken}` });
      let buyerToken = '';
      const buyer = () => ({ Authorization: `Bearer ${buyerToken}` });
      let supplierId = '';
      let supplierFileId = '';
      let fiscalFileId = '';
      const pdf = Buffer.from('%PDF-1.7 contrato marco');

      beforeAll(async () => {
        buyerToken = (
          await http()
            .post('/api/v1/auth/login')
            .send({ email: 'compras@empresa.pe', password: 'la llama come pasto en puno' })
            .expect(200)
        ).body.accessToken;
        supplierId = (await prisma().supplier.findFirstOrThrow({ select: { id: true } })).id;
      });

      it('lista los tipos de documento y sus permisos', async () => {
        const res = await http().get('/api/v1/files/owner-types').set(buyer()).expect(200);
        expect(res.body).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'supplier_invoice',
              readPermission: 'erp:payables.read',
              classification: 'fiscal',
            }),
            expect.objectContaining({ type: 'import_job', writePermission: null }),
          ]),
        );
      });

      it('compras adjunta un contrato al proveedor, lo lista y lo descarga como adjunto', async () => {
        const created = await http()
          .post('/api/v1/files')
          .set(buyer())
          .field('ownerType', 'supplier')
          .field('ownerId', supplierId)
          .attach('file', pdf, { filename: 'Contrato marco ñandú.pdf', contentType: 'application/pdf' })
          .expect(201);
        expect(created.body).toMatchObject({
          originalName: 'Contrato marco ñandú.pdf',
          contentType: 'application/pdf',
          sizeBytes: pdf.byteLength,
          classification: 'private',
          ownerType: 'supplier',
          ownerId: supplierId,
          uploadedBy: { name: expect.any(String) },
          retentionUntil: null,
          canDelete: true,
        });
        supplierFileId = created.body.id;

        const list = await http()
          .get(`/api/v1/files?ownerType=supplier&ownerId=${supplierId}`)
          .set(buyer())
          .expect(200);
        expect(list.body.canAttach).toBe(true);
        expect(list.body.items.map((f: { id: string }) => f.id)).toContain(supplierFileId);

        const download = await http()
          .get(`/api/v1/files/${supplierFileId}/content`)
          .set(buyer())
          .buffer(true)
          .parse((res, done) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => done(null, Buffer.concat(chunks)));
          })
          .expect(200);
        expect(Buffer.compare(download.body as Buffer, pdf)).toBe(0);
        expect(download.headers['content-type']).toContain('application/pdf');
        expect(download.headers['content-disposition']).toBe(
          `attachment; filename="Contrato marco _and_.pdf"; filename*=UTF-8''${encodeURIComponent('Contrato marco ñandú.pdf')}`,
        );
        expect(download.headers['cache-control']).toBe('private, no-store');
        expect(download.headers['x-content-type-options']).toBe('nosniff');
      });

      it('el PDF de una factura de proveedor es fiscal, queda en su ficha y no se borra', async () => {
        const invoice = await prisma().supplierInvoice.findFirstOrThrow({ select: { id: true } });
        const created = await http()
          .post('/api/v1/files')
          .set(admin())
          .field('ownerType', 'supplier_invoice')
          .field('ownerId', invoice.id)
          .attach('file', pdf, { filename: 'F001-1.pdf', contentType: 'application/pdf' })
          .expect(201);
        fiscalFileId = created.body.id;
        expect(created.body).toMatchObject({ classification: 'fiscal', canDelete: false });
        expect(Number(created.body.retentionUntil.slice(0, 4))).toBe(new Date().getUTCFullYear() + 10);
        const detail = await http().get(`/api/v1/payables/invoices/${invoice.id}`).set(admin()).expect(200);
        expect(detail.body.files).toEqual(expect.arrayContaining([{ fileId: fiscalFileId, kind: 'pdf' }]));

        const retained = await http().delete(`/api/v1/files/${fiscalFileId}`).set(admin()).expect(422);
        expect(retained.body.code).toBe('file.retention_active');
        // Compras no ve las facturas de proveedor: ni la lista ni el archivo.
        const forbidden = await http()
          .get(`/api/v1/files?ownerType=supplier_invoice&ownerId=${invoice.id}`)
          .set(buyer())
          .expect(403);
        expect(forbidden.body.code).toBe('files.forbidden');
        await http().get(`/api/v1/files/${fiscalFileId}`).set(buyer()).expect(404);
        await http().get(`/api/v1/files/${fiscalFileId}/content`).set(buyer()).expect(404);
        await http().delete(`/api/v1/files/${fiscalFileId}`).set(buyer()).expect(404);
      });

      it('rechaza tipos y documentos desconocidos, archivos no permitidos y lo que genera el sistema', async () => {
        const unknown = await http()
          .post('/api/v1/files')
          .set(admin())
          .field('ownerType', 'payroll')
          .field('ownerId', supplierId)
          .attach('file', pdf, { filename: 'x.pdf', contentType: 'application/pdf' })
          .expect(422);
        expect(unknown.body.code).toBe('request.validation');
        const missing = await http()
          .post('/api/v1/files')
          .set(admin())
          .field('ownerType', 'supplier')
          .field('ownerId', '0193a1b2-c3d4-7e5f-8a6b-0000000000ff')
          .attach('file', pdf, { filename: 'x.pdf', contentType: 'application/pdf' })
          .expect(404);
        expect(missing.body.code).toBe('files.owner_not_found');
        const exe = await http()
          .post('/api/v1/files')
          .set(admin())
          .field('ownerType', 'supplier')
          .field('ownerId', supplierId)
          .attach('file', Buffer.from('MZ'), {
            filename: 'virus.exe',
            contentType: 'application/x-msdownload',
          })
          .expect(422);
        expect(exe.body.code).toBe('file.type_not_allowed');

        const job = await prisma().importJob.findFirstOrThrow({ where: { fileId: { not: null } } });
        const jobFiles = await http()
          .get(`/api/v1/files?ownerType=import_job&ownerId=${job.id}`)
          .set(admin())
          .expect(200);
        expect(jobFiles.body.canAttach).toBe(false);
        expect(jobFiles.body.items.map((f: { id: string }) => f.id)).toContain(job.fileId);
        const system = await http()
          .post('/api/v1/files')
          .set(admin())
          .field('ownerType', 'import_job')
          .field('ownerId', job.id)
          .attach('file', pdf, { filename: 'x.pdf', contentType: 'application/pdf' })
          .expect(403);
        expect(system.body.code).toBe('files.forbidden');
      });

      it('borra el adjunto privado y lo deja en la auditoría', async () => {
        await http().delete(`/api/v1/files/${supplierFileId}`).set(buyer()).expect(204);
        await http().get(`/api/v1/files/${supplierFileId}`).set(buyer()).expect(404);
        await http().delete(`/api/v1/files/${supplierFileId}`).set(buyer()).expect(404);
        const audit = await prisma().auditLog.findFirstOrThrow({
          where: { action: 'files.deleted', entityId: supplierFileId },
        });
        expect(audit.before).toMatchObject({
          originalName: 'Contrato marco ñandú.pdf',
          ownerType: 'supplier',
        });
        await http().get('/api/v1/files/owner-types').expect(401);
      });
    });

    it('sube, lee y elimina un archivo privado', async () => {
      const file = unwrap(
        await app.get(UploadFile).execute({
          originalName: 'Extracto Diciembre.pdf',
          contentType: 'application/pdf',
          content,
          classification: 'private',
          owner: { type: 'bank_statement', id: 'st-1' },
          uploadedBy: { type: 'user', id: '0193a1b2-c3d4-7e5f-8a6b-000000000201' },
        }),
      );
      const row = await app.get(PrismaService).fileObject.findUniqueOrThrow({ where: { id: file.id } });
      expect(row.sha256).toBe(file.sha256);
      expect(Number(row.sizeBytes)).toBe(content.byteLength);

      const read = unwrap(await app.get(GetFileContent).execute(file.id));
      expect(new TextDecoder().decode(read.content)).toBe('%PDF-1.7 comprobante');
      expect(read.file.uploadedBy).toEqual({ type: 'user', id: '0193a1b2-c3d4-7e5f-8a6b-000000000201' });
      expect(read.file.owner).toEqual({ type: 'bank_statement', id: 'st-1' });

      unwrap(await app.get(DeleteFile).execute(file.id));
      const deleted = await app.get(PrismaService).fileObject.findUniqueOrThrow({ where: { id: file.id } });
      expect(deleted.deletedAt).not.toBeNull();
    });

    it('no elimina un comprobante fiscal dentro de su retención', async () => {
      const file = unwrap(
        await app.get(UploadFile).execute({
          originalName: 'B001-1.xml',
          contentType: 'application/xml',
          content,
          classification: 'fiscal',
          uploadedBy: { type: 'system', id: null },
          retentionUntil: new Date('2031-12-31T00:00:00Z'),
        }),
      );
      const read = unwrap(await app.get(GetFileContent).execute(file.id));
      expect(read.file.uploadedBy).toEqual({ type: 'system', id: null });
      expect(read.file.owner).toBeNull();
      const result = await app.get(DeleteFile).execute(file.id);
      expect(result.ok ? null : result.error.code).toBe('file.retention_active');
    });
  });

  describe('retención: purga diaria de datos (doc 17 §3.10)', () => {
    const DAY = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const PURGE = '/api/v1/internal/retention/purge';

    it('borra lo vencido, conserva lo vigente y registra la corrida', async () => {
      const db = app.get(PrismaService);
      const oldPublished = '0193a1b2-c3d4-7e5f-8a6b-0000000ff001';
      const recentPublished = '0193a1b2-c3d4-7e5f-8a6b-0000000ff002';
      const oldPending = '0193a1b2-c3d4-7e5f-8a6b-0000000ff003';
      const outbox = (id: string, publishedAt: Date | null) => ({
        id,
        aggregateType: 'retention_test',
        aggregateId: id,
        eventType: 'RetentionTest',
        payload: { email: 'persona@correo.pe' },
        occurredAt: ago(60),
        publishedAt,
      });
      await db.outboxEvent.createMany({
        data: [outbox(oldPublished, ago(31)), outbox(recentPublished, ago(5)), outbox(oldPending, null)],
      });
      await db.processedEvent.createMany({
        data: [
          { eventId: oldPublished, consumer: 'retention_test', eventType: 'X', processedAt: ago(91) },
          { eventId: recentPublished, consumer: 'retention_test', eventType: 'X', processedAt: ago(10) },
        ],
      });
      await db.userLoginAttempt.createMany({
        data: [
          { email: 'retencion.vieja@empresa.pe', succeeded: false, attemptedAt: ago(366) },
          { email: 'retencion.reciente@empresa.pe', succeeded: false, attemptedAt: ago(30) },
        ],
      });
      const user = await db.user.findFirstOrThrow();
      await db.userRefreshToken.createMany({
        data: [
          { userId: user.id, tokenHash: 'a'.repeat(64), familyId: oldPublished, expiresAt: ago(31) },
          { userId: user.id, tokenHash: 'b'.repeat(64), familyId: recentPublished, expiresAt: ago(1) },
        ],
      });
      await db.idempotencyKey.createMany({
        data: [
          { scope: 'retention_test', key: 'vencida', requestHash: 'c'.repeat(64), expiresAt: ago(1) },
          {
            scope: 'retention_test',
            key: 'vigente',
            requestHash: 'd'.repeat(64),
            expiresAt: new Date(Date.now() + DAY),
          },
        ],
      });

      await http().get(PURGE).expect(401);
      await http().get(PURGE).set('Authorization', 'Bearer otro-token-cualquiera').expect(401);
      const res = await http().get(PURGE).set('Authorization', `Bearer ${CRON_SECRET}`).expect(200);
      expect(res.body).toMatchObject({ complete: true });
      expect(
        Object.fromEntries(
          (res.body.rules as { code: string; affected: number }[]).map((r) => [r.code, r.affected]),
        ),
      ).toMatchObject({
        outbox_published: 1,
        processed_events: 1,
        user_login_attempts: 1,
        user_refresh_tokens: 1,
      });

      const left = await db.outboxEvent.findMany({
        where: { aggregateType: 'retention_test' },
        select: { id: true },
      });
      expect(left.map((e) => e.id).sort()).toEqual([recentPublished, oldPending].sort());
      expect(
        (await db.processedEvent.findMany({ where: { consumer: 'retention_test' } })).map((e) => e.eventId),
      ).toEqual([recentPublished]);
      expect(
        (await db.userLoginAttempt.findMany({ where: { email: { startsWith: 'retencion.' } } })).map(
          (a) => a.email,
        ),
      ).toEqual(['retencion.reciente@empresa.pe']);
      expect(
        (
          await db.userRefreshToken.findMany({
            where: { userId: user.id, familyId: { in: [oldPublished, recentPublished] } },
          })
        ).map((t) => t.familyId),
      ).toEqual([recentPublished]);
      expect(
        (await db.idempotencyKey.findMany({ where: { scope: 'retention_test' } })).map((k) => k.key),
      ).toEqual(['vigente']);

      const audit = await db.auditLog.findFirstOrThrow({
        where: { action: 'retention.purge', entityId: res.body.id },
      });
      expect(audit).toMatchObject({ actorType: 'system', entityType: 'retention_run' });
      expect(audit.after).toMatchObject({ affected: res.body.affected, complete: true });
    });
  });

  describe('contabilidad fase A (asientos automáticos, extornos, cierre y exportación)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    let accountantToken = '';
    let buyerToken = '';
    const accountant = () => ({ Authorization: `Bearer ${accountantToken}` });
    const currentPeriod = () => limaDate(new Date()).slice(0, 7);
    type Line = { accountCode: string; debitCents: number; creditCents: number };
    const sum = (lines: Line[], side: 'debitCents' | 'creditCents') =>
      lines.reduce((total, line) => total + line[side], 0);
    const ruleBody = (rule: Record<string, unknown>) => ({
      code: rule.code,
      name: rule.name,
      eventType: rule.eventType,
      conditions: rule.conditions,
      journalCode: rule.journalCode,
      descriptionTemplate: rule.descriptionTemplate,
      priority: rule.priority,
      isActive: rule.isActive,
      validFrom: rule.validFrom,
      lines: (rule.lines as Record<string, unknown>[]).map(({ lineNumber: _n, ...line }) => ({
        ...line,
        accountCode: line.accountCode ?? undefined,
        determinationKey: line.determinationKey ?? undefined,
        conditions: line.conditions ?? undefined,
      })),
    });

    beforeAll(async () => {
      const created = await http()
        .post('/api/v1/users')
        .set(admin())
        .send({ email: 'contador@empresa.pe', fullName: 'Ciro Contador', roles: ['accountant'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: 'contador@empresa.pe', password: created.body.temporaryPassword })
        .expect(200);
      accountantToken = (
        await http()
          .post('/api/v1/auth/password')
          .set({ Authorization: `Bearer ${login.body.accessToken}` })
          .send({ currentPassword: created.body.temporaryPassword, newPassword: 'el sol sale por el este' })
          .expect(200)
      ).body.accessToken;
      buyerToken = (
        await http()
          .post('/api/v1/auth/login')
          .send({ email: 'compras@empresa.pe', password: 'la llama come pasto en puno' })
          .expect(200)
      ).body.accessToken;
    });

    it('sin la regla de la salida por venta, esas salidas quedan pendientes con el motivo', async () => {
      await http()
        .get('/api/v1/accounting/entries')
        .set({ Authorization: `Bearer ${buyerToken}` })
        .expect(403);
      const events = await http().get('/api/v1/accounting/event-types').set(accountant()).expect(200);
      expect(events.body.map((e: { eventType: string }) => e.eventType)).toContain('inventory.document');
      const rules = await http()
        .get('/api/v1/accounting/posting-rules?eventType=inventory.document')
        .set(accountant())
        .expect(200);
      const shipment = rules.body.find((r: { code: string }) => r.code === 'inventory-sale-shipment');
      expect(shipment).toMatchObject({ journalCode: 'INV', conditions: { documentType: 'sale_shipment' } });
      await http()
        .put(`/api/v1/accounting/posting-rules/${shipment.id}`)
        .set(accountant())
        .send({ ...ruleBody(shipment), isActive: false })
        .expect(200);

      const run = await http().post('/api/v1/accounting/generation').set(accountant()).expect(200);
      expect(run.body.posted).toBeGreaterThan(0);
      const shipments = await prisma().inventoryDocument.count({
        where: { type: 'sale_shipment', status: 'posted' },
      });
      expect(shipments).toBeGreaterThan(0);
      const pending = await http().get('/api/v1/accounting/pending').set(accountant()).expect(200);
      const missing = pending.body.issues.filter(
        (i: { sourceType: string; code: string }) =>
          i.sourceType === 'inventory_document' && i.code === 'accounting.rule_missing',
      );
      expect(missing).toHaveLength(shipments);
      expect(missing[0].message).toContain('sale_shipment');
      const alerts = await http().get('/api/v1/staff-alerts').set(accountant()).expect(200);
      expect(alerts.body.alerts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'accounting.posting_issues',
            count: shipments,
            severity: 'warning',
          }),
        ]),
      );

      // Reactivada, la siguiente corrida las contabiliza y limpia los pendientes.
      await http()
        .put(`/api/v1/accounting/posting-rules/${shipment.id}`)
        .set(accountant())
        .send(ruleBody(shipment))
        .expect(200);
      const again = await http().post('/api/v1/accounting/generation').set(accountant()).expect(200);
      expect(again.body.posted).toBe(shipments);
      const after = await http().get('/api/v1/accounting/pending').set(accountant()).expect(200);
      expect(after.body.issues.filter((i: { code: string }) => i.code === 'accounting.rule_missing')).toEqual(
        [],
      );
      // Idempotente: nada nuevo que contabilizar.
      expect(
        (await http().post('/api/v1/accounting/generation').set(accountant()).expect(200)).body,
      ).toMatchObject({
        posted: 0,
        reversed: 0,
      });
    });

    it('cada documento contabilizado tiene un solo asiento automático que cuadra', async () => {
      const invoice = await prisma().invoice.findFirstOrThrow({
        where: { docType: 'boleta', status: { in: ['accepted', 'observed', 'voided'] } },
        orderBy: { createdAt: 'asc' },
      });
      const list = await http()
        .get(`/api/v1/accounting/entries?sourceType=invoice&sourceId=${invoice.id}`)
        .set(accountant())
        .expect(200);
      expect(list.body).toMatchObject({ total: 1, page: 1 });
      const detail = await http()
        .get(`/api/v1/accounting/entries/${list.body.items[0].id}`)
        .set(accountant())
        .expect(200);
      expect(detail.body).toMatchObject({
        journalCode: 'VEN',
        status: 'posted',
        isAutomatic: true,
        rule: { code: 'sales-invoice' },
        totalCents: Number(invoice.totalCents),
      });
      expect(detail.body.cuo).toMatch(/^VEN\d{6}$/);
      expect(detail.body.description).toBe(
        `Venta ${invoice.series}-${invoice.number} · ${invoice.customerName}`,
      );
      const lines: (Line & { thirdParty: unknown })[] = detail.body.lines;
      expect(lines[0]).toMatchObject({ accountCode: '16821', debitCents: Number(invoice.totalCents) });
      expect(lines[0]!.thirdParty).toMatchObject({ docType: '1', docNumber: invoice.customerDocNumber });
      expect(lines.find((l) => l.accountCode === '40111')?.creditCents).toBe(Number(invoice.igvCents));
      expect(sum(lines, 'debitCents')).toBe(sum(lines, 'creditCents'));

      const unbalanced = await prisma().$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM journal_entries e
         WHERE e.status = 'posted' AND e.total_debit_cents <> e.total_credit_cents`;
      expect(Number(unbalanced[0]!.n)).toBe(0);
      const repeated = await prisma().$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM (
          SELECT source_type, source_id FROM journal_entries
           WHERE is_automatic AND reversal_of_id IS NULL AND status = 'posted'
           GROUP BY 1, 2 HAVING COUNT(*) > 1) x`;
      expect(Number(repeated[0]!.n)).toBe(0);

      const cost = await prisma().journalEntry.findFirstOrThrow({
        where: { sourceType: 'inventory_document', postingRule: { code: 'inventory-sale-shipment' } },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      expect(cost.lines.map((l) => [l.accountCode, l.debitCents > 0n ? 'D' : 'H'])).toEqual([
        ['6911', 'D'],
        ['2011', 'H'],
      ]);
      await http().get('/api/v1/accounting/entries/no-es-un-id').set(accountant()).expect(404);
    });

    it('un extorno manual invierte el asiento y la siguiente corrida vuelve a contabilizar el documento', async () => {
      const original = await prisma().journalEntry.findFirstOrThrow({
        where: {
          sourceType: 'inventory_document',
          status: 'posted',
          isAutomatic: true,
          postingRule: { code: 'inventory-sale-shipment' },
        },
        include: { lines: true },
      });
      await http()
        .post(`/api/v1/accounting/entries/${original.id}/reversal`)
        .set(accountant())
        .send({ reason: 'x' })
        .expect(422);
      const reversal = await http()
        .post(`/api/v1/accounting/entries/${original.id}/reversal`)
        .set(accountant())
        .send({ reason: 'Costo con la regla equivocada' })
        .expect(201);
      expect(reversal.body.cuo).toMatch(/^INV\d{6}$/);
      expect(reversal.body.cuo).not.toBe(original.cuo);
      const reversed = await http()
        .get(`/api/v1/accounting/entries/${reversal.body.id}`)
        .set(accountant())
        .expect(200);
      expect(reversed.body).toMatchObject({
        reversalOfId: original.id,
        description: `Extorno de ${original.cuo}: Costo con la regla equivocada`,
        postedBy: 'Ciro Contador',
      });
      const debitOf = (code: string) => original.lines.find((l) => l.accountCode === code)!.debitCents;
      expect(reversed.body.lines.find((l: Line) => l.accountCode === '2011').debitCents).toBe(
        Number(original.lines.find((l) => l.accountCode === '2011')!.creditCents),
      );
      expect(debitOf('6911')).toBeGreaterThan(0n);

      const again = await http()
        .post(`/api/v1/accounting/entries/${original.id}/reversal`)
        .set(accountant())
        .send({ reason: 'Otra vez' })
        .expect(409);
      expect(again.body.code).toBe('accounting.entry_already_reversed');
      const ofReversal = await http()
        .post(`/api/v1/accounting/entries/${reversal.body.id}/reversal`)
        .set(accountant())
        .send({ reason: 'Extornar el extorno' })
        .expect(422);
      expect(ofReversal.body.code).toBe('accounting.entry_is_reversal');

      const run = await http().post('/api/v1/accounting/generation').set(accountant()).expect(200);
      expect(run.body.posted).toBe(1);
      const entries = await http()
        .get(`/api/v1/accounting/entries?sourceType=inventory_document&sourceId=${original.sourceId}`)
        .set(accountant())
        .expect(200);
      expect(entries.body.items.map((e: { status: string }) => e.status).sort()).toEqual([
        'posted',
        'posted',
        'reversed',
      ]);
    });

    it('el plan de cuentas, las reglas y las determinaciones son configuración validada', async () => {
      const created = await http()
        .post('/api/v1/accounting/accounts')
        .set(accountant())
        .send({ code: '6392', name: 'Seguros', parentCode: '639' })
        .expect(201);
      expect(created.body).toMatchObject({
        code: '6392',
        level: 3,
        element: 6,
        nature: 'debit',
        isPostable: true,
      });
      await http()
        .post('/api/v1/accounting/accounts')
        .set(accountant())
        .send({ code: '6392', name: 'Seguros', parentCode: '639' })
        .expect(409);
      const withEntries = await http()
        .post('/api/v1/accounting/accounts')
        .set(accountant())
        .send({ code: '20111', name: 'Mercaderías Lima', parentCode: '2011' })
        .expect(422);
      expect(withEntries.body.code).toBe('accounting.parent_has_entries');
      await http()
        .put('/api/v1/accounting/accounts/6392')
        .set(accountant())
        .send({ name: 'Seguros generales', isActive: true })
        .expect(200);
      const accounts = await http()
        .get('/api/v1/accounting/accounts?q=639&postable=true')
        .set(accountant())
        .expect(200);
      expect(accounts.body.items.map((a: { code: string }) => a.code)).toEqual(['6391', '6392', '6399']);
      expect(
        (await http().get('/api/v1/accounting/accounts?q=2011').set(accountant()).expect(200)).body.items[0],
      ).toMatchObject({ code: '2011', hasEntries: true });

      const rule = {
        code: 'bank-concepts-insurance',
        name: 'Prueba',
        eventType: 'bank.concepts',
        journalCode: 'CAJ',
        validFrom: '2027-01-01',
        lines: [
          { side: 'debit', accountCode: '6392', amountSource: 'items.amountCents' },
          { side: 'credit', determinationKey: 'bank', amountSource: 'items.amountCents' },
        ],
      };
      const header = await http()
        .post('/api/v1/accounting/posting-rules')
        .set(accountant())
        .send(rule)
        .expect(201);
      await http().post('/api/v1/accounting/posting-rules').set(accountant()).send(rule).expect(409);
      const immutable = await http()
        .put(`/api/v1/accounting/posting-rules/${header.body.id}`)
        .set(accountant())
        .send({ ...rule, eventType: 'detraction.deposited' })
        .expect(422);
      expect(immutable.body.code).toBe('accounting.rule_immutable');
      const header63 = await http()
        .post('/api/v1/accounting/posting-rules')
        .set(accountant())
        .send({
          ...rule,
          code: 'bank-concepts-header',
          lines: [{ ...rule.lines[0], accountCode: '63' }, rule.lines[1]],
        })
        .expect(422);
      expect(header63.body.code).toBe('accounting.invalid_rule');
      await http()
        .post('/api/v1/accounting/posting-rules')
        .set({ Authorization: `Bearer ${buyerToken}` })
        .send(rule)
        .expect(403);

      const determination = await http()
        .post('/api/v1/accounting/account-determinations')
        .set(accountant())
        .send({
          key: 'bank_concept',
          dimensions: { matchType: 'insurance' },
          accountCode: '6392',
          validFrom: '2027-01-01',
        })
        .expect(201);
      await http()
        .put(`/api/v1/accounting/account-determinations/${determination.body.id}`)
        .set(accountant())
        .send({
          key: 'bank_concept',
          dimensions: { matchType: 'insurance' },
          accountCode: '63',
          validFrom: '2027-01-01',
        })
        .expect(422);
      const determinations = await http()
        .get('/api/v1/accounting/account-determinations?key=bank_concept')
        .set(accountant())
        .expect(200);
      expect(determinations.body.map((d: { accountCode: string }) => d.accountCode)).toEqual(
        expect.arrayContaining(['6391', '6412', '6392']),
      );
      const audit = await prisma().auditLog.count({ where: { action: { startsWith: 'accounting.' } } });
      expect(audit).toBeGreaterThanOrEqual(5);
    });

    it('consultas con filtros, valores opcionales y lo que no existe', async () => {
      const get = (url: string, status = 200) => http().get(url).set(accountant()).expect(status);
      const all = await get('/api/v1/accounting/entries');
      expect(all.body.total).toBeGreaterThan(0);
      const sale = all.body.items.find((e: { journalCode: string }) => e.journalCode === 'VEN');
      const period = sale.date.slice(0, 7);
      const filtered = await get(
        `/api/v1/accounting/entries?period=${period}&journalCode=VEN&accountCode=16821&q=${sale.cuo}`,
      );
      expect(filtered.body.items.map((e: { id: string }) => e.id)).toEqual([sale.id]);
      expect((await get(`/api/v1/accounting/entries?year=${period.slice(0, 4)}`)).body.total).toBeGreaterThan(
        0,
      );
      await get('/api/v1/accounting/entries?period=2026-00', 422);

      const grouping = await get('/api/v1/accounting/accounts?postable=false&pageSize=100');
      expect(grouping.body.items.every((a: { isPostable: boolean }) => !a.isPostable)).toBe(true);
      expect((await get('/api/v1/accounting/accounts')).body.total).toBeGreaterThan(grouping.body.total);
      expect((await get('/api/v1/accounting/posting-rules')).body.length).toBeGreaterThanOrEqual(12);
      expect((await get('/api/v1/accounting/account-determinations')).body.length).toBeGreaterThan(5);
      expect((await get('/api/v1/accounting/periods?year=2031')).body).toEqual([]);
      const noPeriod = await http()
        .post('/api/v1/accounting/periods/2025-03/close')
        .set(accountant())
        .send({})
        .expect(404);
      expect(noPeriod.body.code).toBe('accounting.period_not_found');

      const missing = '0193a1b2-c3d4-7e5f-8a6b-00000000dead';
      expect((await get(`/api/v1/accounting/entries/${missing}`, 404)).body.code).toBe(
        'accounting.entry_not_found',
      );
      await http()
        .post(`/api/v1/accounting/entries/${missing}/reversal`)
        .set(accountant())
        .send({ reason: 'No existe' })
        .expect(404);
      await http()
        .put('/api/v1/accounting/accounts/99999')
        .set(accountant())
        .send({ name: 'Nada', isActive: true })
        .expect(404);
      const rule = {
        code: 'bank-concepts-usd',
        name: 'Conceptos en dólares',
        eventType: 'bank.concepts',
        conditions: { currency: 'USD' },
        journalCode: 'CAJ',
        validFrom: '2027-01-01',
        validTo: '2027-12-31',
        lines: [
          {
            side: 'debit',
            determinationKey: 'bank_concept',
            amountSource: 'items.amountCents',
            conditions: { currency: 'USD' },
            withCostCenter: true,
          },
          { side: 'credit', determinationKey: 'bank', amountSource: 'items.amountCents', withParty: true },
        ],
      };
      await http()
        .put(`/api/v1/accounting/posting-rules/${missing}`)
        .set(accountant())
        .send(rule)
        .expect(404);
      const created = await http()
        .post('/api/v1/accounting/posting-rules')
        .set(accountant())
        .send(rule)
        .expect(201);
      const saved = (await get('/api/v1/accounting/posting-rules?eventType=bank.concepts')).body.find(
        (r: { id: string }) => r.id === created.body.id,
      );
      expect(saved).toMatchObject({
        conditions: { currency: 'USD' },
        validTo: '2027-12-31',
        lines: [
          { lineNumber: 1, conditions: { currency: 'USD' }, withCostCenter: true, withParty: false },
          { lineNumber: 2, conditions: null, withCostCenter: false, withParty: true },
        ],
      });
      const determination = {
        key: 'bank',
        accountCode: '1041',
        validFrom: '2027-01-01',
        validTo: '2027-06-30',
      };
      await http()
        .put(`/api/v1/accounting/account-determinations/${missing}`)
        .set(accountant())
        .send(determination)
        .expect(404);
      const madeDetermination = await http()
        .post('/api/v1/accounting/account-determinations')
        .set(accountant())
        .send({ ...determination, priority: -1 })
        .expect(201);
      expect(
        (await get('/api/v1/accounting/account-determinations?key=bank')).body.find(
          (d: { id: string }) => d.id === madeDetermination.body.id,
        ),
      ).toMatchObject({ dimensions: {}, validTo: '2027-06-30', priority: -1 });
    });

    it('el mes se cierra sin pendientes, bloquea asientos y solo admin lo reabre con motivo', async () => {
      const notOver = await http()
        .post(`/api/v1/accounting/periods/${currentPeriod()}/close`)
        .set(accountant())
        .send({})
        .expect(422);
      expect(notOver.body.code).toBe('accounting.period_not_over');
      await http().post('/api/v1/accounting/periods/2026-13/close').set(accountant()).send({}).expect(422);

      // Un mes ya terminado sin nada pendiente (el ejercicio 2026 viene en la semilla).
      const year = 2026;
      let month = 0;
      for (let m = 1; m <= 12 && `${year}-${String(m).padStart(2, '0')}` < currentPeriod(); m += 1) {
        const pending = await http()
          .get(`/api/v1/accounting/pending?period=${year}-${String(m).padStart(2, '0')}`)
          .set(accountant())
          .expect(200);
        if (pending.body.issues.length === 0 && pending.body.waiting.length === 0) {
          month = m;
          break;
        }
      }
      expect(month).toBeGreaterThan(0);
      const period = `${year}-${String(month).padStart(2, '0')}`;
      expect(
        (
          await http()
            .post(`/api/v1/accounting/periods/${period}/close`)
            .set(accountant())
            .send({ notes: 'Revisado con el contador' })
            .expect(200)
        ).body,
      ).toEqual({ period });
      const twice = await http()
        .post(`/api/v1/accounting/periods/${period}/close`)
        .set(accountant())
        .send({})
        .expect(409);
      expect(twice.body.code).toBe('accounting.period_closed');
      const periods = await http()
        .get(`/api/v1/accounting/periods?year=${year}`)
        .set(accountant())
        .expect(200);
      expect(periods.body.find((p: { month: number }) => p.month === month)).toMatchObject({
        status: 'closed',
        closedBy: 'Ciro Contador',
      });

      await http()
        .post(`/api/v1/accounting/periods/${period}/reopen`)
        .set(accountant())
        .send({ reason: 'Factura tardía' })
        .expect(403);
      const noReason = await http()
        .post(`/api/v1/accounting/periods/${period}/reopen`)
        .set(admin())
        .send({ reason: ' ' })
        .expect(422);
      expect(noReason.body.code).toBe('accounting.reason_required');
      await http()
        .post(`/api/v1/accounting/periods/${period}/reopen`)
        .set(admin())
        .send({ reason: 'Factura tardía del proveedor' })
        .expect(200);
      const audit = await prisma().auditLog.findFirstOrThrow({
        where: { action: 'accounting.period_reopened' },
        orderBy: { occurredAt: 'desc' },
      });
      expect(audit.after).toMatchObject({ period, reason: 'Factura tardía del proveedor' });
    });

    const manualLine = (accountCode: string, debitCents: number, creditCents: number, extra = {}) => ({
      accountCode,
      debitCents,
      creditCents,
      ...extra,
    });
    const approve = async (entry: { approvalRequestId: string }) => {
      const request = await http()
        .get(`/api/v1/approvals/requests/${entry.approvalRequestId}`)
        .set(admin())
        .expect(200);
      return http()
        .post(`/api/v1/approvals/requests/${entry.approvalRequestId}/approve`)
        .set(admin())
        .send({ version: request.body.version, comment: 'Revisado' });
    };
    const manualOf = async (id: string) =>
      (await http().get(`/api/v1/accounting/manual-entries/${id}`).set(accountant()).expect(200)).body;
    async function settled(id: string, done: (entry: { status: string }) => boolean) {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const entry = await manualOf(id);
        if (done(entry)) return entry;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return manualOf(id);
    }

    it('un asiento manual lo aprueba otra persona y recién entonces se contabiliza', async () => {
      const invalid = await http()
        .post('/api/v1/accounting/manual-entries')
        .set(accountant())
        .send({
          kind: 'manual',
          date: '2026-11-30',
          description: 'Provisión que no cuadra',
          lines: [manualLine('6211', 1000, 0), manualLine('4111', 0, 900)],
        })
        .expect(422);
      expect(invalid.body).toMatchObject({
        code: 'accounting.invalid_manual_entry',
        details: { debitCents: 1000, creditCents: 900 },
      });
      await http()
        .post('/api/v1/accounting/manual-entries')
        .set({ Authorization: `Bearer ${buyerToken}` })
        .send({})
        .expect(403);

      const created = await http()
        .post('/api/v1/accounting/manual-entries')
        .set(accountant())
        .send({
          kind: 'manual',
          date: '2026-11-30',
          description: 'Saldo en dólares por regularizar',
          lines: [
            manualLine('1041', 37000, 0, {
              currency: 'USD',
              foreignAmountCents: 10000,
              exchangeRate: '3.70',
            }),
            manualLine('5911', 0, 37000, { description: 'Contrapartida' }),
          ],
        })
        .expect(201);
      expect(created.body).toMatchObject({
        code: expect.stringMatching(/^AM-\d{6}$/),
        status: 'draft',
        journalCode: 'GEN',
        totalCents: 37000,
        createdByName: 'Ciro Contador',
        version: 0,
      });
      const id = created.body.id as string;
      const edited = await http()
        .put(`/api/v1/accounting/manual-entries/${id}`)
        .set(accountant())
        .send({
          version: 0,
          kind: 'manual',
          date: '2026-11-30',
          description: 'Saldo en dólares del banco por regularizar',
          lines: created.body.lines,
        })
        .expect(200);
      expect(edited.body).toMatchObject({
        version: 1,
        description: 'Saldo en dólares del banco por regularizar',
      });
      const stale = await http()
        .post(`/api/v1/accounting/manual-entries/${id}/submit`)
        .set(accountant())
        .send({ version: 0 })
        .expect(409);
      expect(stale.body.code).toBe('accounting.version_mismatch');

      const submitted = await http()
        .post(`/api/v1/accounting/manual-entries/${id}/submit`)
        .set(accountant())
        .send({ version: 1 })
        .expect(200);
      expect(submitted.body).toMatchObject({
        status: 'pending_approval',
        approvalRequestId: expect.any(String),
      });
      // Quien registra no aprueba (el contador ni siquiera decide aprobaciones).
      await http()
        .post(`/api/v1/approvals/requests/${submitted.body.approvalRequestId}/approve`)
        .set(accountant())
        .send({ version: 0 })
        .expect(403);
      const notDraft = await http()
        .put(`/api/v1/accounting/manual-entries/${id}`)
        .set(accountant())
        .send({
          version: 2,
          kind: 'manual',
          date: '2026-11-30',
          description: 'Otro cambio',
          lines: created.body.lines,
        })
        .expect(409);
      expect(notDraft.body.code).toBe('accounting.manual_entry_not_draft');
      const notCancellable = await http()
        .post(`/api/v1/accounting/manual-entries/${id}/cancel`)
        .set(accountant())
        .send({ version: 2, reason: 'Ya no va' })
        .expect(409);
      expect(notCancellable.body.code).toBe('accounting.manual_entry_not_cancellable');

      expect((await approve(submitted.body)).status).toBe(200);
      const posted = await settled(id, (entry) => entry.status === 'posted');
      expect(posted).toMatchObject({ status: 'posted', cuo: expect.stringMatching(/^GEN\d{6}$/) });
      const journal = await prisma().journalEntry.findUniqueOrThrow({
        where: { id: posted.journalEntryId },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      expect(journal).toMatchObject({
        status: 'posted',
        isAutomatic: false,
        sourceType: 'manual_journal_entry',
        sourceId: id,
        totalDebitCents: 37000n,
      });
      expect(journal.lines[0]).toMatchObject({ currency: 'USD', foreignAmountCents: 10000n });
      const users = await prisma().user.findMany({
        where: { email: { in: ['contador@empresa.pe'] } },
        select: { id: true },
      });
      expect(journal.createdByUserId).toBe(users[0]!.id);
      expect(journal.postedByUserId).not.toBe(users[0]!.id);
      const again = await http()
        .post(`/api/v1/accounting/manual-entries/${id}/post`)
        .set(accountant())
        .send({ version: posted.version })
        .expect(409);
      expect(again.body.code).toBe('accounting.manual_entry_posted');

      // Quien lo registra no lo aprueba aunque tenga el permiso de decidir.
      const own = await http()
        .post('/api/v1/accounting/manual-entries')
        .set(admin())
        .send({
          kind: 'manual',
          date: '2026-11-30',
          description: 'Ajuste del administrador',
          lines: [manualLine('6211', 100, 0), manualLine('4111', 0, 100)],
        })
        .expect(201);
      const ownSubmitted = await http()
        .post(`/api/v1/accounting/manual-entries/${own.body.id}/submit`)
        .set(admin())
        .send({ version: 0 })
        .expect(200);
      const ownDecision = await approve(ownSubmitted.body);
      expect(ownDecision.status).toBe(403);
      expect(ownDecision.body.code).toBe('approvals.own_request');
      const request = await http()
        .get(`/api/v1/approvals/requests/${ownSubmitted.body.approvalRequestId}`)
        .set(admin())
        .expect(200);
      await http()
        .post(`/api/v1/approvals/requests/${ownSubmitted.body.approvalRequestId}/cancel`)
        .set(admin())
        .send({ version: request.body.version, reason: 'Lo registra el contador' })
        .expect(200);
      const back = await settled(own.body.id, (entry) => entry.status === 'draft');
      expect(back).toMatchObject({ status: 'draft', statusReason: 'Solicitud retirada' });
      const cancelled = await http()
        .post(`/api/v1/accounting/manual-entries/${own.body.id}/cancel`)
        .set(admin())
        .send({ version: back.version, reason: 'Lo registra el contador' })
        .expect(200);
      expect(cancelled.body).toMatchObject({ status: 'cancelled', statusReason: 'Lo registra el contador' });

      const list = await http()
        .get('/api/v1/accounting/manual-entries?status=posted&kind=manual')
        .set(accountant())
        .expect(200);
      expect(list.body.items.map((e: { id: string }) => e.id)).toContain(id);
      await http().get('/api/v1/accounting/manual-entries/no-es-uuid').set(accountant()).expect(404);
    });

    it('el resumen de planilla y los saldos de apertura se importan desde la plantilla CSV', async () => {
      const template = await http()
        .get('/api/v1/accounting/manual-entries/template')
        .set(accountant())
        .expect(200);
      expect(template.text.startsWith('\uFEFFcuenta,debe,haber')).toBe(true);
      const payroll = [
        'cuenta;debe;haber;centro_costo;glosa',
        '6211;12.000,00;;ADM;Sueldos de noviembre',
        '6271;1.080,00;;ADM;ESSALUD',
        '4031;;1.080,00;;ESSALUD por pagar',
        '4171;;1.560,00;;AFP y ONP',
        '4111;;10.440,00;;Neto por pagar',
      ].join('\r\n');
      const imported = await http()
        .post('/api/v1/accounting/manual-entries/import')
        .set(accountant())
        .field('kind', 'payroll')
        .field('date', '2026-11-30')
        .field('description', 'Planilla de noviembre')
        .attach('file', Buffer.from(payroll, 'utf8'), { filename: 'planilla.csv', contentType: 'text/csv' })
        .expect(201);
      expect(imported.body).toMatchObject({ kind: 'payroll', status: 'draft', totalCents: 1_308_000 });
      expect(imported.body.lines).toHaveLength(5);
      expect(imported.body.lines[0].costCenterId).toEqual(expect.any(String));
      const badRows = await http()
        .post('/api/v1/accounting/manual-entries/import')
        .set(accountant())
        .field('kind', 'payroll')
        .field('date', '2026-11-30')
        .field('description', 'Planilla con errores')
        .attach('file', Buffer.from('cuenta,debe,centro_costo\r\n6211,abc,NOPE\r\n', 'utf8'), 'planilla.csv')
        .expect(422);
      expect(badRows.body.details.rows).toHaveLength(2);

      // Rechazada vuelve a borrador con el motivo; se corrige y se vuelve a enviar.
      const sent = await http()
        .post(`/api/v1/accounting/manual-entries/${imported.body.id}/submit`)
        .set(accountant())
        .send({ version: 0 })
        .expect(200);
      const request = await http()
        .get(`/api/v1/approvals/requests/${sent.body.approvalRequestId}`)
        .set(admin())
        .expect(200);
      expect(request.body).toMatchObject({ documentType: 'manual_journal_entry', amountCents: 1_308_000 });
      await http()
        .post(`/api/v1/approvals/requests/${sent.body.approvalRequestId}/reject`)
        .set(admin())
        .send({ version: request.body.version, comment: 'Falta la renta de quinta' })
        .expect(200);
      const rejected = await settled(imported.body.id, (entry) => entry.status === 'draft');
      expect(rejected.statusReason).toBe('Rechazado: Falta la renta de quinta');
      const resent = await http()
        .post(`/api/v1/accounting/manual-entries/${imported.body.id}/submit`)
        .set(accountant())
        .send({ version: rejected.version })
        .expect(200);
      expect((await approve(resent.body)).status).toBe(200);
      expect((await settled(imported.body.id, (entry) => entry.status === 'posted')).cuo).toMatch(/^GEN/);

      const opening = await http()
        .post('/api/v1/accounting/manual-entries/import')
        .set(accountant())
        .field('kind', 'opening')
        .field('date', '2026-03-15')
        .field('description', 'Saldos de apertura del ejercicio')
        .attach(
          'file',
          Buffer.from('cuenta,debe,haber\r\n1041,5000.00,\r\n5911,,5000.00\r\n', 'utf8'),
          'apertura.csv',
        )
        .expect(201);
      expect(opening.body).toMatchObject({ kind: 'opening', journalCode: 'APE', date: '2026-01-01' });
      const openingSent = await http()
        .post(`/api/v1/accounting/manual-entries/${opening.body.id}/submit`)
        .set(accountant())
        .send({ version: 0 })
        .expect(200);
      expect((await approve(openingSent.body)).status).toBe(200);
      const openingPosted = await settled(opening.body.id, (entry) => entry.status === 'posted');
      expect(openingPosted.cuo).toMatch(/^APE/);
      const entry = await prisma().journalEntry.findUniqueOrThrow({
        where: { id: openingPosted.journalEntryId },
        include: { period: true },
      });
      expect(entry.period).toMatchObject({ fiscalYear: 2026, month: 0 });
    });

    it('la diferencia de cambio lleva los saldos en dólares al tipo de cierre y la lista de cierre lo controla', async () => {
      await prisma().exchangeRate.upsert({
        where: {
          date_currency_source: { date: new Date('2026-11-30T00:00:00Z'), currency: 'USD', source: 'sbs' },
        },
        create: {
          date: new Date('2026-11-30T00:00:00Z'),
          currency: 'USD',
          source: 'sbs',
          buy: '3.800000',
          sell: '3.820000',
        },
        update: { buy: '3.800000', sell: '3.820000' },
      });
      const before = await http()
        .get('/api/v1/accounting/periods/2026-11/checklist')
        .set(accountant())
        .expect(200);
      expect(before.body.items.map((item: { code: string }) => item.code)).toEqual([
        'pending_postings',
        'manual_entries',
        'fx_revaluation',
        'daily_sales_closings',
        'bank_reconciliation',
        'inventory_ledger',
        'bridge_accounts',
      ]);
      expect(
        before.body.items.find((item: { code: string }) => item.code === 'fx_revaluation'),
      ).toMatchObject({
        blocking: true,
        status: 'failed',
      });
      const notOver = await http()
        .post(`/api/v1/accounting/periods/${currentPeriod()}/fx-revaluation`)
        .set(accountant())
        .expect(422);
      expect(notOver.body.code).toBe('accounting.period_not_over');

      const run = await http()
        .post('/api/v1/accounting/periods/2026-11/fx-revaluation')
        .set(accountant())
        .expect(200);
      expect(run.body).toMatchObject({
        entryId: expect.any(String),
        cuo: expect.stringMatching(/^GEN/),
        lines: expect.any(Number),
        rate: { date: '2026-11-30', source: 'sbs', buy: '3.800000', sell: '3.820000' },
      });
      const rows = await prisma().fxRevaluation.findMany({ where: { journalEntryId: run.body.entryId } });
      expect(rows.length).toBe(run.body.lines);
      expect(rows.find((row) => row.accountCode === '1041')).toMatchObject({ rate: expect.anything() });
      expect(rows.find((row) => row.accountCode === '1041')!.rate.toFixed(2)).toBe('3.80');
      const fxEntry = await prisma().journalEntry.findUniqueOrThrow({ where: { id: run.body.entryId } });
      expect(fxEntry).toMatchObject({ status: 'posted', sourceType: 'fx_revaluation', isAutomatic: false });
      expect(fxEntry.totalDebitCents).toBe(fxEntry.totalCreditCents);

      const twice = await http()
        .post('/api/v1/accounting/periods/2026-11/fx-revaluation')
        .set(accountant())
        .expect(200);
      expect(twice.body).toMatchObject({ entryId: null, lines: 0 });
      const after = await http()
        .get('/api/v1/accounting/periods/2026-11/checklist')
        .set(accountant())
        .expect(200);
      const items = after.body.items as { code: string; blocking: boolean; status: string }[];
      expect(items.find((item) => item.code === 'fx_revaluation')?.status).toBe('ok');
      expect(items.find((item) => item.code === 'manual_entries')?.status).toBe('ok');
      await http().get('/api/v1/accounting/periods/2026-00/checklist').set(accountant()).expect(422);

      // Sin bloqueantes, el mes se cierra aceptando las advertencias con una explicación.
      const blocking = items.filter((item) => item.blocking && item.status === 'failed');
      const warnings = items.filter((item) => !item.blocking && item.status === 'failed');
      if (blocking.length > 0) {
        const refused = await http()
          .post('/api/v1/accounting/periods/2026-11/close')
          .set(accountant())
          .send({ notes: 'Cierre de noviembre revisado' })
          .expect(422);
        expect(refused.body.code).toBe('accounting.period_has_pending');
        return;
      }
      if (warnings.length > 0) {
        const short = await http()
          .post('/api/v1/accounting/periods/2026-11/close')
          .set(accountant())
          .send({ notes: 'ok' })
          .expect(422);
        expect(short.body.code).toBe('accounting.closing_notes_required');
      }
      await http()
        .post('/api/v1/accounting/periods/2026-11/close')
        .set(accountant())
        .send({ notes: 'Cierre de noviembre revisado con el contador' })
        .expect(200);
      const stored = await prisma().closingChecklistItem.findMany({
        where: { period: { fiscalYear: 2026, month: 11 } },
      });
      expect(stored).toHaveLength(7);
      expect(stored.filter((item) => item.status === 'acknowledged')).toHaveLength(warnings.length);
      const closedRevaluation = await http()
        .post('/api/v1/accounting/periods/2026-11/fx-revaluation')
        .set(accountant())
        .expect(409);
      expect(closedRevaluation.body.code).toBe('accounting.period_closed');
      await http()
        .post('/api/v1/accounting/periods/2026-11/reopen')
        .set(admin())
        .send({ reason: 'Se reabre para las pruebas siguientes' })
        .expect(200);
    });

    it('balance de comprobación y libro diario en CSV para el contador', async () => {
      const period = currentPeriod();
      const balance = await http()
        .get(`/api/v1/accounting/trial-balance?period=${period}`)
        .set(accountant())
        .expect(200);
      expect(balance.body.rows.length).toBeGreaterThan(0);
      expect(balance.body.totals.debitCents).toBe(balance.body.totals.creditCents);
      for (const row of balance.body.rows) {
        expect(row.closingCents).toBe(row.openingCents + row.debitCents - row.creditCents);
      }
      const csv = await http()
        .get(`/api/v1/accounting/exports/journal?period=${period}`)
        .set(accountant())
        .expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      const text = csv.text;
      expect(text.startsWith('\uFEFFperiodo;diario;numero;cuo;fecha;glosa;linea;cuenta')).toBe(true);
      const [year, month] = period.split('-').map(Number);
      const lines = await prisma().journalEntryLine.count({
        where: {
          entry: { status: { in: ['posted', 'reversed'] }, period: { fiscalYear: year!, month: month! } },
        },
      });
      expect(text.trim().split('\r\n')).toHaveLength(lines + 1);
      await http().get('/api/v1/accounting/trial-balance?period=2026-1').set(accountant()).expect(422);
    });

    it('Vercel Cron genera con el secreto y los pendientes aparecen como aviso', async () => {
      await http().get('/api/v1/internal/accounting/generate').expect(401);
      const run = await http()
        .get('/api/v1/internal/accounting/generate')
        .set({ Authorization: `Bearer ${CRON_SECRET}` })
        .expect(200);
      expect(run.body).toMatchObject({ posted: 0, reversed: 0 });
      const issues = await prisma().postingIssue.count();
      const alerts = await http().get('/api/v1/staff-alerts').set(accountant()).expect(200);
      const alert = alerts.body.alerts.find((a: { code: string }) => a.code === 'accounting.posting_issues');
      // Con la semilla, todo lo que dejaron las demás secciones se contabilizó sin pendientes.
      expect(issues).toBe(0);
      expect(alert).toBeUndefined();
      const kinds = await prisma().$queryRaw<{ source_type: string }[]>`
        SELECT DISTINCT source_type FROM journal_entries WHERE is_automatic ORDER BY 1`;
      expect(kinds.map((k) => k.source_type)).toEqual([
        'bank_statement_line',
        'detraction',
        'inventory_document',
        'invoice',
        'psp_settlement',
        'supplier_invoice',
        'supplier_payment',
      ]);
    });

    it('fase B: estados financieros que cuadran con el mapeo editable', async () => {
      const period = currentPeriod();
      const get = (path: string, status = 200) => http().get(path).set(accountant()).expect(status);
      const sheet = await get(`/api/v1/accounting/financial-statements/balance_sheet?period=${period}`);
      expect(sheet.body.unmapped).toEqual([]);
      expect(sheet.body.totalCents).toBe(0);
      const [assets, liabilities] = sheet.body.lines as { code: string; amountCents: number }[];
      expect(assets!.code).toBe('ACT');
      expect(assets!.amountCents).toBeGreaterThan(0);
      expect(liabilities!.amountCents).toBe(assets!.amountCents);
      type Node = { code: string; amountCents: number; children: Node[] };
      const find = (nodes: Node[], code: string): Node | undefined =>
        nodes.map((n) => (n.code === code ? n : find(n.children, code))).find(Boolean);
      const nature = await get(`/api/v1/accounting/financial-statements/income_nature?period=${period}`);
      expect(nature.body.unmapped).toEqual([]);
      const fn = await get(`/api/v1/accounting/financial-statements/income_function?period=${period}`);
      expect(fn.body.unmapped).toEqual([]);
      // Resultado del ejercicio en el patrimonio = por naturaleza − lo que no se presenta (79) − destino (9x).
      const [year] = period.split('-').map(Number);
      const [destination] = await prisma().$queryRaw<{ total: bigint }[]>`
        SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0)::bigint AS total
          FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
          JOIN accounting_periods p ON p.id = e.period_id
         WHERE e.status IN ('posted', 'reversed') AND p.fiscal_year = ${year} AND p.month <= ${Number(period.slice(5))}
           AND l.account_code LIKE '9%'`;
      const hidden = (nature.body.excluded as { amountCents: number }[])[0]!.amountCents;
      expect(find(sheet.body.lines, 'PAT_EJE')!.amountCents).toBe(
        nature.body.totalCents - hidden - Number(destination!.total),
      );
      await get(`/api/v1/accounting/financial-statements/cash_flow?period=${period}`, 404);
      await get('/api/v1/accounting/financial-statements/balance_sheet?period=2026-13', 422);
      await http()
        .get(`/api/v1/accounting/financial-statements/balance_sheet?period=${period}`)
        .set({ Authorization: `Bearer ${buyerToken}` })
        .expect(403);

      const definition = await get('/api/v1/accounting/statement-definitions/income_nature');
      const lines = definition.body.lines as { code: string; name: string }[];
      expect(lines.length).toBeGreaterThan(5);
      const put = (body: object, status: number) =>
        http()
          .put('/api/v1/accounting/statement-definitions/income_nature')
          .set(accountant())
          .send(body)
          .expect(status);
      const invalid = await put(
        { lines: lines.map((l) => (l.code === 'VTA' ? { ...l, parentCode: 'NOPE' } : l)) },
        422,
      );
      expect(invalid.body.code).toBe('accounting.invalid_statement');
      await put(
        { lines: lines.map((l) => (l.code === 'VTA' ? { ...l, name: 'Ventas netas de bienes' } : l)) },
        200,
      );
      const renamed = await get(`/api/v1/accounting/financial-statements/income_nature?period=${period}`);
      expect(find(renamed.body.lines, 'VTA')).toMatchObject({ name: 'Ventas netas de bienes' });
      expect(renamed.body.totalCents).toBe(nature.body.totalCents);
      const audit = await prisma().auditLog.count({
        where: { action: 'accounting.statement_replaced', entityId: 'income_nature' },
      });
      expect(audit).toBe(1);
      await put({ lines }, 200);
      await http()
        .put('/api/v1/accounting/statement-definitions/income_nature')
        .set({ Authorization: `Bearer ${buyerToken}` })
        .send({ lines })
        .expect(403);
    });

    it('fase B: libro mayor, análisis de cuenta y libros del PLE', async () => {
      const period = currentPeriod();
      const get = (path: string, status = 200) => http().get(path).set(accountant()).expect(status);
      const ledger = await get(`/api/v1/accounting/ledger?accountCode=10&period=${period}&pageSize=100`);
      const view = ledger.body;
      expect(view.account.code).toBe('10');
      expect(view.closingCents).toBe(view.openingCents + view.debitCents - view.creditCents);
      expect(view.movements.total).toBeGreaterThan(0);
      if (view.movements.total <= 100) {
        expect(view.movements.items.at(-1).balanceCents).toBe(view.closingCents);
      }
      for (const item of view.movements.items) expect(item.accountCode.startsWith('10')).toBe(true);
      await get(`/api/v1/accounting/ledger?accountCode=9999&period=${period}`, 404);
      await get('/api/v1/accounting/ledger?accountCode=10&period=2026-1', 422);

      const today = limaDate(new Date());
      const analysis = await get(`/api/v1/accounting/account-analysis?accountCode=42&date=${today}`);
      const balance = await get(`/api/v1/accounting/trial-balance?period=${period}`);
      const payables = (balance.body.rows as { accountCode: string; closingCents: number }[])
        .filter((r) => r.accountCode.startsWith('42'))
        .reduce((sum, r) => sum + r.closingCents, 0);
      expect(analysis.body.totalCents).toBe(payables);
      for (const party of analysis.body.thirdParties) expect(party.balanceCents).not.toBe(0);
      await get(`/api/v1/accounting/account-analysis?accountCode=9999&date=${today}`, 404);

      const [year, month] = period.split('-').map(Number);
      const count = await prisma().journalEntryLine.count({
        where: {
          entry: { status: { in: ['posted', 'reversed'] }, period: { fiscalYear: year!, month: month! } },
        },
      });
      const diario = await get(`/api/v1/accounting/exports/ple/diario?period=${period}`);
      expect(diario.headers['content-type']).toContain('text/plain');
      expect(diario.headers['content-disposition']).toMatch(
        new RegExp(`filename="LE\\d{11}${year}${String(month).padStart(2, '0')}00050100001111\\.txt"`),
      );
      const rows = diario.text.trim().split('\r\n');
      expect(rows.length).toBeGreaterThanOrEqual(count);
      for (const row of rows) expect(row.split('|')).toHaveLength(22);
      const mayor = await get(`/api/v1/accounting/exports/ple/mayor?period=${period}`);
      expect(mayor.headers['content-disposition']).toContain('060100');
      expect(mayor.text.split('\r\n')[0]!.split('|')[19]).toMatch(/^050100&\d{8}&[A-Z]{3}\d+&[AMC]\d+$/);
      await get(`/api/v1/accounting/exports/ple/compras?period=${period}`, 404);
    });
  });

  describe('venta directa B2B (clientes con crédito, cotizaciones y pedidos VD)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    const sales = () => ({ Authorization: `Bearer ${salesToken}` });
    let managerToken = '';
    const manager = () => ({ Authorization: `Bearer ${managerToken}` });
    const RUC = '20100070970';
    let variantId = '';
    let warehouseId = '';
    let customerId = '';
    let firstOrder = { id: '', version: 0 };
    const shipTo = {
      recipientName: 'Almacén Andina',
      phone: '987654321',
      ubigeoCode: '150131',
      addressLine1: 'Av. Industrial 450',
    };

    async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const value = await read();
        if (done(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return read();
    }
    const customerOf = async () =>
      (await http().get(`/api/v1/sales/customers/${customerId}`).set(sales()).expect(200)).body;
    const quoteOf = async (id: string) =>
      (await http().get(`/api/v1/sales/quotes/${id}`).set(sales()).expect(200)).body;
    const orderOf = async (id: string) =>
      (await http().get(`/api/v1/sales/orders/${id}`).set(sales()).expect(200)).body;
    const decide = (id: string, decision: 'approve' | 'reject', who = manager(), comment?: string) =>
      http()
        .post(`/api/v1/approvals/requests/${id}/${decision}`)
        .set(who)
        .send({ version: 0, ...(comment === undefined ? {} : { comment }) })
        .expect(200);

    it('prepara un SKU con precio y stock en un almacén que no vende en línea', async () => {
      managerToken = (
        await http()
          .post('/api/v1/auth/login')
          .send({ email: 'gerente@empresa.pe', password: 'el condor pasa por el valle' })
          .expect(200)
      ).body.accessToken;
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Caja de polos B2B', kind: 'simple', variants: [{ sku: 'B2B-CAJA-1' }] })
        .expect(201);
      variantId = product.body.variantIds[0];
      await http()
        .put(`/api/v1/variants/${variantId}/price`)
        .set(admin())
        .send({ priceCents: 11_800, minimumPriceCents: 9_000, reason: 'Precio mayorista' })
        .expect(200);
      const warehouse = await http()
        .post('/api/v1/inventory/warehouses')
        .set(admin())
        .send({
          code: 'B2B01',
          name: 'Almacén mayorista',
          kind: 'central',
          sellsOnline: false,
          onlineBufferUnits: 0,
          priority: 1,
          isActive: true,
        })
        .expect(201);
      warehouseId = warehouse.body.id;
      await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'initial_balance',
          warehouseId,
          reference: 'Apertura B2B',
          lines: [{ variantId, quantity: 20, unitCostCents: 5_000 }],
        })
        .expect(201);
    });

    it('el cliente B2C con RUC de la tienda pasa a B2B conservando su id', async () => {
      const b2c = await prisma().customer.findUniqueOrThrow({
        where: { documentType_documentNumber: { documentType: 'ruc', documentNumber: RUC } },
      });
      expect(b2c.kind).toBe('b2c');
      const body = {
        documentNumber: RUC,
        legalName: 'Distribuidora Andina S.A.C.',
        fiscalAddress: 'Av. Arequipa 1234, Lima',
        ubigeoCode: '150101',
        email: 'compras@andina.pe',
        contacts: [{ name: 'Lucía Ramos', role: 'Compras', email: 'lucia@andina.pe' }],
      };
      await http().post('/api/v1/sales/customers').set(manager()).send(body).expect(403);
      const created = await http().post('/api/v1/sales/customers').set(sales()).send(body).expect(201);
      expect(created.body).toEqual({ id: b2c.id, version: b2c.version + 1, upgraded: true });
      customerId = created.body.id;
      const repeated = await http().post('/api/v1/sales/customers').set(sales()).send(body).expect(409);
      expect(repeated.body.code).toBe('sales.customer_exists');
      const invalid = await http()
        .post('/api/v1/sales/customers')
        .set(sales())
        .send({ ...body, documentNumber: '20100070971' })
        .expect(422);
      expect(invalid.body.code).toBe('ruc.invalid_check_digit');

      const list = await http().get('/api/v1/sales/customers?q=andina').set(sales()).expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [{ id: customerId, status: 'active', creditStatus: null, paymentTermsDays: 0 }],
      });
      expect(await customerOf()).toMatchObject({
        legalName: 'Distribuidora Andina S.A.C.',
        contacts: [{ name: 'Lucía Ramos', isPrimary: true }],
        creditUse: { exposureCents: 0, availableCents: 0 },
      });
    });

    it('la línea de crédito rige cuando la aprueba admin', async () => {
      const { version } = await customerOf();
      const requested = await http()
        .post(`/api/v1/sales/customers/${customerId}/credit-requests`)
        .set(sales())
        .send({ version, limitCents: 50_000, termsDays: 30, notes: 'Cliente de la tienda desde 2025' })
        .expect(200);
      expect(requested.body).toMatchObject({ approvalStatus: 'pending' });
      const pending = await customerOf();
      expect(pending.credit).toMatchObject({ status: 'pending', request: { limitCents: 50_000 } });
      await http()
        .post(`/api/v1/approvals/requests/${requested.body.approvalRequestId}/approve`)
        .set(manager())
        .send({ version: 0 })
        .expect(403);
      await decide(requested.body.approvalRequestId, 'approve', admin());
      const active = await eventually(customerOf, (body) => body.credit?.status === 'active');
      expect(active).toMatchObject({
        credit: { status: 'active', limitCents: 50_000, termsDays: 30, request: null },
        creditUse: { availableCents: 50_000 },
      });
      const row = await prisma().customer.findUniqueOrThrow({ where: { id: customerId } });
      expect(row).toMatchObject({ kind: 'b2b', paymentTermsDays: 30 });
    });

    it('la cotización con 20 % de descuento la aprueba el gerente antes de enviarse', async () => {
      const created = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({
          customerId,
          lines: [{ variantId, quantity: 3, discountPercent: 20 }],
          terms: 'Entrega en 3 días',
        })
        .expect(201);
      expect(created.body.number).toMatch(/^COT-\d{6}$/);
      const quote = await quoteOf(created.body.id);
      expect(quote).toMatchObject({
        status: 'draft',
        customerDocument: RUC,
        totals: { subtotalCents: 35_400, discountCents: 7_080, totalCents: 28_320, taxCents: 4_320 },
        lines: [{ sku: 'B2B-CAJA-1', unitPriceCents: 9_440, belowMinimum: false }],
      });
      const submitted = await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/submit`)
        .set(sales())
        .send({ version: 0 })
        .expect(200);
      expect(submitted.body.status).toBe('pending_approval');
      const edit = await http()
        .put(`/api/v1/sales/quotes/${created.body.id}`)
        .set(sales())
        .send({ version: 1, lines: [{ variantId, quantity: 1 }] })
        .expect(409);
      expect(edit.body.code).toBe('sales.invalid_quote_status');
      await decide(submitted.body.approvalRequestId, 'approve');
      const sent = await eventually(
        () => quoteOf(created.body.id),
        (body) => body.status === 'sent',
      );

      const accepted = await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/accept`)
        .set(sales())
        .send({ version: sent.version, shipTo })
        .expect(200);
      expect(accepted.body).toMatchObject({
        salesOrderNumber: expect.stringMatching(/^VD-\d{6}$/),
        status: 'in_fulfillment',
        creditHoldReasons: [],
        pendingLines: 0,
      });
      firstOrder = { id: accepted.body.salesOrderId, version: accepted.body.orderVersion };
      expect((await quoteOf(created.body.id)).status).toBe('accepted');
      await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/accept`)
        .set(sales())
        .send({ version: accepted.body.quoteVersion, shipTo })
        .expect(409);
      const reservation = await prisma().stockReservation.findFirstOrThrow({
        where: { externalOrderId: created.body.id },
      });
      expect(reservation).toMatchObject({ channel: 'b2b', status: 'allocated', warehouseId });
      const order = await orderOf(firstOrder.id);
      expect(order).toMatchObject({
        channel: 'b2b',
        status: 'in_fulfillment',
        totals: { totalCents: 28_320 },
      });
    });

    it('lo que supera el límite queda retenido y el gerente lo rechaza', async () => {
      const created = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId, lines: [{ variantId, quantity: 3 }] })
        .expect(201);
      const submitted = await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/submit`)
        .set(sales())
        .send({ version: 0 })
        .expect(200);
      expect(submitted.body.status).toBe('sent');
      const bad = await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/accept`)
        .set(sales())
        .send({ version: 1, shipTo: { ...shipTo, ubigeoCode: '999999' } })
        .expect(422);
      expect(bad.body.code).toBe('sales.ubigeo_not_found');
      const held = await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/accept`)
        .set(sales())
        .send({ version: 1, shipTo })
        .expect(200);
      expect(held.body).toMatchObject({ status: 'credit_hold', creditHoldReasons: ['over_limit'] });
      const cancel = await http()
        .post(`/api/v1/sales/orders/${held.body.salesOrderId}/cancel`)
        .set(sales())
        .send({ version: held.body.orderVersion, reason: 'Ya no lo quiere' })
        .expect(409);
      expect(cancel.body.code).toBe('sales.credit_hold_pending');
      await decide(held.body.approvalRequestId, 'reject', manager(), 'Primero que pague lo anterior');
      const rejected = await eventually(
        () => orderOf(held.body.salesOrderId),
        (body) => body.status === 'rejected',
      );
      expect(rejected.cancelReason).toContain('Primero que pague');
      expect(await prisma().stockReservation.count({ where: { externalOrderId: created.body.id } })).toBe(0);
    });

    it('el cliente rechaza una cotización y la anulación del pedido libera su stock', async () => {
      const created = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId, lines: [{ variantId, quantity: 1 }] })
        .expect(201);
      await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/submit`)
        .set(sales())
        .send({ version: 0 })
        .expect(200);
      await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/reject`)
        .set(sales())
        .send({ version: 1, reason: 'Compró a otro proveedor' })
        .expect(200);
      expect(await quoteOf(created.body.id)).toMatchObject({
        status: 'rejected',
        statusReason: 'Compró a otro proveedor',
      });
      const list = await http()
        .get(`/api/v1/sales/quotes?customerId=${customerId}&status=rejected`)
        .set(sales())
        .expect(200);
      expect(list.body.total).toBe(1);

      const cancelled = await http()
        .post(`/api/v1/sales/orders/${firstOrder.id}/cancel`)
        .set(sales())
        .send({ version: firstOrder.version, reason: 'Cambió de fecha' })
        .expect(200);
      expect((await orderOf(firstOrder.id)).status).toBe('cancelled');
      const reservation = await prisma().stockReservation.findFirstOrThrow({
        where: { salesOrderLine: { salesOrderId: firstOrder.id } },
      });
      expect(reservation.status).toBe('released');
      await http()
        .post(`/api/v1/sales/orders/${firstOrder.id}/cancel`)
        .set(sales())
        .send({ version: cancelled.body.version, reason: 'Otra vez' })
        .expect(409);
      expect((await customerOf()).creditUse.exposureCents).toBe(0);
    });

    it('un cliente nuevo con lista mayorista sin IGV y vendedor asignado', async () => {
      const rep = (await http().get('/api/v1/auth/me').set(sales()).expect(200)).body.id as string;
      const list = await prisma().priceList.create({
        data: { code: 'MAYORISTA', name: 'Mayorista', pricesIncludeTax: false },
      });
      await prisma().priceListEntry.createMany({
        data: [
          { priceListId: list.id, variantId, minQuantity: 1, priceCents: 8_000n, minimumPriceCents: 6_000n },
          { priceListId: list.id, variantId, minQuantity: 10, priceCents: 7_000n, minimumPriceCents: 6_000n },
        ],
      });
      const body = {
        documentNumber: '20131312955',
        legalName: 'Comercial Sur E.I.R.L.',
        fiscalAddress: 'Calle Mercaderes 120, Arequipa',
        ubigeoCode: '040101',
        phone: '054221100',
        isWithholdingAgent: true,
        priceListId: list.id,
        salesRepUserId: rep,
        contacts: [
          { name: 'Pagos Sur', role: 'Tesorería', email: 'pagos@sur.pe' },
          { name: 'Ana Torres', role: 'Compras', phone: '999111222', isPrimary: true },
        ],
      };
      const missingList = await http()
        .post('/api/v1/sales/customers')
        .set(sales())
        .send({ ...body, priceListId: '00000000-0000-7000-8000-00000000abcd' })
        .expect(422);
      expect(missingList.body.code).toBe('sales.price_list_not_found');
      const missingRep = await http()
        .post('/api/v1/sales/customers')
        .set(sales())
        .send({ ...body, salesRepUserId: '00000000-0000-7000-8000-00000000abcd' })
        .expect(422);
      expect(missingRep.body.code).toBe('sales.sales_rep_not_found');
      const created = await http().post('/api/v1/sales/customers').set(sales()).send(body).expect(201);
      expect(created.body).toMatchObject({ version: 0, upgraded: false });
      const id = created.body.id as string;
      const updated = await http()
        .put(`/api/v1/sales/customers/${id}`)
        .set(sales())
        .send({
          ...body,
          documentNumber: undefined,
          version: 0,
          email: 'compras@sur.pe',
          contacts: [body.contacts[1]],
        })
        .expect(200);
      const detail = (await http().get(`/api/v1/sales/customers/${id}`).set(sales()).expect(200)).body;
      expect(detail).toMatchObject({
        version: updated.body.version,
        email: 'compras@sur.pe',
        isWithholdingAgent: true,
        priceListId: list.id,
        salesRepUserId: rep,
        contacts: [{ name: 'Ana Torres', isPrimary: true }],
        credit: null,
      });
      const suspend = await http()
        .post(`/api/v1/sales/customers/${id}/credit/suspend`)
        .set(sales())
        .send({ version: detail.version })
        .expect(409);
      expect(suspend.body.code).toBe('sales.credit_not_active');
      const active = await http()
        .get('/api/v1/sales/customers?status=active&q=20131312955')
        .set(sales())
        .expect(200);
      expect(active.body).toMatchObject({ total: 1, items: [{ id, creditStatus: null }] });

      const quote = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId: id, lines: [{ variantId, quantity: 2 }], validUntil: '2099-01-01' })
        .expect(422);
      expect(quote.body).toMatchObject({ code: 'sales.invalid_quote', details: { field: 'validUntil' } });
      const draft = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId: id, lines: [{ variantId, quantity: 2 }] })
        .expect(201);
      expect((await quoteOf(draft.body.id)).lines[0]).toMatchObject({
        listUnitPriceCents: 9_440,
        unitPriceCents: 9_440,
      });
      const repriced = await http()
        .put(`/api/v1/sales/quotes/${draft.body.id}`)
        .set(sales())
        .send({
          version: 0,
          lines: [{ variantId, quantity: 10, description: 'Caja x 10' }],
          terms: 'Crédito no',
        })
        .expect(200);
      const view = await quoteOf(draft.body.id);
      expect(view).toMatchObject({
        version: repriced.body.version,
        salesRepUserId: rep,
        terms: 'Crédito no',
        lines: [{ description: 'Caja x 10', quantity: 10, listUnitPriceCents: 8_260, totalCents: 82_600 }],
      });
      const drafts = await http()
        .get(`/api/v1/sales/quotes?status=draft&q=${view.number as string}`)
        .set(sales())
        .expect(200);
      expect(drafts.body).toMatchObject({
        total: 1,
        items: [{ id: draft.body.id, customerName: 'Comercial Sur E.I.R.L.' }],
      });
      const sent = await http()
        .get(`/api/v1/sales/quotes?status=sent&customerId=${id}`)
        .set(sales())
        .expect(200);
      expect(sent.body.total).toBe(0);
      const expired = await http().get(`/api/v1/sales/quotes?status=expired&q=sur`).set(sales()).expect(200);
      expect(expired.body.total).toBe(0);
    });

    it('consultas sin filtros, 404, crédito rechazado y SKU sin precio', async () => {
      const all = await http().get('/api/v1/sales/customers').set(sales()).expect(200);
      expect(all.body.total).toBe(2);
      const andina = all.body.items.find((item: { id: string }) => item.id === customerId);
      expect(andina).toMatchObject({ creditStatus: 'active', creditLimitCents: 50_000 });
      expect((await http().get('/api/v1/sales/quotes').set(sales()).expect(200)).body.total).toBe(4);
      await http()
        .get('/api/v1/sales/customers/00000000-0000-7000-8000-00000000abcd')
        .set(sales())
        .expect(404);
      await http().get('/api/v1/sales/quotes/00000000-0000-7000-8000-00000000abcd').set(sales()).expect(404);

      const sur = all.body.items.find((item: { id: string }) => item.id !== customerId) as { id: string };
      const { version } = (await http().get(`/api/v1/sales/customers/${sur.id}`).set(sales()).expect(200))
        .body;
      const requested = await http()
        .post(`/api/v1/sales/customers/${sur.id}/credit-requests`)
        .set(sales())
        .send({ version, limitCents: 200_000, termsDays: 60, reviewOn: '2027-06-30' })
        .expect(200);
      const pending = (await http().get(`/api/v1/sales/customers/${sur.id}`).set(sales()).expect(200)).body;
      expect(pending.credit).toMatchObject({
        status: 'pending',
        reviewOn: '2027-06-30',
        request: { termsDays: 60 },
      });
      await decide(requested.body.approvalRequestId, 'reject', admin(), 'Sin historial de pagos');
      const rejected = await eventually(
        async () => (await http().get(`/api/v1/sales/customers/${sur.id}`).set(sales()).expect(200)).body,
        (body) => body.credit?.status === 'rejected',
      );
      expect(rejected.credit).toMatchObject({ status: 'rejected', request: null });

      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Muestra sin precio', kind: 'simple', variants: [{ sku: 'B2B-SINPRECIO' }] })
        .expect(201);
      const noPrice = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId: sur.id, lines: [{ variantId: product.body.variantIds[0], quantity: 1 }] })
        .expect(422);
      expect(noPrice.body.code).toBe('sales.variant_without_price');
    });

    it('bloquea al cliente y vence las cotizaciones por Cron', async () => {
      const { version } = await customerOf();
      await http()
        .post(`/api/v1/sales/customers/${customerId}/block`)
        .set(sales())
        .send({ version, blocked: true })
        .expect(200);
      const blocked = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId, lines: [{ variantId, quantity: 1 }] })
        .expect(422);
      expect(blocked.body.code).toBe('sales.customer_blocked');
      await http().get('/api/v1/internal/sales/quotes/expire').expect(401);
      const expired = await http()
        .get('/api/v1/internal/sales/quotes/expire')
        .set({ Authorization: `Bearer ${CRON_SECRET}` })
        .expect(200);
      expect(expired.body).toEqual({ expired: 0 });
    });

    let receivableId = '';
    const limaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
    const receivableOf = async () =>
      (await http().get(`/api/v1/receivables/b2b/${receivableId}`).set(sales()).expect(200)).body;
    const cron = () => ({ Authorization: `Bearer ${CRON_SECRET}` });

    it('el despacho emite la factura F002 al crédito con su cuota y la cuenta por cobrar del cliente', async () => {
      const { version } = await customerOf();
      await http()
        .post(`/api/v1/sales/customers/${customerId}/block`)
        .set(sales())
        .send({ version, blocked: false })
        .expect(200);
      const created = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId, lines: [{ variantId, quantity: 2 }] })
        .expect(201);
      await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/submit`)
        .set(sales())
        .send({ version: 0 })
        .expect(200);
      const accepted = await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/accept`)
        .set(sales())
        .send({ version: 1, shipTo })
        .expect(200);
      expect(accepted.body.status).toBe('in_fulfillment');
      const order = await orderOf(accepted.body.salesOrderId);
      const shipped = await http()
        .post(`/api/v1/sales/orders/${order.id}/shipments`)
        .set(admin())
        .send({ version: order.version, warehouseId })
        .expect(201);
      expect(shipped.body.orderStatus).toBe('shipped');

      const invoice = await eventually(
        () =>
          prisma().invoice.findFirst({
            where: { salesOrderId: order.id },
            include: { installments: true },
          }),
        (row) => row !== null,
      );
      const issueDate = invoice!.issueDate.toISOString().slice(0, 10);
      const due = new Date(`${issueDate}T00:00:00Z`);
      due.setUTCDate(due.getUTCDate() + 30);
      expect(invoice).toMatchObject({
        series: 'F002',
        docType: 'factura',
        paymentForm: 'credito',
        totalCents: 23_600n,
        withholdingCents: 0n,
        netPendingCents: 23_600n,
      });
      expect(invoice!.shipmentId).not.toBeNull();
      expect(invoice!.installments).toEqual([
        expect.objectContaining({ installmentNumber: 1, amountCents: 23_600n, dueDate: due }),
      ]);

      const list = await http()
        .get(`/api/v1/receivables/b2b?customerId=${customerId}`)
        .set(sales())
        .expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [
          {
            invoiceNumber: `F002-${invoice!.number}`,
            totalCents: 23_600,
            balanceCents: 23_600,
            status: 'open',
            daysOverdue: 0,
          },
        ],
      });
      receivableId = list.body.items[0].id;
      expect((await customerOf()).creditUse.exposureCents).toBe(23_600);

      const sweep = await http().get('/api/v1/internal/billing/submit').set(cron()).expect(200);
      expect(sweep.body.shipmentInvoices).toEqual({ issued: 0, failed: 0 });
    });

    it('la cobranza escribe al cliente vencido, lo retiene y el cobro aplicado lo libera', async () => {
      await prisma().$executeRaw`UPDATE receivable_installments SET due_date = current_date - 16
                                   WHERE receivable_id = ${receivableId}::uuid`;
      await prisma()
        .$executeRaw`UPDATE receivables SET due_date = current_date - 16 WHERE id = ${receivableId}::uuid`;
      expect((await receivableOf()).status).toBe('overdue');

      await http().get('/api/v1/internal/receivables/dunning').expect(401);
      const dunning = await http().get('/api/v1/internal/receivables/dunning').set(cron()).expect(200);
      expect(dunning.body).toMatchObject({ actions: 1, emailed: 1, withoutEmail: 0, failed: 0, held: 1 });
      expect((await customerOf()).status).toBe('credit_hold');
      const again = await http().get('/api/v1/internal/receivables/dunning').set(cron()).expect(200);
      expect(again.body).toMatchObject({ actions: 0, emailed: 0 });
      const alerts = await http().get('/api/v1/staff-alerts').set(sales()).expect(200);
      expect(alerts.body.alerts).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'receivables.customer_overdue', count: 1 })]),
      );

      const badAction = await http()
        .post(`/api/v1/receivables/b2b/${receivableId}/collection-actions`)
        .set(sales())
        .send({ action: 'sms', result: 'Sin respuesta' })
        .expect(422);
      expect(badAction.body.code).toBe('receivables.invalid_collection_action');
      await http()
        .post(`/api/v1/receivables/b2b/${receivableId}/collection-actions`)
        .set(sales())
        .send({ action: 'call', contactName: 'Lucía Ramos', result: 'Pagará hoy por transferencia' })
        .expect(201);

      const UNKNOWN = '00000000-0000-7000-8000-00000000abcd';
      const aging = await http().get('/api/v1/receivables/b2b-aging').set(sales()).expect(200);
      expect(aging.body).toMatchObject({
        date: limaToday(),
        customers: [{ customerId, d1_30: 23_600, totalCents: 23_600 }],
        totals: { d1_30: 23_600, totalCents: 23_600 },
      });
      const receipt = (body: Record<string, unknown>) =>
        http()
          .post('/api/v1/receivables/receipts')
          .set(sales())
          .send({ medium: 'transfer', operationNumber: 'OP-1', receiptDate: limaToday(), ...body });
      const cash = await receipt({ customerId, medium: 'cash', amountCents: 250_000 }).expect(422);
      expect(cash.body.code).toBe('receivables.bancarizacion_required');
      const badAccount = await receipt({
        customerId,
        amountCents: 1_000,
        companyBankAccountId: UNKNOWN,
      }).expect(422);
      expect(badAccount.body.code).toBe('receivables.invalid_bank_account');
      const notB2b = await receipt({ customerId: UNKNOWN, amountCents: 1_000 }).expect(422);
      expect(notB2b.body.code).toBe('receivables.customer_not_found');
      await http()
        .post(`/api/v1/receivables/receipts/${UNKNOWN}/apply`)
        .set(sales())
        .send({ version: 0 })
        .expect(404);

      const first = await receipt({
        customerId,
        medium: 'deposit',
        operationNumber: 'DEP-1',
        amountCents: 10_000,
      }).expect(201);
      expect(first.body.status).toBe('identified');
      const installmentId = (await receivableOf()).installments[0].id as string;
      const firstPart = await http()
        .post(`/api/v1/receivables/receipts/${first.body.id}/apply`)
        .set(sales())
        .send({ version: 0, allocations: [{ installmentId, amountCents: 4_000 }] })
        .expect(200);
      expect(firstPart.body).toMatchObject({ status: 'partially_applied', availableCents: 6_000 });
      // Un cobro aplicado en parte se vuelve a aplicar (a la cuota más antigua) sin volver a `identified`.
      const firstView = await http()
        .get(`/api/v1/receivables/receipts/${first.body.id}`)
        .set(sales())
        .expect(200);
      const partial = await http()
        .post(`/api/v1/receivables/receipts/${first.body.id}/apply`)
        .set(sales())
        .send({ version: firstView.body.version })
        .expect(200);
      expect(partial.body).toMatchObject({
        status: 'applied',
        creditReleased: false,
        allocations: [{ installmentId, amountCents: 6_000 }],
      });
      expect((await customerOf()).status).toBe('credit_hold');
      const stillOverdue = await http()
        .get('/api/v1/receivables/b2b?overdue=true&q=Andina')
        .set(sales())
        .expect(200);
      expect(stillOverdue.body).toMatchObject({
        total: 1,
        items: [{ paidCents: 10_000, balanceCents: 13_600 }],
      });

      const registered = await receipt({ operationNumber: 'OP-778899', amountCents: 20_000 }).expect(201);
      expect(registered.body).toMatchObject({
        number: expect.stringMatching(/^COB-\d{6}$/),
        status: 'unidentified',
        version: 0,
      });
      const pending = await http().get('/api/v1/staff-alerts').set(sales()).expect(200);
      expect(pending.body.alerts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'receivables.unidentified_receipts', count: 1 }),
        ]),
      );

      const stale = await http()
        .post(`/api/v1/receivables/receipts/${registered.body.id}/apply`)
        .set(sales())
        .send({ version: 3, customerId })
        .expect(409);
      expect(stale.body.code).toBe('receivables.version_mismatch');
      const applied = await http()
        .post(`/api/v1/receivables/receipts/${registered.body.id}/apply`)
        .set(sales())
        .send({ version: 0, customerId })
        .expect(200);
      expect(applied.body).toMatchObject({
        status: 'partially_applied',
        appliedCents: 13_600,
        availableCents: 6_400,
        creditReleased: true,
        allocations: [{ receivableId, installmentId, amountCents: 13_600 }],
      });
      expect((await customerOf()).status).toBe('active');

      const detail = await receivableOf();
      expect(detail).toMatchObject({ status: 'paid', balanceCents: 0, paidCents: 23_600 });
      expect(detail.installments[0].applications).toEqual([
        expect.objectContaining({ receiptNumber: first.body.number, amountCents: 4_000 }),
        expect.objectContaining({ receiptNumber: first.body.number, amountCents: 6_000 }),
        expect.objectContaining({ receiptNumber: registered.body.number, amountCents: 13_600 }),
      ]);
      expect(detail.actions).toHaveLength(2);
      const view = await http()
        .get(`/api/v1/receivables/receipts/${registered.body.id}`)
        .set(sales())
        .expect(200);
      expect(view.body).toMatchObject({
        status: 'partially_applied',
        customer: { id: customerId },
        applications: [{ receivableId }],
      });
      const receipts = await http()
        .get(`/api/v1/receivables/receipts?customerId=${customerId}&q=OP-778899`)
        .set(sales())
        .expect(200);
      expect(receipts.body.total).toBe(1);
      const applieds = await http()
        .get('/api/v1/receivables/receipts?status=applied')
        .set(sales())
        .expect(200);
      expect(applieds.body.total).toBe(1);
      const cleared = await http().get('/api/v1/receivables/b2b-aging').set(sales()).expect(200);
      expect(cleared.body).toMatchObject({ customers: [], totals: { totalCents: 0 } });
      const paid = await http().get('/api/v1/receivables/b2b?status=paid').set(sales()).expect(200);
      expect(paid.body.total).toBe(1);
      const overdue = await http().get('/api/v1/receivables/b2b?overdue=true').set(sales()).expect(200);
      expect(overdue.body.total).toBe(0);
      await http()
        .get('/api/v1/receivables/b2b/00000000-0000-7000-8000-00000000abcd')
        .set(sales())
        .expect(404);
      await http()
        .get('/api/v1/receivables/receipts/00000000-0000-7000-8000-00000000abcd')
        .set(sales())
        .expect(404);
    });
    it('al contado con un agente de retención: la factura anticipa el 3 % y la cuenta lo separa', async () => {
      const sur = await prisma().customer.findFirstOrThrow({ where: { documentNumber: '20131312955' } });
      const created = await http()
        .post('/api/v1/sales/quotes')
        .set(sales())
        .send({ customerId: sur.id, lines: [{ variantId, quantity: 10 }] })
        .expect(201);
      await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/submit`)
        .set(sales())
        .send({ version: 0 })
        .expect(200);
      const accepted = await http()
        .post(`/api/v1/sales/quotes/${created.body.id}/accept`)
        .set(sales())
        .send({ version: 1, shipTo })
        .expect(200);
      const order = await orderOf(accepted.body.salesOrderId);
      await http()
        .post(`/api/v1/sales/orders/${order.id}/shipments`)
        .set(admin())
        .send({ version: order.version, warehouseId })
        .expect(201);
      const invoice = await eventually(
        () =>
          prisma().invoice.findFirst({ where: { salesOrderId: order.id }, include: { installments: true } }),
        (row) => row !== null,
      );
      expect(invoice).toMatchObject({
        series: 'F002',
        paymentForm: 'contado',
        totalCents: 82_600n,
        withholdingCents: 2_478n,
        netPendingCents: null,
        installments: [],
      });
      const list = await http().get(`/api/v1/receivables/b2b?customerId=${sur.id}`).set(sales()).expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          totalCents: 82_600,
          withheldCents: 2_478,
          balanceCents: 80_122,
          dueDate: invoice!.issueDate.toISOString().slice(0, 10),
        }),
      ]);
    });
  });

  describe('marketplaces (cuentas, oferta con colchón, pedidos MKT y liquidación, doc 18)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    const sales = () => ({ Authorization: `Bearer ${salesToken}` });
    const cron = () =>
      http().get('/api/v1/internal/marketplaces/sync').set('Authorization', `Bearer ${CRON_SECRET}`);
    const fake = () => app.get(FakeMarketplaceGateway);
    let accountId = '';
    let listingId = '';
    let variantId = '';
    let firstOrderId = '';
    const order = (overrides: Record<string, unknown> = {}) => ({
      externalOrderId: 'FAL-1001',
      placedAt: new Date().toISOString(),
      buyer: {
        documentType: 'dni',
        documentNumber: '44556677',
        name: 'Rosa Quispe',
        email: 'rosa@example.com',
      },
      shipTo: {
        recipientName: 'Rosa Quispe',
        phone: '987111222',
        ubigeoCode: '150122',
        addressLine1: 'Calle Berlín 450',
      },
      shippingCents: 1_000,
      commissionCents: 1_200,
      lines: [{ externalSku: 'MKT-POLO-1', quantity: 2, unitPriceCents: 5_900, discountCents: 0 }],
      ...overrides,
    });

    it('crea la cuenta y publica una variante con stock en un almacén que vende en línea', async () => {
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Polo marketplace', kind: 'simple', variants: [{ sku: 'MKT-POLO-1' }] })
        .expect(201);
      variantId = product.body.variantIds[0];
      await http()
        .put(`/api/v1/variants/${variantId}/price`)
        .set(admin())
        .send({ priceCents: 5_900, reason: 'Precio de lanzamiento' })
        .expect(200);
      const warehouse = await http()
        .post('/api/v1/inventory/warehouses')
        .set(admin())
        .send({
          code: 'MKT01',
          name: 'Almacén marketplaces',
          kind: 'central',
          sellsOnline: true,
          onlineBufferUnits: 0,
          priority: 1,
          isActive: true,
        })
        .expect(201);
      await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'initial_balance',
          warehouseId: warehouse.body.id,
          reference: 'Apertura marketplaces',
          lines: [{ variantId, quantity: 10, unitCostCents: 2_000 }],
        })
        .expect(201);

      const body = {
        code: 'fal',
        name: 'Falabella',
        provider: 'fake',
        stockBufferUnits: 2,
        settlementDays: 15,
      };
      const created = await http().post('/api/v1/marketplaces/accounts').set(sales()).send(body).expect(201);
      accountId = created.body.id;
      const taken = await http().post('/api/v1/marketplaces/accounts').set(sales()).send(body).expect(409);
      expect(taken.body.code).toBe('marketplaces.account_code_taken');
      const reserved = await http()
        .post('/api/v1/marketplaces/accounts')
        .set(sales())
        .send({ ...body, code: 'WEB' })
        .expect(422);
      expect(reserved.body.code).toBe('marketplaces.invalid_account');

      const listing = await http()
        .post(`/api/v1/marketplaces/accounts/${accountId}/listings`)
        .set(sales())
        .send({ variantId })
        .expect(201);
      listingId = listing.body.id;
      const again = await http()
        .post(`/api/v1/marketplaces/accounts/${accountId}/listings`)
        .set(sales())
        .send({ variantId })
        .expect(409);
      expect(again.body.code).toBe('marketplaces.listing_exists');
      const listings = await http()
        .get(`/api/v1/marketplaces/accounts/${accountId}/listings?q=polo`)
        .set(sales())
        .expect(200);
      expect(listings.body).toMatchObject({
        total: 1,
        items: [{ externalSku: 'MKT-POLO-1', sku: 'MKT-POLO-1', syncStatus: 'pending', status: 'active' }],
      });
    });

    it('el Cron importa el pedido: MKT-, boleta B003, cuenta por cobrar al marketplace y oferta con colchón', async () => {
      await http().get('/api/v1/internal/marketplaces/sync').expect(401);
      fake().enqueueOrder('FAL', order());
      const report = await cron().expect(200);
      expect(report.body).toMatchObject({
        accounts: 1,
        withoutAdapter: 0,
        orders: { fetched: 1, invalid: 0, imported: 1, failed: 0 },
        offers: { pushed: 1, failed: 0 },
        errors: 0,
      });
      // 10 en stock − 2 asignadas al pedido − 2 de colchón.
      expect(fake().offerOf('FAL', 'MKT-POLO-1')).toMatchObject({
        stock: 6,
        priceCents: 5_900,
        externalListingId: 'FAKE-MKT-POLO-1',
      });

      const list = await http().get('/api/v1/marketplaces/orders?q=FAL-1001').set(sales()).expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          externalOrderId: 'FAL-1001',
          status: 'imported',
          totalCents: 12_800,
          buyerName: 'Rosa Quispe',
          salesOrder: expect.objectContaining({ number: 'MKT-000001', status: 'in_fulfillment' }),
        }),
      ]);
      firstOrderId = list.body.items[0].id;
      const detail = await http().get(`/api/v1/marketplaces/orders/${firstOrderId}`).set(sales()).expect(200);
      expect(detail.body.invoices).toEqual([expect.objectContaining({ docType: 'boleta' })]);
      expect(detail.body.invoices[0].number).toMatch(/^B003-\d+$/);
      expect(detail.body.receivable).toMatchObject({
        totalCents: 12_800,
        balanceCents: 12_800,
        status: 'open',
      });

      const salesOrder = await prisma().salesOrder.findFirstOrThrow({
        where: { number: 'MKT-000001' },
        include: { lines: true },
      });
      expect(salesOrder).toMatchObject({
        channel: 'marketplace',
        externalReference: 'FAL:FAL-1001',
        totalCents: 12_800n,
      });
      expect(salesOrder.lines[0]).toMatchObject({ quantity: expect.anything(), totalCents: 11_800n });
      const receivable = await prisma().receivable.findFirstOrThrow({
        where: { externalChargeId: 'FAL-1001' },
      });
      expect(receivable).toMatchObject({
        debtorKind: 'marketplace',
        pspProvider: 'fal',
        estimatedFeeCents: 1_200n,
      });
      const listed = await http().get('/api/v1/receivables?q=FAL-1001').set(sales()).expect(200);
      expect(listed.body.total).toBe(1);

      const second = await cron().expect(200);
      expect(second.body.orders).toMatchObject({ fetched: 0, imported: 0 });
      expect(second.body.offers).toMatchObject({ pushed: 0, unchanged: 1 });
    });

    it('el despacho se informa al marketplace y un pedido despachado ya no se cancela', async () => {
      const salesOrder = await prisma().salesOrder.findFirstOrThrow({ where: { number: 'MKT-000001' } });
      await http()
        .post(`/api/v1/sales/orders/${salesOrder.id}/shipments`)
        .set(admin())
        .send({ version: salesOrder.version, trackingNumber: 'GUIA-77' })
        .expect(201);
      const report = await cron().expect(200);
      expect(report.body.shipments).toEqual({ reported: 1, failed: 0 });
      expect(fake().shipmentsOf('FAL')).toEqual([
        expect.objectContaining({ externalOrderId: 'FAL-1001', trackingNumber: 'GUIA-77' }),
      ]);
      expect((await cron().expect(200)).body.shipments).toEqual({ reported: 0, failed: 0 });

      const refused = await http()
        .post(`/api/v1/marketplaces/orders/${firstOrderId}/cancel`)
        .set(sales())
        .send({ reason: 'El cliente desistió' })
        .expect(409);
      expect(refused.body.code).toBe('sales.order_already_shipped');
      const pending = await http()
        .get(`/api/v1/marketplaces/orders/${firstOrderId}`)
        .set(sales())
        .expect(200);
      expect(pending.body).toMatchObject({ status: 'imported', cancelReason: 'El cliente desistió' });
    });

    it('un pedido registrado a mano y cancelado antes de salir se anula con nota de crédito y crédito', async () => {
      const registered = await http()
        .post(`/api/v1/marketplaces/accounts/${accountId}/orders`)
        .set(sales())
        .send({ order: order({ externalOrderId: 'FAL-1002', shippingCents: 0, commissionCents: 600 }) })
        .expect(201);
      expect(registered.body.outcome).toBe('imported');
      const duplicate = await http()
        .post(`/api/v1/marketplaces/accounts/${accountId}/orders`)
        .set(sales())
        .send({ order: order({ externalOrderId: 'FAL-1002' }) })
        .expect(409);
      expect(duplicate.body.code).toBe('marketplaces.order_exists');
      const invalid = await http()
        .post(`/api/v1/marketplaces/accounts/${accountId}/orders`)
        .set(sales())
        .send({ order: { externalOrderId: 'X' } })
        .expect(422);
      expect(invalid.body.code).toBe('marketplaces.invalid_order');

      const cancelled = await http()
        .post(`/api/v1/marketplaces/orders/${registered.body.id}/cancel`)
        .set(sales())
        .send({ reason: 'Cancelado por el comprador' })
        .expect(200);
      expect(cancelled.body.outcome).toBe('cancelled');
      const detail = await http()
        .get(`/api/v1/marketplaces/orders/${registered.body.id}`)
        .set(sales())
        .expect(200);
      expect(detail.body).toMatchObject({
        status: 'cancelled',
        source: 'manual',
        salesOrder: { number: 'MKT-000002', status: 'cancelled' },
        receivable: { totalCents: 11_800, balanceCents: 0, status: 'cancelled' },
      });
      expect(detail.body.invoices.map((i: { docType: string }) => i.docType).sort()).toEqual([
        'boleta',
        'nota_credito',
      ]);
      const note = detail.body.invoices.find((i: { docType: string }) => i.docType === 'nota_credito');
      expect(note.number).toMatch(/^BC03-\d+$/);
      const reservations = await prisma().stockReservation.findMany({
        where: { externalOrderId: 'FAL:FAL-1002' },
      });
      expect(reservations.every((r) => r.status === 'released')).toBe(true);
    });

    it('un SKU sin publicación queda fallido con su motivo; pausar publica 0', async () => {
      fake().enqueueOrder(
        'FAL',
        order({
          externalOrderId: 'FAL-1003',
          lines: [{ externalSku: 'NO-EXISTE', quantity: 1, unitPriceCents: 1_000, discountCents: 0 }],
        }),
      );
      const listing = await prisma().marketplaceListing.findUniqueOrThrow({ where: { id: listingId } });
      await http()
        .put(`/api/v1/marketplaces/listings/${listingId}`)
        .set(sales())
        .send({ version: listing.version, status: 'paused', externalSku: 'MKT-POLO-1' })
        .expect(200);
      const report = await cron().expect(200);
      expect(report.body.orders).toMatchObject({ fetched: 1, failed: 1 });
      expect(fake().offerOf('FAL', 'MKT-POLO-1')?.stock).toBe(0);

      const failed = await http().get('/api/v1/marketplaces/orders?status=failed').set(sales()).expect(200);
      expect(failed.body.items).toEqual([
        expect.objectContaining({ externalOrderId: 'FAL-1003', attempts: 1, salesOrder: null }),
      ]);
      expect(failed.body.items[0].lastError).toContain('marketplaces.listing_not_found');
      const retried = await http()
        .post(`/api/v1/marketplaces/orders/${failed.body.items[0].id}/retry`)
        .set(sales())
        .expect(422);
      expect(retried.body.code).toBe('marketplaces.listing_not_found');

      const accounts = await http().get('/api/v1/marketplaces/accounts').set(sales()).expect(200);
      expect(accounts.body).toEqual([
        expect.objectContaining({
          code: 'FAL',
          hasAdapter: true,
          listings: { total: 1, failed: 0, paused: 1 },
          orders: { failed: 1, toReport: 0 },
        }),
      ]);
      await http().get(`/api/v1/marketplaces/accounts/${variantId}`).set(sales()).expect(404);
      await http().get(`/api/v1/marketplaces/orders/${variantId}`).set(sales()).expect(404);
      const failedListings = await http()
        .get(`/api/v1/marketplaces/accounts/${accountId}/listings?syncStatus=failed`)
        .set(sales())
        .expect(200);
      expect(failedListings.body.total).toBe(0);
    });

    it('la liquidación del marketplace paga su cuenta por cobrar', async () => {
      const today = limaDate(new Date());
      const settlement = {
        provider: 'fal',
        externalId: 'FAL-LQ-1',
        settlementDate: today,
        declaredNetCents: 12_800 - 1_017 - 183,
        items: [
          { kind: 'charge', chargeId: 'FAL-1001', amountCents: 12_800, feeCents: 1_017, feeTaxCents: 183 },
        ],
      };
      const registered = await http()
        .post('/api/v1/receivables/settlements')
        .set(admin())
        .send(settlement)
        .expect(201);
      expect(registered.body).toMatchObject({ status: 'matched', netCents: 11_600 });
      const detail = await http().get(`/api/v1/marketplaces/orders/${firstOrderId}`).set(sales()).expect(200);
      expect(detail.body.receivable).toMatchObject({ balanceCents: 0, status: 'paid' });
    });
  });

  describe('punto de venta (cajas, turnos con arqueo ciego, ventas POS, anulación y devolución, doc 19)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    let cashierToken = '';
    let otherCashierToken = '';
    const cashier = () => ({ Authorization: `Bearer ${cashierToken}` });
    let registerId = '';
    let sessionId = '';
    let variantId = '';
    let warehouseId = '';
    let firstSaleId = '';
    const saleId = (n: number) => `0193a1b2-c3d4-7e5f-8a6b-${String(n).padStart(12, '0')}`;
    const cashPayment = (amountCents: number, tenderedCents?: number) => ({
      medium: 'cash',
      amountCents,
      ...(tenderedCents === undefined ? {} : { tenderedCents }),
    });
    const newCashier = async (email: string, password: string) => {
      const created = await http()
        .post('/api/v1/users')
        .set(admin())
        .send({ email, fullName: `Cajero ${email}`, roles: ['cashier'] })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email, password: created.body.temporaryPassword })
        .expect(200);
      return (
        await http()
          .post('/api/v1/auth/password')
          .set({ Authorization: `Bearer ${login.body.accessToken}` })
          .send({ currentPassword: created.body.temporaryPassword, newPassword: password })
          .expect(200)
      ).body.accessToken as string;
    };
    const stockOf = async () =>
      Number(
        (
          await prisma().warehouseStock.findUniqueOrThrow({
            where: { variantId_warehouseId: { variantId, warehouseId } },
          })
        ).onHand,
      );

    it('crea la caja de la tienda y el cajero abre su turno', async () => {
      cashierToken = await newCashier('caja1@empresa.pe', 'la caja cuadra al centimo');
      otherCashierToken = await newCashier('caja2@empresa.pe', 'el vuelto se da completo');
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({
          name: 'Gorra tienda',
          kind: 'simple',
          variants: [{ sku: 'POS-GORRA-1', barcode: '7750000000014' }],
        })
        .expect(201);
      variantId = product.body.variantIds[0];
      await http()
        .put(`/api/v1/variants/${variantId}/price`)
        .set(admin())
        .send({ priceCents: 5_900, reason: 'Precio de tienda' })
        .expect(200);
      const warehouse = await http()
        .post('/api/v1/inventory/warehouses')
        .set(admin())
        .send({
          code: 'TPOS1',
          name: 'Tienda Miraflores',
          kind: 'store',
          sellsOnline: false,
          onlineBufferUnits: 0,
          priority: 1,
          isActive: true,
        })
        .expect(201);
      warehouseId = warehouse.body.id;
      await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'initial_balance',
          warehouseId,
          reference: 'Apertura tienda',
          lines: [{ variantId, quantity: 10, unitCostCents: 2_000 }],
        })
        .expect(201);

      const body = { code: 'mir01', name: 'Caja 1 Miraflores', warehouseId };
      await http().post('/api/v1/pos/registers').set(cashier()).send(body).expect(403);
      const created = await http().post('/api/v1/pos/registers').set(admin()).send(body).expect(201);
      registerId = created.body.id;
      const taken = await http().post('/api/v1/pos/registers').set(admin()).send(body).expect(409);
      expect(taken.body.code).toBe('pos.register_code_taken');

      const opened = await http()
        .post(`/api/v1/pos/registers/${registerId}/sessions`)
        .set(cashier())
        .send({ openingFloatCents: 0 })
        .expect(201);
      sessionId = opened.body.id;
      expect(opened.body).toMatchObject({
        number: expect.stringMatching(/^TUR-\d{6}$/),
        previousCashCents: 0,
      });
      const twice = await http()
        .post(`/api/v1/pos/registers/${registerId}/sessions`)
        .set({ Authorization: `Bearer ${otherCashierToken}` })
        .send({})
        .expect(409);
      expect(twice.body.code).toBe('pos.session_already_open');

      const catalog = await http()
        .get(`/api/v1/pos/registers/${registerId}/catalog?q=7750000000014`)
        .set(cashier())
        .expect(200);
      expect(catalog.body).toEqual([
        expect.objectContaining({ sku: 'POS-GORRA-1', unitPriceCents: 5_900, availableUnits: 10 }),
      ]);
      const registers = await http().get('/api/v1/pos/registers').set(cashier()).expect(200);
      expect(registers.body).toEqual([
        expect.objectContaining({ code: 'MIR01', openSession: expect.objectContaining({ id: sessionId }) }),
      ]);
    });

    it('vende con efectivo y tarjeta: pedido POS-, salida del almacén, boleta B004 y cuenta por cobrar a Niubiz', async () => {
      const sale = {
        saleId: saleId(1),
        invoiceKind: 'boleta',
        lines: [{ variantId, quantity: 2, discountPercent: '10' }],
        payments: [
          cashPayment(5_620, 6_000),
          {
            medium: 'card',
            provider: 'niubiz',
            amountCents: 5_000,
            operationNumber: 'NB-1001',
            cardLast4: '4242',
          },
        ],
      };
      const sold = await http()
        .post(`/api/v1/pos/sessions/${sessionId}/sales`)
        .set(cashier())
        .send(sale)
        .expect(201);
      expect(sold.body).toMatchObject({
        number: expect.stringMatching(/^POS-\d{6}$/),
        status: 'completed',
        totalCents: 10_620,
        changeCents: 380,
      });
      firstSaleId = sold.body.id;
      const repeated = await http()
        .post(`/api/v1/pos/sessions/${sessionId}/sales`)
        .set(cashier())
        .send(sale)
        .expect(201);
      expect(repeated.body).toMatchObject({ id: firstSaleId, number: sold.body.number });
      expect(await stockOf()).toBe(8);

      const order = await prisma().salesOrder.findFirstOrThrow({
        where: { number: sold.body.number },
        include: { lines: true },
      });
      expect(order).toMatchObject({
        channel: 'pos',
        status: 'shipped',
        customerId: null,
        externalReference: sold.body.number,
        totalCents: 10_620n,
        taxCents: 1_620n,
      });
      expect(Number(order.lines[0]!.quantityShipped)).toBe(2);
      const detail = await http().get(`/api/v1/pos/sales/${firstSaleId}`).set(cashier()).expect(200);
      expect(detail.body).toMatchObject({
        customer: { documentNumber: '00000000', name: 'CLIENTES VARIOS' },
        invoices: [
          expect.objectContaining({ docType: 'boleta', number: expect.stringMatching(/^B004-\d+$/) }),
        ],
        payments: [
          expect.objectContaining({ medium: 'cash', tenderedCents: 6_000 }),
          expect.objectContaining({ medium: 'card', provider: 'niubiz', cardLast4: '4242' }),
        ],
      });
      const receivable = await prisma().receivable.findFirstOrThrow({
        where: { externalChargeId: 'NB-1001' },
      });
      expect(receivable).toMatchObject({ debtorKind: 'psp', pspProvider: 'niubiz', totalCents: 5_000n });
      const list = await http().get(`/api/v1/pos/sales?q=NB-1001`).set(cashier()).expect(200);
      expect(list.body.total).toBe(1);
    });

    it('rechaza descuentos sobre la política, factura sin RUC, operaciones repetidas y falta de stock', async () => {
      const send = (body: Record<string, unknown>, expected: number) =>
        http()
          .post(`/api/v1/pos/sessions/${sessionId}/sales`)
          .set(cashier())
          .send({
            invoiceKind: 'boleta',
            lines: [{ variantId, quantity: 1 }],
            payments: [cashPayment(5_900)],
            ...body,
          })
          .expect(expected);
      expect(
        (await send({ saleId: saleId(90), lines: [{ variantId, quantity: 1, discountPercent: '15' }] }, 422))
          .body.code,
      ).toBe('pos.discount_exceeds_policy');
      expect((await send({ saleId: saleId(91), invoiceKind: 'factura' }, 422)).body.code).toBe(
        'pos.buyer_required',
      );
      expect(
        (
          await send(
            {
              saleId: saleId(92),
              payments: [
                { medium: 'card', provider: 'niubiz', amountCents: 5_900, operationNumber: 'NB-1001' },
              ],
            },
            409,
          )
        ).body.code,
      ).toBe('pos.operation_number_taken');
      expect(
        (
          await send(
            {
              saleId: saleId(93),
              buyer: { documentType: 'dni', documentNumber: '44556677', name: 'Rosa Quispe' },
              lines: [{ variantId, quantity: 20 }],
              payments: [cashPayment(118_000)],
            },
            422,
          )
        ).body.code,
      ).toBe('inventory.insufficient_stock');
      expect((await send({ saleId: saleId(94), payments: [cashPayment(5_000)] }, 422)).body.code).toBe(
        'pos.payments_mismatch',
      );
      await http()
        .post(`/api/v1/pos/sessions/${sessionId}/sales`)
        .set({ Authorization: `Bearer ${otherCashierToken}` })
        .send({
          saleId: saleId(95),
          invoiceKind: 'boleta',
          lines: [{ variantId, quantity: 1 }],
          payments: [cashPayment(5_900)],
        })
        .expect(422);
      expect(await stockOf()).toBe(8);
    });

    it('anula una venta en su turno y devuelve parte de otra con nota de crédito 07', async () => {
      const second = await http()
        .post(`/api/v1/pos/sessions/${sessionId}/sales`)
        .set(cashier())
        .send({
          saleId: saleId(2),
          invoiceKind: 'boleta',
          buyer: { documentType: 'dni', documentNumber: '44556677', name: 'Rosa Quispe' },
          lines: [{ variantId, quantity: 1 }],
          payments: [{ medium: 'wallet', provider: 'yape', amountCents: 5_900, operationNumber: 'YP-555' }],
        })
        .expect(201);
      expect(await stockOf()).toBe(7);
      const voided = await http()
        .post(`/api/v1/pos/sales/${second.body.id}/returns`)
        .set(cashier())
        .send({ kind: 'void', sessionId, reason: 'Cobro duplicado' })
        .expect(201);
      expect(voided.body).toMatchObject({
        status: 'completed',
        amountCents: 5_900,
        number: expect.stringMatching(/^DPOS-/),
      });
      expect(await stockOf()).toBe(8);
      const again = await http()
        .post(`/api/v1/pos/sales/${second.body.id}/returns`)
        .set(cashier())
        .send({ kind: 'void', sessionId, reason: 'Otra vez' })
        .expect(422);
      expect(again.body.code).toBe('pos.sale_has_returns');
      const yape = await prisma().receivable.findFirstOrThrow({ where: { externalChargeId: 'YP-555' } });
      expect(yape).toMatchObject({ pspProvider: 'yape', creditedCents: 5_900n });
      const voidedSale = await http().get(`/api/v1/pos/sales/${second.body.id}`).set(cashier()).expect(200);
      expect(voidedSale.body.invoices.map((i: { docType: string }) => i.docType).sort()).toEqual([
        'boleta',
        'nota_credito',
      ]);

      const line = (await http().get(`/api/v1/pos/sales/${firstSaleId}`).set(cashier()).expect(200)).body
        .lines[0];
      const tooMany = await http()
        .post(`/api/v1/pos/sales/${firstSaleId}/returns`)
        .set(cashier())
        .send({
          kind: 'return',
          sessionId,
          reason: 'Talla',
          lines: [{ salesOrderLineId: line.salesOrderLineId, quantity: 3 }],
        })
        .expect(422);
      expect(tooMany.body.code).toBe('pos.quantity_exceeds_sold');
      const returned = await http()
        .post(`/api/v1/pos/sales/${firstSaleId}/returns`)
        .set(cashier())
        .send({
          kind: 'return',
          sessionId,
          reason: 'Costura abierta',
          lines: [{ salesOrderLineId: line.salesOrderLineId, quantity: 1, toStatus: 'damaged' }],
          refunds: [{ medium: 'cash', amountCents: 5_310 }],
        })
        .expect(201);
      expect(returned.body).toMatchObject({ status: 'completed', amountCents: 5_310 });
      const note = await prisma().invoice.findFirstOrThrow({
        where: { externalReference: `pos-return:${returned.body.id}` },
      });
      expect(note).toMatchObject({ docType: 'nota_credito', totalCents: 5_310n });
      expect(note.series).toBe('BC04');
      const balance = await prisma().warehouseStock.findUniqueOrThrow({
        where: { variantId_warehouseId: { variantId, warehouseId } },
      });
      expect([Number(balance.onHand), Number(balance.blocked)]).toEqual([9, 1]);
      const returns = await http()
        .get(`/api/v1/pos/returns?saleId=${firstSaleId}`)
        .set(cashier())
        .expect(200);
      expect(returns.body.items).toEqual([
        expect.objectContaining({
          kind: 'return',
          lines: [expect.objectContaining({ toStatus: 'damaged' })],
        }),
      ]);
    });

    it('cierra con arqueo ciego, deja el efectivo en la caja y contabiliza el turno', async () => {
      const movement = await http()
        .post(`/api/v1/pos/sessions/${sessionId}/movements`)
        .set(cashier())
        .send({ kind: 'pay_out', amountCents: 50_000, reason: 'Retiro grande' })
        .expect(422);
      expect(movement.body.code).toBe('pos.insufficient_cash');
      await http()
        .post(`/api/v1/pos/sessions/${sessionId}/movements`)
        .set(cashier())
        .send({ kind: 'pay_in', amountCents: 1_000, reason: 'Sencillo del banco' })
        .expect(201);
      const open = await http().get(`/api/v1/pos/sessions/${sessionId}`).set(cashier()).expect(200);
      expect(open.body).toMatchObject({ closing: null, sales: { count: 2 }, returns: { count: 2 } });

      // Esperado: 5 620 en efectivo − 5 310 devueltos + 1 000 de ingreso = 1 310.
      const short = await http()
        .post(`/api/v1/pos/sessions/${sessionId}/close`)
        .set(cashier())
        .send({ version: open.body.version, countedCashCents: 1_300 })
        .expect(422);
      expect(short.body.code).toBe('pos.closing_notes_required');
      await http()
        .post(`/api/v1/pos/sessions/${sessionId}/close`)
        .set({ Authorization: `Bearer ${otherCashierToken}` })
        .send({ version: open.body.version, countedCashCents: 1_310 })
        .expect(422);
      await http()
        .post(`/api/v1/pos/sessions/${sessionId}/close`)
        .set(cashier())
        .send({
          version: open.body.version,
          countedCashCents: 1_300,
          depositCents: 1_000,
          notes: 'Faltan 10 céntimos de vuelto',
        })
        .expect(200);
      const closed = await http().get(`/api/v1/pos/sessions/${sessionId}`).set(cashier()).expect(200);
      expect(closed.body.closing).toMatchObject({
        expectedCashCents: 1_310,
        countedCashCents: 1_300,
        differenceCents: -10,
        depositCents: 1_000,
      });
      const register = await http().get(`/api/v1/pos/registers/${registerId}`).set(cashier()).expect(200);
      expect(register.body).toMatchObject({ cashOnHandCents: 300, openSession: null });
      const afterClose = await http()
        .post(`/api/v1/pos/sessions/${sessionId}/sales`)
        .set(cashier())
        .send({
          saleId: saleId(3),
          invoiceKind: 'boleta',
          lines: [{ variantId, quantity: 1 }],
          payments: [cashPayment(5_900)],
        })
        .expect(409);
      expect(afterClose.body.code).toBe('pos.session_closed');

      await http().post('/api/v1/accounting/generation').set(admin()).expect(200);
      const entry = await prisma().journalEntry.findFirstOrThrow({
        where: { sourceType: 'pos_session', sourceId: sessionId },
        include: { lines: true },
      });
      const sum = (side: 'debitCents' | 'creditCents') =>
        entry.lines.reduce((acc, l) => acc + Number(l[side]), 0);
      expect(sum('debitCents')).toBe(sum('creditCents'));
      const byAccount = (code: string) =>
        entry.lines
          .filter((l) => l.accountCode === code)
          .reduce((acc, l) => acc + Number(l.debitCents) - Number(l.creditCents), 0);
      // 16824: ventas (10 620 + 5 900) − devoluciones (5 900 + 5 310) = 5 310 al haber.
      expect(byAccount('16824')).toBe(-5_310);
      // 16825: Niubiz 5 000 (Yape se anuló).
      expect(byAccount('16825')).toBe(5_000);
      expect(byAccount('6599')).toBe(10);
      expect(byAccount('1031')).toBe(0);

      await http().get('/api/v1/internal/pos/retry').expect(401);
      const retry = await http()
        .get('/api/v1/internal/pos/retry')
        .set('Authorization', `Bearer ${CRON_SECRET}`)
        .expect(200);
      expect(retry.body).toEqual({
        sales: { completed: 0, pending: 0 },
        returns: { completed: 0, pending: 0 },
      });
    });

    it('segundo turno: lista propia, factura con RUC, devolución de una venta de otro turno y consultas', async () => {
      const list = await prisma().priceList.create({
        data: { code: 'TIENDA', name: 'Precios de tienda', pricesIncludeTax: true },
      });
      await prisma().priceListEntry.create({
        data: {
          priceListId: list.id,
          variantId,
          minQuantity: 1,
          priceCents: 5_000n,
          minimumPriceCents: 4_000n,
        },
      });
      const register = await http().get(`/api/v1/pos/registers/${registerId}`).set(cashier()).expect(200);
      const settings = { name: 'Caja 1 Miraflores', warehouseId, priceListId: list.id };
      const stale = await http()
        .put(`/api/v1/pos/registers/${registerId}`)
        .set(admin())
        .send({ ...settings, version: register.body.version + 5 })
        .expect(409);
      expect(stale.body.code).toBe('pos.version_mismatch');
      await http()
        .put(`/api/v1/pos/registers/${registerId}`)
        .set(admin())
        .send({ ...settings, version: register.body.version })
        .expect(200);

      const opened = await http()
        .post(`/api/v1/pos/registers/${registerId}/sessions`)
        .set(cashier())
        .send({ openingFloatCents: 300 })
        .expect(201);
      expect(opened.body).toMatchObject({ previousCashCents: 300 });
      const byName = await http()
        .get(`/api/v1/pos/registers/${registerId}/catalog?q=gorra&limit=5`)
        .set(cashier())
        .expect(200);
      expect(byName.body).toEqual([expect.objectContaining({ sku: 'POS-GORRA-1', unitPriceCents: 5_000 })]);

      const invoiced = await http()
        .post(`/api/v1/pos/sessions/${opened.body.id}/sales`)
        .set(cashier())
        .send({
          saleId: saleId(4),
          invoiceKind: 'factura',
          buyer: {
            documentType: 'ruc',
            documentNumber: '20100070970',
            name: 'Comercial Andina S.A.C.',
            fiscalAddress: 'Av. Arequipa 1200, Lima',
            email: 'compras@andina.pe',
          },
          lines: [{ variantId, quantity: 1 }],
          payments: [
            {
              medium: 'card',
              provider: 'izipay',
              amountCents: 5_000,
              operationNumber: 'IZ-1',
              cardBrand: 'MC',
            },
          ],
        })
        .expect(201);
      expect(invoiced.body).toMatchObject({ status: 'completed', totalCents: 5_000 });
      const detail = await http().get(`/api/v1/pos/sales/${invoiced.body.id}`).set(cashier()).expect(200);
      expect(detail.body.invoices).toEqual([
        expect.objectContaining({ docType: 'factura', number: expect.stringMatching(/^F004-\d+$/) }),
      ]);

      // La venta del turno anterior se devuelve en este (misma caja), no se anula.
      const voidLater = await http()
        .post(`/api/v1/pos/sales/${firstSaleId}/returns`)
        .set(cashier())
        .send({ kind: 'void', sessionId: opened.body.id, reason: 'Ya no' })
        .expect(422);
      expect(voidLater.body.code).toBe('pos.void_other_session');
      const first = (await http().get(`/api/v1/pos/sales/${firstSaleId}`).set(cashier()).expect(200)).body;
      const line = first.lines[0];
      const card = first.payments.find((p: { medium: string }) => p.medium === 'card');
      const foreign = await http()
        .post(`/api/v1/pos/sales/${firstSaleId}/returns`)
        .set(cashier())
        .send({
          kind: 'return',
          sessionId: opened.body.id,
          reason: 'No le quedó',
          lines: [{ salesOrderLineId: line.salesOrderLineId, quantity: 1 }],
          refunds: [{ medium: 'card', paymentId: detail.body.payments[0].id, amountCents: 5_310 }],
        })
        .expect(422);
      expect(foreign.body.code).toBe('pos.invalid_refund');
      const returned = await http()
        .post(`/api/v1/pos/sales/${firstSaleId}/returns`)
        .set(cashier())
        .send({
          kind: 'return',
          sessionId: opened.body.id,
          reason: 'No le quedó',
          lines: [{ salesOrderLineId: line.salesOrderLineId, quantity: 1 }],
          refunds: [{ medium: 'card', paymentId: card.id, amountCents: 5_310 }],
        })
        .expect(422);
      expect(returned.body.code).toBe('pos.refund_exceeds_payment');
      const shortOfCash = await http()
        .post(`/api/v1/pos/sales/${firstSaleId}/returns`)
        .set(cashier())
        .send({
          kind: 'return',
          sessionId: opened.body.id,
          reason: 'No le quedó',
          lines: [{ salesOrderLineId: line.salesOrderLineId, quantity: 1 }],
          refunds: [{ medium: 'cash', amountCents: 5_310 }],
        })
        .expect(422);
      expect(shortOfCash.body.code).toBe('pos.insufficient_cash');
      await http()
        .post(`/api/v1/pos/sessions/${opened.body.id}/movements`)
        .set(cashier())
        .send({ kind: 'pay_in', amountCents: 1_000, reason: 'Sencillo del banco' })
        .expect(201);
      const done = await http()
        .post(`/api/v1/pos/sales/${firstSaleId}/returns`)
        .set(cashier())
        .send({
          kind: 'return',
          sessionId: opened.body.id,
          reason: 'No le quedó',
          lines: [{ salesOrderLineId: line.salesOrderLineId, quantity: 1 }],
          refunds: [
            { medium: 'card', paymentId: card.id, amountCents: 5_000 },
            { medium: 'cash', amountCents: 310 },
          ],
        })
        .expect(201);
      expect(done.body).toMatchObject({ status: 'completed', amountCents: 5_310 });
      const niubiz = await prisma().receivable.findFirstOrThrow({ where: { externalChargeId: 'NB-1001' } });
      expect(niubiz.creditedCents).toBe(5_000n);

      // Reintentos de lo ya completado, consultas y 404.
      expect(
        (await http().post(`/api/v1/pos/sales/${firstSaleId}/retry`).set(cashier()).expect(200)).body,
      ).toEqual({
        id: firstSaleId,
        status: 'completed',
        pendingReason: null,
      });
      expect(
        (await http().post(`/api/v1/pos/returns/${done.body.id}/retry`).set(cashier()).expect(200)).body
          .status,
      ).toBe('completed');
      const one = await http().get(`/api/v1/pos/returns/${done.body.id}`).set(cashier()).expect(200);
      expect(one.body).toMatchObject({ kind: 'return', amountCents: 5_310 });
      const sessions = await http()
        .get(`/api/v1/pos/sessions?registerId=${registerId}&status=closed`)
        .set(cashier())
        .expect(200);
      expect(sessions.body.items.map((s: { id: string }) => s.id)).toEqual([sessionId]);
      const completed = await http()
        .get(`/api/v1/pos/sales?sessionId=${opened.body.id}&status=completed&q=Andina`)
        .set(cashier())
        .expect(200);
      expect(completed.body.total).toBe(1);
      const returns = await http()
        .get(`/api/v1/pos/returns?sessionId=${opened.body.id}&status=completed`)
        .set(cashier())
        .expect(200);
      expect(returns.body.total).toBe(1);
      const missing = '0193a1b2-c3d4-7e5f-8a6b-ffffffffffff';
      await http().get(`/api/v1/pos/registers/${missing}`).set(cashier()).expect(404);
      await http().get(`/api/v1/pos/sessions/${missing}`).set(cashier()).expect(404);
      await http().get(`/api/v1/pos/sales/${missing}`).set(cashier()).expect(404);
      await http().get(`/api/v1/pos/returns/${missing}`).set(cashier()).expect(404);
      expect(
        (await http().post(`/api/v1/pos/sales/${missing}/retry`).set(cashier()).expect(404)).body.code,
      ).toBe('pos.sale_not_found');

      // Esperado: 300 que quedaron + 1 000 de ingreso − 310 devueltos = 990; lo cierra un supervisor.
      const z = await http().get(`/api/v1/pos/sessions/${opened.body.id}`).set(cashier()).expect(200);
      await http()
        .post(`/api/v1/pos/sessions/${opened.body.id}/close`)
        .set(admin())
        .send({ version: z.body.version, countedCashCents: 990 })
        .expect(200);
      const after = await http().get(`/api/v1/pos/registers/${registerId}`).set(cashier()).expect(200);
      expect(after.body).toMatchObject({ cashOnHandCents: 990, openSession: null });
    });

    it('referencias que no existen, productos sin precio y listados sin filtros', async () => {
      const missing = '0193a1b2-c3d4-7e5f-8a6b-eeeeeeeeeeee';
      const expectCode = async (req: request.Test, status: number, code: string) =>
        expect((await req.expect(status)).body.code).toBe(code);
      await expectCode(
        http()
          .post('/api/v1/pos/registers')
          .set(admin())
          .send({ code: 'MIR02', name: 'Caja 2', warehouseId: missing }),
        422,
        'pos.warehouse_not_found',
      );
      await expectCode(
        http()
          .post('/api/v1/pos/registers')
          .set(admin())
          .send({ code: 'MIR02', name: 'Caja 2', warehouseId, priceListId: missing }),
        422,
        'pos.price_list_not_found',
      );
      await expectCode(
        http()
          .put(`/api/v1/pos/registers/${missing}`)
          .set(admin())
          .send({ version: 0, name: 'X caja', warehouseId }),
        404,
        'pos.register_not_found',
      );
      await expectCode(
        http().post(`/api/v1/pos/registers/${missing}/sessions`).set(cashier()).send({}),
        404,
        'pos.register_not_found',
      );
      await http().get(`/api/v1/pos/registers/${missing}/catalog?q=x`).set(cashier()).expect(404);
      await expectCode(
        http()
          .post(`/api/v1/pos/sessions/${missing}/movements`)
          .set(cashier())
          .send({ kind: 'pay_in', amountCents: 100, reason: 'Sencillo' }),
        404,
        'pos.session_not_found',
      );
      await expectCode(
        http()
          .post(`/api/v1/pos/sessions/${missing}/close`)
          .set(cashier())
          .send({ version: 0, countedCashCents: 0 }),
        404,
        'pos.session_not_found',
      );
      await expectCode(
        http()
          .post(`/api/v1/pos/sessions/${missing}/sales`)
          .set(cashier())
          .send({
            saleId: saleId(5),
            invoiceKind: 'boleta',
            lines: [{ variantId, quantity: 1 }],
            payments: [cashPayment(5_000)],
          }),
        404,
        'pos.session_not_found',
      );
      await expectCode(
        http()
          .post(`/api/v1/pos/sales/${missing}/returns`)
          .set(cashier())
          .send({ kind: 'void', sessionId, reason: 'No existe' }),
        404,
        'pos.sale_not_found',
      );
      await expectCode(
        http().post(`/api/v1/pos/returns/${missing}/retry`).set(cashier()),
        404,
        'pos.return_not_found',
      );

      // Un producto sin precio aparece en el catálogo sin precio y no se vende.
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({ name: 'Llavero tienda', kind: 'simple', variants: [{ sku: 'POS-LLAVERO-1' }] })
        .expect(201);
      const noPrice = product.body.variantIds[0] as string;
      await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'initial_balance',
          warehouseId,
          reference: 'Apertura llaveros',
          lines: [{ variantId: noPrice, quantity: 3, unitCostCents: 500 }],
        })
        .expect(201);
      const catalog = await http()
        .get(`/api/v1/pos/registers/${registerId}/catalog?q=POS-LLAVERO-1`)
        .set(cashier())
        .expect(200);
      expect(catalog.body).toEqual([expect.objectContaining({ sku: 'POS-LLAVERO-1', unitPriceCents: null })]);
      const none = await http()
        .get(`/api/v1/pos/registers/${registerId}/catalog?q=zzz-nada`)
        .set(cashier())
        .expect(200);
      expect(none.body).toEqual([]);
      const opened = await http()
        .post(`/api/v1/pos/registers/${registerId}/sessions`)
        .set(cashier())
        .send({})
        .expect(201);
      await expectCode(
        http()
          .post(`/api/v1/pos/sessions/${opened.body.id}/sales`)
          .set(cashier())
          .send({
            saleId: saleId(6),
            invoiceKind: 'boleta',
            lines: [{ variantId: noPrice, quantity: 1 }],
            payments: [cashPayment(500)],
          }),
        422,
        'pos.variant_without_price',
      );

      const sessions = await http().get('/api/v1/pos/sessions').set(cashier()).expect(200);
      expect(sessions.body.total).toBe(3);
      const sales = await http().get('/api/v1/pos/sales').set(cashier()).expect(200);
      expect(sales.body.total).toBe(3);
      const returns = await http().get('/api/v1/pos/returns').set(cashier()).expect(200);
      expect(returns.body.total).toBe(3);
      const z = await http().get(`/api/v1/pos/sessions/${opened.body.id}`).set(cashier()).expect(200);
      await http()
        .post(`/api/v1/pos/sessions/${opened.body.id}/close`)
        .set(cashier())
        .send({ version: z.body.version, countedCashCents: 990, depositCents: 990 })
        .expect(200);
    });
  });

  describe('importaciones (expediente, DAM pagada y conciliada, liquidación que revaloriza el stock, doc 20)', () => {
    const prisma = () => app.get(PrismaService);
    const admin = () => ({ Authorization: `Bearer ${adminToken}` });
    let managerToken = '';
    const manager = () => ({ Authorization: `Bearer ${managerToken}` });
    const today = () => limaDate(new Date());
    let supplierId = '';
    let variantId = '';
    let warehouseId = '';
    let orderId = '';
    let orderLineId = '';
    let fileId = '';
    let declarationId = '';
    let bankAccountId = '';
    let freightInvoiceId = '';
    let liquidationId = '';

    async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const value = await read();
        if (done(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return read();
    }
    const fileOf = async () =>
      (await http().get(`/api/v1/customs/files/${fileId}`).set(admin()).expect(200)).body;
    const orderOf = async () =>
      (await http().get(`/api/v1/purchasing/orders/${orderId}`).set(admin()).expect(200)).body;
    const approve = async (requestId: string) =>
      http()
        .post(`/api/v1/approvals/requests/${requestId}/approve`)
        .set(manager())
        .send({ version: 0 })
        .expect(200);

    it('compra al exterior: proveedor extranjero, OC en dólares FOB aprobada y enviada', async () => {
      managerToken = (
        await http()
          .post('/api/v1/auth/login')
          .send({
            email: 'gerente@empresa.pe',
            password: 'el condor pasa por el valle',
          })
          .expect(200)
      ).body.accessToken;
      await prisma().exchangeRate.upsert({
        where: {
          date_currency_source: {
            date: new Date(`${today()}T00:00:00Z`),
            currency: 'USD',
            source: 'sunat',
          },
        },
        create: {
          date: new Date(`${today()}T00:00:00Z`),
          currency: 'USD',
          source: 'sunat',
          buy: '3.740000',
          sell: '3.750000',
        },
        update: { buy: '3.740000', sell: '3.750000' },
      });
      const supplier = await http()
        .post('/api/v1/purchasing/suppliers')
        .set(admin())
        .send({
          documentType: 'foreign_tax_id',
          documentNumber: '91440300MA5IMP01',
          legalName: 'Shenzhen Toys Co. Ltd.',
          kind: 'non_domiciled',
          country: 'CN',
          currency: 'USD',
        })
        .expect(201);
      supplierId = supplier.body.id;
      await http()
        .put(`/api/v1/purchasing/suppliers/${supplierId}/status`)
        .set(admin())
        .send({ version: 0, status: 'active' })
        .expect(200);
      const product = await http()
        .post('/api/v1/products')
        .set(admin())
        .send({
          name: 'Peluche importado',
          kind: 'simple',
          variants: [{ sku: 'IMP-PELUCHE-1' }],
        })
        .expect(201);
      variantId = product.body.variantIds[0];
      const warehouses = await http().get('/api/v1/inventory/warehouses').set(admin()).expect(200);
      warehouseId = warehouses.body.find((w: { code: string }) => w.code === 'ALM01').id;

      await http()
        .post('/api/v1/purchasing/orders')
        .set(admin())
        .send({
          supplierId,
          warehouseId,
          incoterm: 'XYZ',
          lines: [{ variantId, quantity: 1, unitPrice: '1' }],
        })
        .expect(422);
      const created = await http()
        .post('/api/v1/purchasing/orders')
        .set(admin())
        .send({
          supplierId,
          warehouseId,
          currency: 'USD',
          exchangeRate: '3.75',
          incoterm: 'FOB',
          lines: [{ variantId, quantity: 10, unitPrice: '10', taxCategory: 'inafecto' }],
        })
        .expect(201);
      orderId = created.body.id;
      const draft = await orderOf();
      expect(draft).toMatchObject({
        currency: 'USD',
        incoterm: 'FOB',
        totalCents: 10_000,
      });
      orderLineId = draft.lines[0].id;
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/submit`)
        .set(admin())
        .send({ version: 0 })
        .expect(200);
      await approve((await orderOf()).approval.requestId);
      await eventually(orderOf, (body) => body.status === 'approved');
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/send`)
        .set(admin())
        .send({ version: 2 })
        .expect(200);
    });

    it('abre el expediente con la OC, que no puede estar en otro, y toma su incoterm', async () => {
      const opened = await http()
        .post('/api/v1/customs/files')
        .set(admin())
        .send({
          supplierId,
          purchaseOrderIds: [orderId],
          transportMode: 'sea',
          transportDocument: 'MAEU123456789',
        })
        .expect(201);
      expect(opened.body).toMatchObject({
        number: expect.stringMatching(/^IMP-\d{6}$/),
        status: 'open',
        version: 0,
      });
      fileId = opened.body.id;
      const other = await http()
        .post('/api/v1/customs/files')
        .set(admin())
        .send({ supplierId, purchaseOrderIds: [orderId], transportMode: 'air' })
        .expect(422);
      expect(other.body.code).toBe('customs.order_in_other_file');
      const file = await fileOf();
      expect(file).toMatchObject({
        incoterm: 'FOB',
        warehouse: { id: warehouseId, code: 'ALM01' },
        orders: [{ id: orderId, incoterm: 'FOB' }],
        ordersClosed: false,
      });
      const list = await http().get('/api/v1/customs/files?q=MAEU123').set(admin()).expect(200);
      expect(list.body).toMatchObject({
        total: 1,
        items: [{ id: fileId, orders: 1 }],
      });
      await http().get('/api/v1/customs/files').set(manager()).expect(200);
    });

    it('registra la DAM con sus derechos como gasto y las facturas del exterior', async () => {
      const dam = await http()
        .post(`/api/v1/customs/files/${fileId}/declarations`)
        .set(admin())
        .send({
          number: '118-2026-10-990001',
          declaredOn: today(),
          exchangeRate: '3.75',
          fobUsdCents: 10_000,
          freightUsdCents: 2_000,
          insuranceUsdCents: 100,
          adValoremCents: 2_500,
          igvCents: 7_500,
          ipmCents: 940,
          perceptionCents: 3_000,
          feesCents: 1_000,
        })
        .expect(201);
      expect(dam.body).toMatchObject({
        status: 'registered',
        totalCents: 14_940,
        dutyCostId: expect.any(String),
      });
      declarationId = dam.body.id;

      const goods = await http()
        .post('/api/v1/payables/invoices/foreign')
        .set(admin())
        .send({
          supplierId,
          number: 'ci-2026-001',
          issueDate: today(),
          currency: 'USD',
          purchaseOrderId: orderId,
          lineMapping: [{ lineNumber: 1, purchaseOrderLineId: orderLineId }],
          lines: [{ description: 'Peluche', quantity: '10', unitValue: '10' }],
        })
        .expect(201);
      expect(goods.body).toMatchObject({ number: 'EXT-CI-2026-001' });
      const freight = await http()
        .post('/api/v1/payables/invoices/foreign')
        .set(admin())
        .send({
          supplierId,
          number: 'FRT-77',
          issueDate: today(),
          currency: 'USD',
          expenseCategoryCode: 'import_freight',
          lines: [{ description: 'Ocean freight', quantity: '1', unitValue: '20' }],
        })
        .expect(201);
      expect(freight.body).toMatchObject({
        matchStatus: 'not_required',
        approval: 'pending',
      });
      freightInvoiceId = freight.body.id;
      const row = await prisma().supplierInvoice.findUniqueOrThrow({
        where: { id: freightInvoiceId },
      });
      expect(row).toMatchObject({
        docType: 'non_domiciled',
        series: 'EXT',
        igvCents: 0n,
      });
      const request = await prisma().approvalRequest.findFirstOrThrow({
        where: { documentType: 'supplier_invoice', documentId: freightInvoiceId },
      });
      await approve(request.id);

      const domestic = await prisma().supplier.findFirstOrThrow({
        where: { country: 'PE', status: 'active' },
      });
      const notForeign = await http()
        .post('/api/v1/payables/invoices/foreign')
        .set(admin())
        .send({
          supplierId: domestic.id,
          number: 'X-1',
          issueDate: today(),
          currency: 'PEN',
          lines: [{ description: 'Algo', quantity: '1', unitValue: '1' }],
        })
        .expect(422);
      expect(notForeign.body.code).toBe('payables.supplier_not_foreign');

      const tooMuch = await http()
        .post(`/api/v1/customs/files/${fileId}/costs`)
        .set(admin())
        .send({
          supplierInvoiceId: freightInvoiceId,
          concept: 'freight',
          description: 'Flete Shanghái-Callao',
          basis: 'value',
          amountCents: 2_001,
        })
        .expect(422);
      expect(tooMuch.body.code).toBe('customs.amount_exceeds_invoice');
      const cost = await http()
        .post(`/api/v1/customs/files/${fileId}/costs`)
        .set(admin())
        .send({
          supplierInvoiceId: freightInvoiceId,
          concept: 'freight',
          description: 'Flete Shanghái-Callao',
          basis: 'value',
        })
        .expect(201);
      expect(cost.body).toMatchObject({
        currency: 'USD',
        amountCents: 2_000,
        amountPenCents: 7_500,
      });
      const file = await fileOf();
      expect(file.pendingCostsCents).toBe(3_500 + 7_500);
      expect(file.costs.map((c: { concept: string }) => c.concept).sort()).toEqual([
        'customs_duties',
        'freight',
      ]);
    });

    it('no liquida hasta recibir todo; avisa lo recibido sin liquidar', async () => {
      const early = await http()
        .post(`/api/v1/customs/files/${fileId}/liquidations`)
        .set(admin())
        .send({ version: 0 })
        .expect(422);
      expect(early.body.code).toBe('customs.orders_not_received');
      await http()
        .post(`/api/v1/purchasing/orders/${orderId}/receipts`)
        .set(admin())
        .send({
          version: (await orderOf()).version,
          supplierGuideSeries: 'T001',
          supplierGuideNumber: '9001',
          lines: [{ orderLineId, quantityReceived: 10 }],
        })
        .expect(201);
      const valuation = await prisma().stockValuation.findUniqueOrThrow({
        where: { variantId },
      });
      expect([Number(valuation.quantity), valuation.totalValueCents]).toEqual([10, 37_500n]);
      expect((await fileOf()).ordersClosed).toBe(true);
      const alerts = await http().get('/api/v1/staff-alerts').set(admin()).expect(200);
      expect(alerts.body.alerts).toContainEqual(
        expect.objectContaining({
          code: 'customs.pending_liquidation',
          count: 1,
        }),
      );

      // Se pierden 4 unidades antes de liquidar: esa parte del costo va al costo de ventas.
      const shrinkage = await http()
        .post('/api/v1/inventory/documents')
        .set(admin())
        .send({
          type: 'shrinkage',
          warehouseId,
          reason: 'Merma en almacén',
          lines: [{ variantId, quantity: 4 }],
        })
        .expect(201);
      await approve(shrinkage.body.approvalRequestId);
      await eventually(
        () => prisma().stockValuation.findUniqueOrThrow({ where: { variantId } }),
        (row) => Number(row.quantity) === 6,
      );
    });

    it('liquida: reparte los gastos, revaloriza lo que queda y manda el resto al costo de ventas', async () => {
      const liquidated = await http()
        .post(`/api/v1/customs/files/${fileId}/liquidations`)
        .set(admin())
        .send({ version: 0 })
        .expect(201);
      expect(liquidated.body).toMatchObject({
        number: expect.stringMatching(/^LIQ-\d{6}$/),
        sequence: 1,
        totalCents: 11_000,
        inventoryCents: 6_600,
        costOfSalesCents: 4_400,
      });
      liquidationId = liquidated.body.id;
      const valuation = await prisma().stockValuation.findUniqueOrThrow({
        where: { variantId },
      });
      expect([Number(valuation.quantity), valuation.totalValueCents]).toEqual([6, 22_500n + 6_600n]);
      const document = await prisma().inventoryDocument.findUniqueOrThrow({
        where: { id: liquidated.body.inventoryDocumentId },
        include: { lines: true },
      });
      expect(document).toMatchObject({
        type: 'cost_revaluation',
        status: 'posted',
      });
      expect(document.lines[0]).toMatchObject({
        direction: 'none',
        valueCents: 11_000n,
      });

      const detail = await http()
        .get(`/api/v1/customs/liquidations/${liquidationId}`)
        .set(admin())
        .expect(200);
      expect(detail.body.lines).toEqual([
        expect.objectContaining({
          sku: 'IMP-PELUCHE-1',
          quantity: 10,
          valueCents: 37_500,
          allocatedCents: 11_000,
          inventoryCents: 6_600,
          costOfSalesCents: 4_400,
          unitAddedCents: 1_100,
        }),
      ]);
      const file = await fileOf();
      expect(file).toMatchObject({
        status: 'liquidated',
        pendingCostsCents: 0,
        liquidatedCents: 11_000,
      });
      const again = await http()
        .post(`/api/v1/customs/files/${fileId}/liquidations`)
        .set(admin())
        .send({ version: file.version })
        .expect(422);
      expect(again.body.code).toBe('customs.nothing_to_liquidate');
      const removed = await http()
        .delete(`/api/v1/customs/files/${fileId}/costs/${file.costs[0].id}`)
        .set(admin())
        .expect(409);
      expect(removed.body.code).toBe('customs.cost_liquidated');
      const notes = await http()
        .put(`/api/v1/customs/files/${fileId}`)
        .set(admin())
        .send({
          version: file.version,
          transportMode: 'sea',
          notes: 'Llegó completo',
        })
        .expect(200);
      expect(notes.body.status).toBe('liquidated');
      const alerts = await http().get('/api/v1/staff-alerts').set(admin()).expect(200);
      expect(alerts.body.alerts.map((a: { code: string }) => a.code)).not.toContain(
        'customs.pending_liquidation',
      );
    });

    it('paga la DAM, la concilia con el banco y la contabiliza con el crédito fiscal y la percepción', async () => {
      const account = await http()
        .post('/api/v1/treasury/bank-accounts')
        .set(admin())
        .send({
          bankName: 'BCP',
          kind: 'current',
          currency: 'PEN',
          accountNumber: '191-9900112-0-77',
          accountingAccount: '1041',
        })
        .expect(201);
      bankAccountId = account.body.id;
      const pay = (operationNumber: string) =>
        http().post(`/api/v1/customs/declarations/${declarationId}/payment`).set(admin()).send({
          version: 0,
          paidOn: today(),
          companyBankAccountId: bankAccountId,
          operationNumber,
        });
      expect((await pay(' ')).status).toBe(422);
      const paid = await pay('OP77001122');
      expect(paid.status).toBe(200);
      expect(paid.body).toMatchObject({ status: 'paid', version: 1 });
      const deleted = await http()
        .delete(`/api/v1/customs/declarations/${declarationId}`)
        .set(admin())
        .expect(409);
      expect(deleted.body.code).toBe('customs.declaration_paid');

      const imported = await http()
        .post(`/api/v1/treasury/bank-accounts/${bankAccountId}/statements`)
        .set(admin())
        .send({
          periodFrom: today(),
          periodTo: today(),
          openingBalanceCents: 100_000,
          closingBalanceCents: 100_000 - 14_940,
          lines: [
            {
              date: today(),
              description: 'PAGO SUNAT ADUANAS OP77001122',
              amountCents: -14_940,
            },
          ],
        })
        .expect(201);
      expect(imported.body).toMatchObject({ lines: 1, autoReconciled: 1 });
      expect((await fileOf()).declarations[0]).toMatchObject({
        status: 'paid',
        reconciled: true,
        operationNumber: 'OP77001122',
      });

      await http().post('/api/v1/accounting/generation').set(admin()).expect(200);
      const dam = await prisma().journalEntry.findFirstOrThrow({
        where: {
          sourceType: 'customs_declaration',
          sourceId: declarationId,
          status: 'posted',
        },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      expect(dam.lines.map((l) => [l.accountCode, Number(l.debitCents), Number(l.creditCents)])).toEqual([
        ['60913', 3_500, 0],
        ['40111', 8_440, 0],
        ['40113', 3_000, 0],
        ['1041', 0, 14_940],
      ]);
      const revaluation = await prisma().journalEntry.findFirstOrThrow({
        where: {
          sourceType: 'inventory_document',
          postingRule: { code: 'inventory-cost-revaluation' },
        },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      expect(
        revaluation.lines.map((l) => [l.accountCode, Number(l.debitCents), Number(l.creditCents)]),
      ).toEqual([
        ['2011', 6_600, 0],
        ['6911', 4_400, 0],
        ['6111', 0, 11_000],
      ]);

      const igv = await http()
        .get(`/api/v1/reports/igv?period=${today().slice(0, 7)}`)
        .set(admin())
        .expect(200);
      expect(igv.body.purchases).toContainEqual(
        expect.objectContaining({ key: 'DAM', documents: 1, igvCents: 8_440 }),
      );
      expect(igv.body.importPerceptionsCents).toBe(3_000);
    });

    it('corrige un expediente abierto: cambia sus OC, borra la DAM, quita gastos y lo anula liberando las OC', async () => {
      const secondOrder = await http()
        .post('/api/v1/purchasing/orders')
        .set(admin())
        .send({
          supplierId,
          warehouseId,
          currency: 'USD',
          exchangeRate: '3.75',
          lines: [{ variantId, quantity: 2, unitPrice: '10', taxCategory: 'inafecto' }],
        })
        .expect(201);
      const secondId = secondOrder.body.id;
      const second = async () =>
        (await http().get(`/api/v1/purchasing/orders/${secondId}`).set(admin()).expect(200)).body;
      await http()
        .post(`/api/v1/purchasing/orders/${secondId}/submit`)
        .set(admin())
        .send({ version: 0 })
        .expect(200);
      await approve((await second()).approval.requestId);
      await eventually(second, (body) => body.status === 'approved');

      const taken = await http()
        .post('/api/v1/customs/files')
        .set(admin())
        .send({
          supplierId,
          purchaseOrderIds: [orderId, secondId],
          transportMode: 'air',
        })
        .expect(422);
      expect(taken.body.code).toBe('customs.order_in_other_file');
      const opened = await http()
        .post('/api/v1/customs/files')
        .set(admin())
        .send({
          supplierId,
          purchaseOrderIds: [secondId],
          transportMode: 'courier',
          originCountry: 'cn',
        })
        .expect(201);
      const otherFileId = opened.body.id;
      const otherFile = async () =>
        (await http().get(`/api/v1/customs/files/${otherFileId}`).set(admin()).expect(200)).body;
      const updated = await http()
        .put(`/api/v1/customs/files/${otherFileId}`)
        .set(admin())
        .send({
          version: 0,
          transportMode: 'air',
          purchaseOrderIds: [secondId],
          expectedArrival: '2027-03-01',
        })
        .expect(200);
      expect(updated.body.version).toBe(1);
      const stale = await http()
        .put(`/api/v1/customs/files/${otherFileId}`)
        .set(admin())
        .send({ version: 0, transportMode: 'air' })
        .expect(409);
      expect(stale.body.code).toBe('customs.version_mismatch');

      const damBody = {
        number: '118-2026-10-990002',
        declaredOn: today(),
        exchangeRate: '3.75',
        fobUsdCents: 2_000,
        adValoremCents: 300,
        igvCents: 1_500,
      };
      const declaration = await http()
        .post(`/api/v1/customs/files/${otherFileId}/declarations`)
        .set(admin())
        .send(damBody)
        .expect(201);
      const duplicate = await http()
        .post(`/api/v1/customs/files/${otherFileId}/declarations`)
        .set(admin())
        .send(damBody)
        .expect(409);
      expect(duplicate.body.code).toBe('customs.declaration_exists');
      const fromDeclaration = await http()
        .delete(`/api/v1/customs/files/${otherFileId}/costs/${declaration.body.dutyCostId}`)
        .set(admin())
        .expect(422);
      expect(fromDeclaration.body.code).toBe('customs.cost_from_declaration');
      await http().delete(`/api/v1/customs/declarations/${declaration.body.id}`).set(admin()).expect(204);
      await http().delete(`/api/v1/customs/declarations/${declaration.body.id}`).set(admin()).expect(404);
      await http().delete('/api/v1/customs/declarations/no-es-un-id').set(admin()).expect(404);
      expect((await otherFile()).declarations).toEqual([]);

      const insurance = await http()
        .post('/api/v1/payables/invoices/foreign')
        .set(admin())
        .send({
          supplierId,
          number: 'INS-5',
          issueDate: today(),
          currency: 'PEN',
          expenseCategoryCode: 'import_insurance',
          lines: [{ description: 'Seguro de carga', quantity: '1', unitValue: '15' }],
        })
        .expect(201);
      const missingInvoice = await http()
        .post(`/api/v1/customs/files/${otherFileId}/costs`)
        .set(admin())
        .send({
          supplierInvoiceId: '0193a1b2-c3d4-7e5f-8a6b-00000000ffff',
          concept: 'insurance',
          description: 'Seguro',
          basis: 'quantity',
        })
        .expect(404);
      expect(missingInvoice.body.code).toBe('customs.invoice_not_found');
      const insuranceCost = await http()
        .post(`/api/v1/customs/files/${otherFileId}/costs`)
        .set(admin())
        .send({
          supplierInvoiceId: insurance.body.id,
          concept: 'insurance',
          description: 'Seguro de carga',
          basis: 'quantity',
          amountCents: 1_000,
        })
        .expect(201);
      expect(insuranceCost.body).toMatchObject({
        currency: 'PEN',
        amountPenCents: 1_000,
        exchangeRate: null,
      });
      await http()
        .delete(`/api/v1/customs/files/${otherFileId}/costs/${insuranceCost.body.id}`)
        .set(admin())
        .expect(204);
      await http()
        .delete(`/api/v1/customs/files/${otherFileId}/costs/${insuranceCost.body.id}`)
        .set(admin())
        .expect(404);

      const wrongVersion = await http()
        .post(`/api/v1/customs/files/${otherFileId}/liquidations`)
        .set(admin())
        .send({ version: 0 })
        .expect(409);
      expect(wrongVersion.body.code).toBe('customs.version_mismatch');
      await http()
        .post('/api/v1/customs/files/no-es-un-id/liquidations')
        .set(admin())
        .send({ version: 0 })
        .expect(404);
      await http()
        .post('/api/v1/customs/files/0193a1b2-c3d4-7e5f-8a6b-00000000ffff/liquidations')
        .set(admin())
        .send({ version: 0 })
        .expect(404);
      await http().get('/api/v1/customs/files/no-es-un-id').set(admin()).expect(404);
      await http().get('/api/v1/customs/liquidations/no-es-un-id').set(admin()).expect(404);

      const cancelled = await http()
        .post(`/api/v1/customs/files/${otherFileId}/cancel`)
        .set(admin())
        .send({ version: 1, reason: 'El proveedor no embarcó' })
        .expect(200);
      expect(cancelled.body.status).toBe('cancelled');
      expect(await otherFile()).toMatchObject({
        status: 'cancelled',
        orders: [],
        cancelReason: 'El proveedor no embarcó',
      });
      const byStatus = await http()
        .get(`/api/v1/customs/files?status=cancelled&supplierId=${supplierId}`)
        .set(admin())
        .expect(200);
      expect(byStatus.body.items.map((item: { id: string }) => item.id)).toEqual([otherFileId]);
      const reopened = await http()
        .post('/api/v1/customs/files')
        .set(admin())
        .send({ supplierId, purchaseOrderIds: [secondId], transportMode: 'air' })
        .expect(201);
      expect(reopened.body.status).toBe('open');
    });
  });
  describe('límite por IP', () => {
    it('bloquea el login del personal tras 10 intentos desde la misma IP (la que informa el BFF)', async () => {
      const tryLogin = (ip: string, secret = BFF_PROXY_SECRET) =>
        http()
          .post('/api/v1/auth/login')
          .set({ 'X-BFF-Secret': secret, 'X-Client-IP': ip })
          .send({ email: 'limite.ip@empresa.pe', password: 'Clave-Equivocada-1' });
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        await tryLogin('203.0.113.60').expect(401);
      }
      const blocked = await tryLogin('203.0.113.60').expect(429);
      expect(blocked.body).toMatchObject({ code: 'rate_limit.exceeded', status: 429 });
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(590);
      await tryLogin('203.0.113.61').expect(401);
      // Sin el secreto la cabecera no vale: cuenta el socket (loopback, exento).
      await tryLogin('203.0.113.60', 'x'.repeat(40)).expect(401);

      const ips = await app
        .get(PrismaService)
        .userLoginAttempt.findMany({ where: { email: 'limite.ip@empresa.pe' }, select: { ip: true } });
      expect(new Set(ips.map((row) => row.ip))).toEqual(
        new Set(['203.0.113.60', '203.0.113.61', '127.0.0.1']),
      );
    });
  });
});
