import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type FileClassification } from './stored-file';

const MB = 1024 * 1024;
const IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
const DOCUMENTS = [
  'application/pdf',
  'application/xml',
  'text/xml',
  'text/csv',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

export interface ClassificationRule {
  readonly maxSizeBytes: number;
  readonly allowedContentTypes: readonly string[];
}

/** Qué se puede subir según la clasificación (tamaño y tipo). */
export class FilePolicy {
  constructor(
    private readonly rules: Readonly<Record<FileClassification, ClassificationRule>> = {
      public: { maxSizeBytes: 10 * MB, allowedContentTypes: IMAGES },
      private: { maxSizeBytes: 20 * MB, allowedContentTypes: [...IMAGES, ...DOCUMENTS] },
      fiscal: { maxSizeBytes: 20 * MB, allowedContentTypes: [...IMAGES, ...DOCUMENTS] },
    },
  ) {}

  check(
    classification: FileClassification,
    contentType: string,
    sizeBytes: number,
  ): Result<void, DomainError> {
    const rule = this.rules[classification];
    const type = contentType.split(';')[0]!.trim().toLowerCase();
    if (!rule.allowedContentTypes.includes(type)) {
      return err(
        DomainError.validation('file.type_not_allowed', `Tipo de archivo no permitido: ${type}`, {
          allowed: [...rule.allowedContentTypes],
        }),
      );
    }
    if (sizeBytes > rule.maxSizeBytes) {
      return err(
        DomainError.validation('file.too_large', 'El archivo supera el tamaño máximo', {
          maxSizeBytes: rule.maxSizeBytes,
        }),
      );
    }
    return ok(undefined);
  }
}
