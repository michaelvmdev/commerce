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

describe('E-commerce API (e2e con PostgreSQL real)', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let storageDir: string;

  beforeAll(async () => {
    db = await startTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'ecommerce-files-'));
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: db.url,
      LOG_LEVEL: 'silent',
      FILE_STORAGE_LOCAL_DIR: storageDir,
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
});
