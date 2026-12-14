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
          items: [
            {
              id: JACKET,
              title: 'Casaca impermeable con capucha',
              slug: 'casaca-impermeable',
              subtitle: null,
              brand: 'Andes Outdoor',
              image: { url: ids.mainUrl, altText: 'Casaca azul con capucha' },
              price: { minCents: 15990, maxCents: 19990, compareAtPriceCents: null, currency: 'PEN' },
            },
          ],
        });
        await http().get('/api/v1/store/products?category=no-existe').expect(404);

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
            { id: JACKET_M, sku: 'CASACA-M', purchasable: true, price: { priceCents: 15990 } },
            { id: JACKET_L, purchasable: true, price: { priceCents: 19990, compareAtPriceCents: 21990 } },
          ],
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
});
