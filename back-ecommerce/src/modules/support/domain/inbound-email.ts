import { parseTicketCode, SUPPORT_LIMITS } from './ticket';

/**
 * Correo recibido por el buzón de soporte (doc 21 §4): enrutamiento, verificación del remitente y
 * limpieza del texto. Puro: el webhook y la consulta a Resend viven en la infraestructura.
 */

export interface InboundEmail {
  readonly providerEmailId: string;
  /** `Nombre <correo>` o solo el correo. */
  readonly from: string;
  readonly to: readonly string[];
  readonly subject: string | null;
  readonly text: string | null;
  readonly html: string | null;
  /** Resultado de SPF, DKIM y DMARC si el proveedor los informa (`pass`, `fail`, `none`…). */
  readonly authentication: {
    readonly spf: string | null;
    readonly dkim: string | null;
    readonly dmarc: string | null;
  } | null;
  readonly attachments: readonly { readonly filename: string; readonly size: number | null }[];
  readonly receivedAt: Date;
}

export interface ParsedAddress {
  readonly name: string | null;
  readonly email: string;
}

/** `"Ana Pérez" <ana@x.pe>` → `{name: 'Ana Pérez', email: 'ana@x.pe'}`. */
export function parseAddress(value: string): ParsedAddress | null {
  const trimmed = value.trim();
  const angle = /^(.*)<([^<>\s]+@[^<>\s]+)>\s*$/.exec(trimmed);
  const email = (angle === null ? trimmed : angle[2]!).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const name =
    angle === null
      ? ''
      : angle[1]!
          .trim()
          .replace(/^"(.*)"$/, '$1')
          .trim();
  return { name: name === '' ? null : name, email };
}

/**
 * Dirección de respuesta de un ticket: `<buzón>+<token>@<dominio>`. El token va en minúsculas
 * porque algunos servidores cambian la parte local a minúsculas.
 */
export function replyAddress(inboundAddress: string, token: string): string | null {
  const parsed = parseAddress(inboundAddress);
  if (parsed === null) return null;
  const [local, domain] = parsed.email.split('@') as [string, string];
  return `${local.split('+')[0]}+${token}@${domain}`;
}

/** Token del `+` de la primera dirección del buzón que lo traiga. */
export function replyTokenIn(addresses: readonly string[], inboundAddress: string): string | null {
  const mailbox = parseAddress(inboundAddress);
  if (mailbox === null) return null;
  const [local, domain] = mailbox.email.split('@') as [string, string];
  const base = local.split('+')[0]!;
  for (const address of addresses) {
    const parsed = parseAddress(address);
    if (parsed === null) continue;
    const [addrLocal, addrDomain] = parsed.email.split('@') as [string, string];
    if (addrDomain !== domain) continue;
    const plus = addrLocal.indexOf('+');
    if (plus < 0 || addrLocal.slice(0, plus) !== base) continue;
    const token = addrLocal.slice(plus + 1);
    if (token !== '') return token;
  }
  return null;
}

/** Número de `[TCK-000123]` en el asunto. */
export function ticketNumberInSubject(subject: string | null): number | null {
  if (subject === null) return null;
  const match = /\[(TCK-\d{1,12})\]/i.exec(subject);
  return match === null ? null : parseTicketCode(match[1]!);
}

export type AuthenticationVerdict = 'pass' | 'fail' | 'unknown';

/** Se descarta si DMARC falla o si fallan SPF y DKIM a la vez (doc 21 §4). */
export function authenticationVerdict(auth: InboundEmail['authentication']): AuthenticationVerdict {
  if (auth === null) return 'unknown';
  const failed = (value: string | null) =>
    value !== null && /^(fail|softfail|permerror)$/i.test(value.trim());
  if (failed(auth.dmarc)) return 'fail';
  if (failed(auth.spf) && failed(auth.dkim)) return 'fail';
  return 'pass';
}

const QUOTE_HEADERS = [
  /^On .+ wrote:\s*$/i,
  /^El .+ escribió:\s*$/i,
  /^-{2,}\s*(Original Message|Mensaje original)\s*-{2,}\s*$/i,
  /^_{10,}\s*$/,
  /^(De|From):\s.+$/i,
];

/** Quita la parte citada de una respuesta (desde «El … escribió:» o las líneas con «>»). */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (QUOTE_HEADERS.some((pattern) => pattern.test(trimmed))) break;
    kept.push(line);
  }
  while (
    kept.length > 0 &&
    (kept[kept.length - 1]!.trim() === '' || kept[kept.length - 1]!.trim().startsWith('>'))
  ) {
    kept.pop();
  }
  const body = kept.filter((line) => !line.trim().startsWith('>')).join('\n');
  return body.replace(/\n{3,}/g, '\n\n').trim();
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** HTML → texto plano básico (para correos sin parte de texto). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|[a-z]+);/gi, (whole, entity: string) => {
      if (entity.startsWith('#')) {
        const code = Number(entity.slice(1));
        return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[entity.toLowerCase()] ?? whole;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Texto que se guarda como mensaje: el texto plano (o el HTML convertido) sin la parte citada,
 * con los adjuntos anotados, recortado a 10 000 caracteres.
 */
export function inboundMessageBody(email: InboundEmail): string {
  const raw = email.text !== null && email.text.trim() !== '' ? email.text : htmlToText(email.html ?? '');
  let body = stripQuotedReply(raw);
  if (email.attachments.length > 0) {
    const list = email.attachments
      .map((file) =>
        file.size === null ? file.filename : `${file.filename} (${Math.ceil(file.size / 1024)} KB)`,
      )
      .join(', ');
    body = `${body}\n\n[Adjuntos no guardados: ${list}]`.trim();
  }
  if (body === '') body = '(correo sin texto)';
  return body.length > SUPPORT_LIMITS.bodyMax ? `${body.slice(0, SUPPORT_LIMITS.bodyMax - 1)}…` : body;
}

/** Asunto para un ticket nuevo: sin `Re:`/`RV:`/`Fwd:` y dentro de los límites. */
export function ticketSubjectOf(subject: string | null): string {
  const clean = (subject ?? '')
    .replace(/\[TCK-\d+\]/gi, '')
    .replace(/^(\s*(re|rv|fw|fwd|reenviar)\s*:\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length < SUPPORT_LIMITS.subjectMin) return 'Consulta por correo';
  return clean.length > SUPPORT_LIMITS.subjectMax
    ? `${clean.slice(0, SUPPORT_LIMITS.subjectMax - 1)}…`
    : clean;
}
