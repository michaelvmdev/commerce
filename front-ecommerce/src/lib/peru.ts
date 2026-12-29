/** Validaciones de documentos y teléfonos de Perú para los formularios (el backend vuelve a validar). */

export const DNI = /^\d{8}$/;
export const CE = /^[A-Za-z0-9]{8,12}$/;
export const PASSPORT = /^[A-Za-z0-9]{6,12}$/;

/** RUC: 11 dígitos, prefijo 10/15/16/17/20 y dígito verificador (módulo 11). */
export function isValidRuc(value: string): boolean {
  if (!/^(10|15|16|17|20)\d{9}$/.test(value)) return false;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, weight, index) => total + weight * Number(value[index]), 0);
  const check = 11 - (sum % 11);
  return (check === 10 ? 0 : check === 11 ? 1 : check) === Number(value[10]);
}

/** Celular peruano (9XXXXXXXX, con o sin +51) o número internacional E.164. */
export function isValidPhone(value: string): boolean {
  const compact = value.replace(/[\s()-]/g, '');
  return /^(\+?51)?9\d{8}$/.test(compact) || /^\+[1-9]\d{7,14}$/.test(compact);
}

export const DOCUMENT_LABELS = {
  dni: 'DNI',
  ce: 'Carné de extranjería',
  passport: 'Pasaporte',
  ruc: 'RUC',
} as const;
export type DocumentType = keyof typeof DOCUMENT_LABELS;

export function isValidDocument(type: DocumentType, number: string): boolean {
  switch (type) {
    case 'dni':
      return DNI.test(number);
    case 'ce':
      return CE.test(number);
    case 'passport':
      return PASSPORT.test(number);
    case 'ruc':
      return isValidRuc(number);
  }
}

const LOWERCASE_WORDS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y']);

/** «MADRE DE DIOS» → «Madre de Dios» (los nombres del Ubigeo vienen en mayúsculas). */
export function placeName(name: string): string {
  return name
    .toLocaleLowerCase('es-PE')
    .split(/(\s+|-|\()/)
    .map((word, index) =>
      index > 0 && LOWERCASE_WORDS.has(word)
        ? word
        : word.replace(/^\p{L}/u, (letter) => letter.toLocaleUpperCase('es-PE')),
    )
    .join('');
}
