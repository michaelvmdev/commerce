import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Lector XML mínimo y sin dependencias para los comprobantes UBL 2.1 de SUNAT (como el lector CSV
 * de `imports`). Solo lo necesario: elementos, atributos, texto, CDATA, comentarios e instrucciones
 * de proceso, y las cinco entidades predefinidas más las numéricas. **Rechaza `<!DOCTYPE>`**: sin DTD
 * no hay entidades externas (XXE) ni expansión de entidades.
 */
export interface XmlElement {
  /** Nombre sin prefijo de espacio de nombres (`cbc:ID` → `ID`). */
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** Texto directo del elemento (sin el de sus hijos), sin espacios a los lados. */
  readonly text: string;
}

const MAX_DEPTH = 64;

const invalid = (message: string) => err(DomainError.validation('payables.invalid_xml', message));

const localName = (qualified: string) => qualified.slice(qualified.indexOf(':') + 1);

function decodeEntities(text: string): string | null {
  let failed = false;
  const decoded = text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);?/g, (match, entity: string) => {
    if (!match.endsWith(';')) {
      failed = true;
      return match;
    }
    if (entity.startsWith('#')) {
      const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      if (code > 0x10ffff) {
        failed = true;
        return match;
      }
      return String.fromCodePoint(code);
    }
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    const value = named[entity];
    if (value === undefined) failed = true;
    return value ?? match;
  });
  return failed ? null : decoded;
}

interface Building {
  readonly qualified: string;
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: XmlElement[];
  text: string;
}

const NAME = '[A-Za-z_][\\w.\\-]*(?::[A-Za-z_][\\w.\\-]*)?';
const OPEN_TAG = new RegExp(`^<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`);
const ATTRIBUTE = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, 'g');
const CLOSE_TAG = new RegExp(`^</(${NAME})\\s*>`);

/** Lee el documento y devuelve su elemento raíz. */
export function parseXml(source: string): Result<XmlElement, DomainError> {
  const xml = source.replace(/^\uFEFF/, '');
  const stack: Building[] = [];
  let root: XmlElement | null = null;
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    const textEnd = lt === -1 ? xml.length : lt;
    if (textEnd > i) {
      const raw = xml.slice(i, textEnd);
      const top = stack.at(-1);
      if (top === undefined) {
        if (raw.trim() !== '') return invalid('Hay texto fuera del elemento raíz');
      } else {
        const decoded = decodeEntities(raw);
        if (decoded === null) return invalid('Entidad no permitida en el texto');
        top.text += decoded;
      }
    }
    if (lt === -1) break;
    const rest = xml.slice(lt);
    if (rest.startsWith('<?')) {
      const end = xml.indexOf('?>', lt);
      if (end === -1) return invalid('Instrucción de proceso sin cerrar');
      i = end + 2;
    } else if (rest.startsWith('<!--')) {
      const end = xml.indexOf('-->', lt);
      if (end === -1) return invalid('Comentario sin cerrar');
      i = end + 3;
    } else if (rest.startsWith('<![CDATA[')) {
      const end = xml.indexOf(']]>', lt);
      const top = stack.at(-1);
      if (end === -1 || top === undefined) return invalid('CDATA inválido');
      top.text += xml.slice(lt + 9, end);
      i = end + 3;
    } else if (rest.startsWith('<!')) {
      return invalid('El XML no puede declarar un DOCTYPE ni entidades');
    } else if (rest.startsWith('</')) {
      const match = CLOSE_TAG.exec(rest);
      const top = stack.pop();
      if (match === null || top === undefined || match[1] !== top.qualified) {
        return invalid(`Etiqueta de cierre inesperada cerca de la posición ${lt}`);
      }
      const element: XmlElement = {
        name: top.name,
        attributes: top.attributes,
        children: top.children,
        text: top.text.trim(),
      };
      const parent = stack.at(-1);
      if (parent === undefined) root = element;
      else parent.children.push(element);
      i = lt + match[0].length;
    } else {
      const match = OPEN_TAG.exec(rest);
      if (match === null) return invalid(`Etiqueta inválida cerca de la posición ${lt}`);
      if (stack.length === 0 && root !== null) return invalid('Hay más de un elemento raíz');
      if (stack.length >= MAX_DEPTH) return invalid('El XML está anidado demasiado profundo');
      const attributes: Record<string, string> = {};
      for (const attribute of (match[2] ?? '').matchAll(ATTRIBUTE)) {
        const value = decodeEntities(attribute[2] ?? attribute[3] ?? '');
        if (value === null) return invalid('Entidad no permitida en un atributo');
        attributes[localName(attribute[1] ?? '')] = value;
      }
      const qualified = match[1] ?? '';
      const building: Building = {
        qualified,
        name: localName(qualified),
        attributes,
        children: [],
        text: '',
      };
      if (match[3] === '/') {
        const element: XmlElement = { name: building.name, attributes, children: [], text: '' };
        const parent = stack.at(-1);
        if (parent === undefined) root = element;
        else parent.children.push(element);
      } else {
        stack.push(building);
      }
      i = lt + match[0].length;
    }
  }
  if (stack.length > 0) return invalid(`Falta cerrar <${stack.at(-1)?.qualified}>`);
  if (root === null) return invalid('El archivo no tiene un elemento raíz');
  return ok(root);
}

/** Primer hijo por ruta de nombres locales (`child(e, 'Party', 'PartyIdentification', 'ID')`). */
export function child(element: XmlElement | undefined, ...path: string[]): XmlElement | undefined {
  let current = element;
  for (const name of path) current = current?.children.find((candidate) => candidate.name === name);
  return current;
}

/** Hijos directos con ese nombre. */
export function childrenNamed(element: XmlElement | undefined, name: string): XmlElement[] {
  return element?.children.filter((candidate) => candidate.name === name) ?? [];
}

/** Texto del primer hijo por ruta, o '' si no existe. */
export function textAt(element: XmlElement | undefined, ...path: string[]): string {
  return child(element, ...path)?.text ?? '';
}

/**
 * Bytes del archivo → texto según la declaración (`encoding="ISO-8859-1"` es frecuente en los XML
 * de SUNAT); por defecto UTF-8 estricto.
 */
export function decodeXml(bytes: Uint8Array): Result<string, DomainError> {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = /^\uFEFF?<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9_-]+)["']/
    .exec(head)?.[1]
    ?.toLowerCase();
  const latin = declared === 'iso-8859-1' || declared === 'latin1' || declared === 'windows-1252';
  if (declared !== undefined && !latin && declared !== 'utf-8' && declared !== 'utf8') {
    return invalid(`Codificación no soportada: ${declared}`);
  }
  try {
    return ok(new TextDecoder(latin ? 'windows-1252' : 'utf-8', { fatal: true }).decode(bytes));
  } catch {
    return invalid('El archivo no está en UTF-8');
  }
}
