import { type IsoDate } from '@commerce/peru';

/** Formatos es-PE para comunicaciones al cliente (correos, constancias). */

const LIMA_OFFSET_MS = 5 * 3_600_000;

/** «S/ 1,249.90» (separador de miles con coma, como lo muestran los comprobantes en Perú). */
export function formatSoles(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const soles = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}S/ ${soles}.${String(abs % 100).padStart(2, '0')}`;
}

/** «07/01/2027» a partir de una fecha calendario o de un instante (en Lima). */
export function formatLimaDate(value: IsoDate | Date): string {
  const iso = typeof value === 'string' ? value : limaIso(value).slice(0, 10);
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

/** «07/01/2027 15:04 (hora de Lima)». */
export function formatLimaDateTime(instant: Date): string {
  return `${formatLimaDate(instant)} ${limaIso(instant).slice(11, 16)} (hora de Lima)`;
}

function limaIso(instant: Date): string {
  return new Date(instant.getTime() - LIMA_OFFSET_MS).toISOString();
}
