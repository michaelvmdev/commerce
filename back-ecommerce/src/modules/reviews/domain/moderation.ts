/**
 * Filtros automáticos de la moderación (doc 07 §1.4): **marcan** para revisión, nunca rechazan
 * solos. Toda reseña nueva o editada espera a un moderador; las marcas le dicen dónde mirar.
 */
export const MODERATION_FLAGS = ['personal_data', 'link', 'profanity', 'spam'] as const;
export type ModerationFlag = (typeof MODERATION_FLAGS)[number];

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
/** Celular peruano (9 dígitos que empiezan con 9, con o sin +51 y separadores). */
const MOBILE = /(?:\+?51[\s.-]*)?\b9(?:[\s.-]*\d){8}\b/;
/** DNI, RUC o tarjeta: 8 o más dígitos seguidos. */
const LONG_NUMBER = /\b\d{8,}\b/;
const LINK =
  /(?:https?:\/\/|www\.)\S+|\b[\p{L}\p{N}-]+\.(?:com|pe|net|org|io|info|biz|shop|store|xyz|link|ly)(?:\/\S*)?\b/iu;

/**
 * Lista corta de groserías comunes en el Perú (raíces sin tildes). Es solo una pista para el
 * moderador: la decisión es suya, con la guía de contenido. No incluye palabras de una queja
 * legítima («basura», «estafa»): una reseña negativa no es sospechosa por serlo.
 */
const PROFANITY = [
  'mierda',
  'carajo',
  'cojud',
  'huevon',
  'conchatumare',
  'conchesumare',
  'csm',
  'ctm',
  'puta',
  'puto',
  'pendej',
  'cabron',
  'maricon',
  'imbecil',
  'idiota',
  'estupid',
];

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Spam: un mismo carácter muchas veces, mayúsculas sostenidas o la misma palabra repetida. */
function looksLikeSpam(text: string): boolean {
  if (/(.)\1{7,}/u.test(text)) return true;
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 20 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) {
    return true;
  }
  const words = plain(text)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2);
  if (words.length >= 8) {
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    const top = Math.max(...counts.values());
    if (top / words.length > 0.5) return true;
  }
  return false;
}

/** Marcas del texto de una reseña (título y cuerpo juntos), en el orden de `MODERATION_FLAGS`. */
export function screenText(...parts: readonly (string | null)[]): ModerationFlag[] {
  const text = parts.filter((part): part is string => part !== null && part.length > 0).join('\n');
  if (text.length === 0) return [];
  const words = plain(text).split(/[^a-z0-9]+/);
  const found = new Set<ModerationFlag>();
  // El dominio de un correo no es un enlace: se quita antes de buscar enlaces.
  const withoutEmails = text.replace(EMAIL, ' ');
  if (withoutEmails !== text || MOBILE.test(text) || LONG_NUMBER.test(text)) found.add('personal_data');
  if (LINK.test(withoutEmails)) found.add('link');
  if (words.some((word) => PROFANITY.some((root) => word.startsWith(root)))) found.add('profanity');
  if (looksLikeSpam(text)) found.add('spam');
  return MODERATION_FLAGS.filter((flag) => found.has(flag));
}

/**
 * Nombre visible del autor (doc 07 §1.1): nombre y la inicial del apellido («Juan P.»). Nunca el
 * apellido completo ni datos de contacto.
 */
export function displayNameOf(firstName: string | null, lastName: string | null): string {
  const first = (firstName ?? '').trim().split(/\s+/)[0] ?? '';
  const initial = (lastName ?? '').trim().charAt(0).toUpperCase();
  if (first.length === 0) return 'Cliente';
  const name = first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  return (initial.length > 0 ? `${name} ${initial}.` : name).slice(0, 80);
}
