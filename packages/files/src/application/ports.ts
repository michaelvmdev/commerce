import { type StoredFile } from '../domain/stored-file';

/** Almacenamiento del contenido (Vercel Blob en producción, disco local en desarrollo). */
export interface FileStorage {
  /** Guarda el contenido; devuelve la URL pública si el almacenamiento la tiene. */
  put(key: string, content: Uint8Array, contentType: string): Promise<{ url: string | null }>;
  /** Devuelve el contenido o null si no existe. */
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** Persistencia de los metadatos (tabla `files`). */
export interface FileRepository {
  save(file: StoredFile): Promise<void>;
  findById(id: string): Promise<StoredFile | null>;
}

export const FILE_STORAGE = Symbol('FileStorage');
export const FILE_REPOSITORY = Symbol('FileRepository');
