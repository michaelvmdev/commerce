import { DomainError, err, ok, type Result } from '@commerce/kernel';

/** Mismo formato de slug que las fichas de producto. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Códigos internos (ubicación de banner, código de menú o de texto legal). */
export const CODE_PATTERN = /^[a-z][a-z0-9_]*$/;

export type PublicationStatus = 'draft' | 'published' | 'hidden';

/** Texto obligatorio, recortado y con largo máximo. */
export function requiredText(value: string, max: number, field: string): Result<string, DomainError> {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > max) {
    return err(
      DomainError.validation('content.invalid_text', `${field}: obligatorio y de hasta ${max} caracteres`, {
        field,
      }),
    );
  }
  return ok(trimmed);
}

/** Texto opcional: vacío = null. */
export function optionalText(
  value: string | null,
  max: number,
  field: string,
): Result<string | null, DomainError> {
  if (value === null || value.trim() === '') return ok(null);
  return requiredText(value, max, field);
}

/**
 * Enlace de la tienda: ruta relativa (`/categoria/polos`, también `/api/v1/files/…`) o URL
 * `https://` absoluta. Nada de `javascript:`, `http:` ni rutas `//host`.
 */
export function validLink(value: string, field: string): Result<string, DomainError> {
  const trimmed = value.trim();
  const invalid = () =>
    err(
      DomainError.validation(
        'content.invalid_link',
        `${field}: usa una ruta que empiece con "/" o una URL https://`,
        {
          field,
        },
      ),
    );
  if (trimmed.length === 0 || trimmed.length > 500) return invalid();
  if (trimmed.startsWith('/'))
    return trimmed.startsWith('//') || /\s/.test(trimmed) ? invalid() : ok(trimmed);
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' && url.hostname !== '' ? ok(url.toString()) : invalid();
  } catch {
    return invalid();
  }
}

export function optionalLink(value: string | null, field: string): Result<string | null, DomainError> {
  return value === null || value.trim() === '' ? ok(null) : validLink(value, field);
}

/** `from` < `to` cuando ambas existen. */
export function validWindow(from: Date | null, to: Date | null, field: string): Result<void, DomainError> {
  if (from !== null && to !== null && to <= from) {
    return err(
      DomainError.validation(
        'content.invalid_window',
        `${field}: la fecha final debe ser posterior a la inicial`,
      ),
    );
  }
  return ok(undefined);
}

/** Dentro de la ventana [from, to) — límites nulos = abiertos. */
export function inWindow(now: Date, from: Date | null, to: Date | null): boolean {
  return (from === null || from <= now) && (to === null || now < to);
}
