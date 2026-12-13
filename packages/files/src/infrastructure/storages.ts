import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { type FileRepository, type FileStorage } from '../application/ports';
import { StoredFile } from '../domain/stored-file';

/** Almacenamiento en memoria (pruebas). */
export class InMemoryFileStorage implements FileStorage {
  readonly objects = new Map<string, { content: Uint8Array; contentType: string }>();

  async put(key: string, content: Uint8Array, contentType: string): Promise<{ url: string | null }> {
    this.objects.set(key, { content, contentType });
    return { url: null };
  }

  async get(key: string): Promise<Uint8Array | null> {
    return this.objects.get(key)?.content ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

/** Repositorio de metadatos en memoria (pruebas). */
export class InMemoryFileRepository implements FileRepository {
  readonly rows = new Map<string, ReturnType<StoredFile['toSnapshot']>>();

  async save(file: StoredFile): Promise<void> {
    this.rows.set(file.id, file.toSnapshot());
  }

  async findById(id: string): Promise<StoredFile | null> {
    const row = this.rows.get(id);
    return row ? StoredFile.restore(row) : null;
  }
}

/** Disco local (desarrollo). Protegido contra rutas fuera del directorio base. */
export class LocalDiskFileStorage implements FileStorage {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  async put(key: string, content: Uint8Array): Promise<{ url: string | null }> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    return { url: null };
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.pathFor(key)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  private pathFor(key: string): string {
    if (!/^[a-z0-9][a-z0-9./-]*$/.test(key) || key.includes('..')) {
      throw new Error(`Clave de almacenamiento inválida: ${key}`);
    }
    const path = resolve(this.baseDir, key);
    if (!path.startsWith(this.baseDir + sep)) throw new Error(`Clave fuera del directorio base: ${key}`);
    return path;
  }
}
