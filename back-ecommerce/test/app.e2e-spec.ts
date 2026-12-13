import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DeleteFile, GetFileContent, UploadFile } from '@commerce/files';
import { UUID_PATTERN, unwrap } from '@commerce/kernel';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service';
import { startTestDatabase, type TestDatabase } from './support/database';
import { startJwksServer, TEST_ISSUER, TestStaffTokenIssuer } from './support/staff-tokens';

describe('E-commerce API (e2e con PostgreSQL real)', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let storageDir: string;
  let issuer: TestStaffTokenIssuer;
  let jwksServer: Awaited<ReturnType<typeof startJwksServer>>;

  beforeAll(async () => {
    db = await startTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'ecommerce-files-'));
    // El JWKS lo publicaría el iam de back-erp; aquí un emisor de prueba con el mismo contrato.
    issuer = await TestStaffTokenIssuer.create();
    jwksServer = await startJwksServer(() => ({ status: 200, body: { keys: [issuer.jwk] } }));
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: db.url,
      LOG_LEVEL: 'silent',
      FILE_STORAGE_LOCAL_DIR: storageDir,
      ERP_JWKS_URL: jwksServer.url.href,
      STAFF_TOKEN_ISSUER: TEST_ISSUER,
    });
    // Import dinámico: ConfigModule.forRoot valida el entorno al cargar AppModule,
    // así que debe ocurrir después de apuntar DATABASE_URL al contenedor.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    configureApp(app, 'Commerce E-commerce API');
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await db?.stop();
    await jwksServer?.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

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
});
