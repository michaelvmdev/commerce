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

describe('ERP API (e2e con PostgreSQL real)', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let storageDir: string;

  beforeAll(async () => {
    db = await startTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), 'erp-files-'));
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
    configureApp(app, 'Commerce ERP API');
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await db?.stop();
    await rm(storageDir, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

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
    it('lista los parámetros vigentes en una fecha', async () => {
      const res = await http().get('/api/v1/settings/effective?date=2026-12-10').expect(200);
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
      const res = await http().get('/api/v1/settings/tax_parameter/uit?date=2025-06-01').expect(200);
      expect(res.body).toMatchObject({ key: 'uit', value: '5350', validTo: '2025-12-31' });
    });

    it('responde 404 en Problem Details si no hay valor vigente', async () => {
      const res = await http().get('/api/v1/settings/tax_parameter/no_existe').expect(404);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body).toMatchObject({ code: 'setting.not_effective', status: 404 });
      expect(res.body.correlationId).toMatch(UUID_PATTERN);
    });

    it('valida la entrada y rechaza parámetros desconocidos (422)', async () => {
      const bad = await http().get('/api/v1/settings/effective?date=10-12-2026').expect(422);
      expect(bad.body.errors).toEqual([
        { field: 'date', messages: ['date debe tener el formato YYYY-MM-DD'] },
      ]);
      const extra = await http().get('/api/v1/settings/effective?hack=1').expect(422);
      expect(extra.body.errors[0].field).toBe('hack');
      await http().get('/api/v1/settings/otro_tipo/uit').expect(422);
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
      ]),
    );
  });

  describe('files (adaptador Prisma + disco local)', () => {
    const content = new TextEncoder().encode('%PDF-1.7 comprobante');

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
});
