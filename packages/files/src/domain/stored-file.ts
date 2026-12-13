import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/** public: imágenes del catálogo · private: adjuntos internos · fiscal: comprobantes, actas (retención legal). */
export type FileClassification = 'public' | 'private' | 'fiscal';

export interface FileActor {
  readonly type: 'user' | 'customer' | 'system';
  readonly id: string | null;
}

export interface FileOwner {
  readonly type: string;
  readonly id: string;
}

export interface StoredFileProps {
  readonly id: string;
  readonly storageKey: string;
  readonly url: string | null;
  readonly originalName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly classification: FileClassification;
  readonly owner: FileOwner | null;
  readonly uploadedBy: FileActor;
  readonly retentionUntil: Date | null;
  readonly createdAt: Date;
  readonly deletedAt: Date | null;
}

export type NewStoredFile = Omit<StoredFileProps, 'storageKey' | 'url' | 'deletedAt'>;

export class StoredFile extends AggregateRoot {
  private constructor(private props: StoredFileProps) {
    super(props.id);
  }

  static create(input: NewStoredFile): Result<StoredFile, DomainError> {
    const name = input.originalName.trim();
    if (name.length === 0 || name.length > 255) {
      return err(
        DomainError.validation(
          'file.invalid_name',
          'El nombre del archivo debe tener entre 1 y 255 caracteres',
        ),
      );
    }
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) {
      return err(DomainError.validation('file.empty', 'El archivo está vacío'));
    }
    if (!/^[0-9a-f]{64}$/.test(input.sha256)) {
      return err(DomainError.validation('file.invalid_hash', 'Hash SHA-256 inválido'));
    }
    if (input.classification === 'fiscal' && input.retentionUntil === null) {
      return err(
        DomainError.validation(
          'file.fiscal_requires_retention',
          'Un archivo fiscal requiere fecha de retención',
        ),
      );
    }
    const storageKey = buildStorageKey(input.classification, input.createdAt, input.id, name);
    return ok(new StoredFile({ ...input, originalName: name, storageKey, url: null, deletedAt: null }));
  }

  /** Reconstruye desde persistencia (sin validar: los datos ya fueron validados al crearse). */
  static restore(props: StoredFileProps): StoredFile {
    return new StoredFile(props);
  }

  /** Borrado lógico. Los archivos fiscales no se borran antes de vencer su retención. */
  markDeleted(now: Date): Result<void, DomainError> {
    if (this.props.deletedAt !== null) {
      return err(DomainError.conflict('file.already_deleted', 'El archivo ya fue eliminado'));
    }
    const retention = this.props.retentionUntil;
    if (retention !== null && retention.getTime() > now.getTime()) {
      return err(
        DomainError.businessRule('file.retention_active', 'El archivo está en su plazo de retención legal', {
          retentionUntil: retention.toISOString(),
        }),
      );
    }
    this.props = { ...this.props, deletedAt: now };
    this.record({ eventType: 'FileDeleted', occurredAt: now, aggregateId: this.id });
    return ok(undefined);
  }

  withUrl(url: string | null): void {
    this.props = { ...this.props, url };
  }

  get isDeleted(): boolean {
    return this.props.deletedAt !== null;
  }

  toSnapshot(): StoredFileProps {
    return { ...this.props };
  }
}

/** "fiscal/2026/12/<id>-boleta-b001-1.pdf" — sin caracteres peligrosos ni rutas relativas. */
export function buildStorageKey(
  classification: FileClassification,
  at: Date,
  id: string,
  name: string,
): string {
  const year = at.getUTCFullYear();
  const month = String(at.getUTCMonth() + 1).padStart(2, '0');
  const safeName = slugify(name);
  return `${classification}/${year}/${month}/${id}${safeName ? `-${safeName}` : ''}`;
}

export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-+\./g, '.')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100);
}
