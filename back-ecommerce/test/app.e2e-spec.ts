import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { integrationWebhookHeaders } from '@commerce/contracts';
import { DeleteFile, GetFileContent, UploadFile } from '@commerce/files';
import { UUID_PATTERN, unwrap } from '@commerce/kernel';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service';
import { startTestDatabase, type TestDatabase } from './support/database';
import {
  PRODUCT_ID,
  VARIANT_L,
  VARIANT_M,
  priceChanged,
  productCreated,
  productUpdated,
  settingsChanged,
} from './support/erp-events';
import { startJwksServer, TEST_ISSUER, TestStaffTokenIssuer } from './support/staff-tokens';

const EVENTS_SECRET = 'e2e-integration-secret-0123456789abcdef';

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
      INTEGRATION_EVENTS_SECRET: EVENTS_SECRET,
    });
    // Import dinámico: ConfigModule.forRoot valida el entorno al cargar AppModule,
    // así que debe ocurrir después de apuntar DATABASE_URL al contenedor.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true, rawBody: true });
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
      const unsupported = await deliver(settingsChanged(), 422);
      expect(unsupported.body.code).toBe('integration.unsupported_event');
      const invalid = await deliver({ ...productCreated(), payload: { productId: 'x' } }, 422);
      expect(invalid.body.code).toBe('integration.invalid_event');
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
  });
});
