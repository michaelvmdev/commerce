import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Lector CSV (RFC 4180) sin dependencias. Excel en español guarda con `;` y, según la versión,
 * en Windows-1252 en lugar de UTF-8: se detectan ambos.
 */

const DELIMITERS = [',', ';', '\t'] as const;

/** UTF-8 (con o sin BOM); si no es UTF-8 válido, Windows-1252 (el «CSV» clásico de Excel). */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Separador más frecuente fuera de comillas en la primera línea. */
export function detectDelimiter(text: string): string {
  const counts = new Map<string, number>(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1);
  }
  let best: string = ',';
  for (const [delimiter, count] of counts) if (count > counts.get(best)!) best = delimiter;
  return best;
}

/** Filas con sus celdas tal cual (sin recortar). Las líneas vacías se conservan como `['']`. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): Result<string[][], DomainError> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let quoteStartLine = 1;

  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        if (char === '\n') line++;
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell === '') {
      quoted = true;
      quoteStartLine = line;
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      line++;
    } else {
      cell += char;
    }
  }
  if (quoted) {
    return err(
      DomainError.validation('imports.csv_unclosed_quote', 'Hay unas comillas sin cerrar en el archivo', {
        line: quoteStartLine,
      }),
    );
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return ok(rows);
}
