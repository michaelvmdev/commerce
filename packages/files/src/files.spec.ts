import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FixedClock, unwrap, type IdGenerator } from '@commerce/kernel';
import {
  DeleteFile,
  FilePolicy,
  GetFileContent,
  InMemoryFileRepository,
  InMemoryFileStorage,
  LocalDiskFileStorage,
  StoredFile,
  UploadFile,
  buildStorageKey,
  slugify,
  type UploadFileCommand,
} from './index';

const FILE_ID = '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b';
const ids: IdGenerator = { next: () => FILE_ID };
const bytes = (text: string) => new TextEncoder().encode(text);
const NOW = new Date('2026-12-10T15:00:00Z');

function setup() {
  const storage = new InMemoryFileStorage();
  const repository = new InMemoryFileRepository();
  const clock = new FixedClock(NOW);
  const deps = { storage, repository, ids, clock };
  return {
    storage,
    repository,
    clock,
    upload: new UploadFile(deps),
    get: new GetFileContent(deps),
    remove: new DeleteFile(deps),
  };
}

const pdf: UploadFileCommand = {
  originalName: 'Boleta B001-1 (copia).PDF',
  contentType: 'application/pdf; charset=binary',
  content: bytes('%PDF-1.7 hola'),
  classification: 'fiscal',
  owner: { type: 'invoice', id: 'inv-1' },
  uploadedBy: { type: 'system', id: null },
  retentionUntil: new Date('2031-12-31T00:00:00Z'),
};

describe('UploadFile', () => {
  it('guarda contenido y metadatos con SHA-256 y clave segura', async () => {
    const { upload, storage, repository } = setup();
    const file = unwrap(await upload.execute(pdf));
    expect(file.storageKey).toBe(`fiscal/2026/12/${FILE_ID}-boleta-b001-1-copia.pdf`);
    expect(file.contentType).toBe('application/pdf');
    expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(file.sizeBytes).toBe(13);
    expect(storage.objects.has(file.storageKey)).toBe(true);
    expect(repository.rows.get(FILE_ID)?.owner).toEqual({ type: 'invoice', id: 'inv-1' });
  });

  it('rechaza tipo no permitido, tamaño excesivo y archivo vacío', async () => {
    const { upload } = setup();
    const exe = await upload.execute({ ...pdf, contentType: 'application/x-msdownload' });
    expect(exe.ok ? null : exe.error.code).toBe('file.type_not_allowed');

    const tiny = new UploadFile({
      ...setup(),
      ids,
      policy: new FilePolicy({
        public: { maxSizeBytes: 5, allowedContentTypes: ['image/png'] },
        private: { maxSizeBytes: 5, allowedContentTypes: ['application/pdf'] },
        fiscal: { maxSizeBytes: 5, allowedContentTypes: ['application/pdf'] },
      }),
    });
    const big = await tiny.execute(pdf);
    expect(big.ok ? null : big.error.code).toBe('file.too_large');

    const empty = await upload.execute({ ...pdf, content: new Uint8Array() });
    expect(empty.ok ? null : empty.error.code).toBe('file.empty');
  });

  it('exige fecha de retención para archivos fiscales', async () => {
    const { upload } = setup();
    const { retentionUntil: _omit, ...withoutRetention } = pdf;
    const result = await upload.execute(withoutRetention);
    expect(result.ok ? null : result.error.code).toBe('file.fiscal_requires_retention');
  });

  it('no permite imágenes públicas con tipos de documento', async () => {
    const { upload } = setup();
    const result = await upload.execute({ ...pdf, classification: 'public' });
    expect(result.ok ? null : result.error.code).toBe('file.type_not_allowed');
  });

  it('si fallan los metadatos, elimina el contenido ya subido (compensación)', async () => {
    const { storage } = setup();
    const failing = new UploadFile({
      storage,
      ids,
      clock: new FixedClock(NOW),
      repository: {
        save: () => Promise.reject(new Error('BD caída')),
        findById: () => Promise.resolve(null),
      },
    });
    await expect(failing.execute(pdf)).rejects.toThrow('BD caída');
    expect(storage.objects.size).toBe(0);
  });
});

describe('GetFileContent y DeleteFile', () => {
  it('devuelve el contenido de un archivo existente', async () => {
    const { upload, get } = setup();
    unwrap(await upload.execute({ ...pdf, classification: 'private' }));
    const found = unwrap(await get.execute(FILE_ID));
    expect(new TextDecoder().decode(found.content)).toBe('%PDF-1.7 hola');
  });

  it('informa archivo inexistente o sin contenido', async () => {
    const { upload, get, storage } = setup();
    const missing = await get.execute('no-existe');
    expect(missing.ok ? null : missing.error.code).toBe('file.not_found');

    const file = unwrap(await upload.execute({ ...pdf, classification: 'private' }));
    storage.objects.delete(file.storageKey);
    const noContent = await get.execute(FILE_ID);
    expect(noContent.ok ? null : noContent.error.code).toBe('file.content_missing');
  });

  it('no borra archivos fiscales dentro de su plazo de retención', async () => {
    const { upload, remove } = setup();
    unwrap(await upload.execute(pdf));
    const result = await remove.execute(FILE_ID);
    expect(result.ok ? null : result.error.code).toBe('file.retention_active');
  });

  it('borra archivos privados, luego no se encuentran ni se pueden volver a borrar', async () => {
    const { upload, remove, get, storage } = setup();
    const file = unwrap(
      await upload.execute({ ...pdf, classification: 'private', retentionUntil: undefined }),
    );
    unwrap(await remove.execute(FILE_ID));
    expect(storage.objects.has(file.storageKey)).toBe(false);
    const after = await get.execute(FILE_ID);
    expect(after.ok ? null : after.error.code).toBe('file.not_found');
    const again = await remove.execute(FILE_ID);
    expect(again.ok ? null : again.error.code).toBe('file.already_deleted');
    const unknown = await remove.execute('no-existe');
    expect(unknown.ok ? null : unknown.error.code).toBe('file.not_found');
  });

  it('borra archivos fiscales cuando la retención ya venció y emite FileDeleted', () => {
    const file = unwrap(
      StoredFile.create({
        ...baseNew(),
        classification: 'fiscal',
        retentionUntil: new Date('2020-01-01T00:00:00Z'),
      }),
    );
    unwrap(file.markDeleted(NOW));
    expect(file.pullDomainEvents().map((e) => e.eventType)).toEqual(['FileDeleted']);
  });
});

describe('StoredFile', () => {
  it('valida nombre y hash', () => {
    const noName = StoredFile.create({ ...baseNew(), originalName: '   ' });
    expect(noName.ok ? null : noName.error.code).toBe('file.invalid_name');
    const badHash = StoredFile.create({ ...baseNew(), sha256: 'xyz' });
    expect(badHash.ok ? null : badHash.error.code).toBe('file.invalid_hash');
  });

  it('genera nombres de archivo seguros', () => {
    expect(slugify('Acta de Destrucción Nº 5.PDF')).toBe('acta-de-destruccion-n-5.pdf');
    expect(slugify('../../etc/passwd')).toBe('etc-passwd');
    expect(buildStorageKey('public', NOW, 'id', '***')).toBe('public/2026/12/id');
  });
});

describe('LocalDiskFileStorage', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'files-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('guarda, lee y elimina archivos en disco', async () => {
    const storage = new LocalDiskFileStorage(dir);
    await storage.put('private/2026/12/a.txt', bytes('hola'));
    expect(new TextDecoder().decode((await storage.get('private/2026/12/a.txt'))!)).toBe('hola');
    await storage.delete('private/2026/12/a.txt');
    expect(await storage.get('private/2026/12/a.txt')).toBeNull();
  });

  it('rechaza claves que intentan salir del directorio', async () => {
    const storage = new LocalDiskFileStorage(dir);
    await expect(storage.put('../fuera.txt', bytes('x'))).rejects.toThrow('inválida');
    await expect(storage.get('/etc/passwd')).rejects.toThrow('inválida');
  });
});

function baseNew() {
  return {
    id: FILE_ID,
    originalName: 'a.pdf',
    contentType: 'application/pdf',
    sizeBytes: 10,
    sha256: 'a'.repeat(64),
    classification: 'private' as const,
    owner: null,
    uploadedBy: { type: 'user' as const, id: 'u-1' },
    retentionUntil: null,
    createdAt: NOW,
  };
}
