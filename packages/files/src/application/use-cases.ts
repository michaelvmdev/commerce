import { DomainError, err, ok, type Clock, type IdGenerator, type Result } from '@commerce/kernel';
import { FilePolicy } from '../domain/file-policy';
import {
  StoredFile,
  type FileActor,
  type FileClassification,
  type FileOwner,
  type StoredFileProps,
} from '../domain/stored-file';
import { type FileRepository, type FileStorage } from './ports';

export interface UploadFileCommand {
  readonly originalName: string;
  readonly contentType: string;
  readonly content: Uint8Array;
  readonly classification: FileClassification;
  readonly owner?: FileOwner;
  readonly uploadedBy: FileActor;
  /** Obligatoria para archivos fiscales (plazo de conservación legal). */
  readonly retentionUntil?: Date;
}

export interface FileDeps {
  readonly storage: FileStorage;
  readonly repository: FileRepository;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly policy?: FilePolicy;
}

/** Sube un archivo: valida, calcula SHA-256, guarda el contenido y luego los metadatos. */
export class UploadFile {
  private readonly policy: FilePolicy;

  constructor(private readonly deps: FileDeps) {
    this.policy = deps.policy ?? new FilePolicy();
  }

  async execute(command: UploadFileCommand): Promise<Result<StoredFileProps, DomainError>> {
    const allowed = this.policy.check(
      command.classification,
      command.contentType,
      command.content.byteLength,
    );
    if (!allowed.ok) return allowed;

    const created = StoredFile.create({
      id: this.deps.ids.next(),
      originalName: command.originalName,
      contentType: command.contentType.split(';')[0]!.trim().toLowerCase(),
      sizeBytes: command.content.byteLength,
      sha256: await sha256Hex(command.content),
      classification: command.classification,
      owner: command.owner ?? null,
      uploadedBy: command.uploadedBy,
      retentionUntil: command.retentionUntil ?? null,
      createdAt: this.deps.clock.now(),
    });
    if (!created.ok) return created;
    const file = created.value;
    const { storageKey, contentType } = file.toSnapshot();

    const { url } = await this.deps.storage.put(storageKey, command.content, contentType);
    file.withUrl(url);
    try {
      await this.deps.repository.save(file);
    } catch (error) {
      // Compensación: no dejar contenido huérfano si fallan los metadatos.
      await this.deps.storage.delete(storageKey);
      throw error;
    }
    return ok(file.toSnapshot());
  }
}

export interface FileContent {
  readonly file: StoredFileProps;
  readonly content: Uint8Array;
}

export class GetFileContent {
  constructor(private readonly deps: Pick<FileDeps, 'storage' | 'repository'>) {}

  async execute(fileId: string): Promise<Result<FileContent, DomainError>> {
    const file = await this.deps.repository.findById(fileId);
    if (file === null || file.isDeleted) {
      return err(DomainError.notFound('file.not_found', 'Archivo no encontrado', { fileId }));
    }
    const snapshot = file.toSnapshot();
    const content = await this.deps.storage.get(snapshot.storageKey);
    if (content === null) {
      return err(
        DomainError.notFound('file.content_missing', 'El contenido del archivo no existe', { fileId }),
      );
    }
    return ok({ file: snapshot, content });
  }
}

/** Borrado lógico de metadatos + eliminación del contenido (respeta la retención fiscal). */
export class DeleteFile {
  constructor(private readonly deps: Pick<FileDeps, 'storage' | 'repository' | 'clock'>) {}

  async execute(fileId: string): Promise<Result<void, DomainError>> {
    const file = await this.deps.repository.findById(fileId);
    if (file === null)
      return err(DomainError.notFound('file.not_found', 'Archivo no encontrado', { fileId }));

    const deleted = file.markDeleted(this.deps.clock.now());
    if (!deleted.ok) return deleted;
    await this.deps.repository.save(file);
    await this.deps.storage.delete(file.toSnapshot().storageKey);
    return ok(undefined);
  }
}

async function sha256Hex(content: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', content);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
