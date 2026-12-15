import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Plantillas de comunicaciones (doc 09 §7): un subconjunto pequeño y seguro de Handlebars.
 *
 * - `{{cliente.nombre}}`: valor (en HTML se escapa y los saltos de línea pasan a `<br>`).
 * - `{{#each items}} … {{/each}}`: dentro, los nombres se buscan primero en el elemento; `{{this}}`
 *   es el elemento mismo.
 * - `{{#if descuento}} … {{else}} … {{/if}}`: vacío, `0`, `false`, `null` y listas vacías son falsos.
 *
 * No ejecuta código ni permite HTML sin escapar desde las variables: quien edita la plantilla
 * controla el HTML; los datos del cliente siempre se escapan.
 */

export type TemplateNode =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'var'; readonly path: string }
  | { readonly kind: 'each'; readonly path: string; readonly body: readonly TemplateNode[] }
  | {
      readonly kind: 'if';
      readonly path: string;
      readonly then: readonly TemplateNode[];
      readonly otherwise: readonly TemplateNode[];
    };

export type RenderMode = 'html' | 'text';

const TAG = /\{\{\s*([^{}]*?)\s*\}\}/g;
const PATH = /^(this|[A-Za-z_]\w*)(\.[A-Za-z_]\w*)*$/;

const syntaxError = (message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation('notifications.template_syntax', message, details));

interface Frame {
  readonly block: 'root' | 'each' | 'if';
  readonly path: string;
  nodes: TemplateNode[];
  then?: TemplateNode[];
}

export function parseTemplate(source: string): Result<TemplateNode[], DomainError> {
  const stack: Frame[] = [{ block: 'root', path: '', nodes: [] }];
  const top = () => stack[stack.length - 1]!;
  let last = 0;
  for (const match of source.matchAll(TAG)) {
    const index = match.index;
    if (index > last) top().nodes.push({ kind: 'text', value: source.slice(last, index) });
    last = index + match[0].length;
    const tag = match[1]!;

    const open = /^#(each|if)\s+(\S+)$/.exec(tag);
    if (open !== null) {
      const path = open[2]!;
      if (!PATH.test(path)) return syntaxError(`Variable inválida: ${path}`, { tag });
      stack.push({ block: open[1] as 'each' | 'if', path, nodes: [] });
      continue;
    }
    if (tag === 'else') {
      const frame = top();
      if (frame.block !== 'if' || frame.then !== undefined)
        return syntaxError('{{else}} fuera de un {{#if}}');
      frame.then = frame.nodes;
      frame.nodes = [];
      continue;
    }
    const close = /^\/(each|if)$/.exec(tag);
    if (close !== null) {
      const frame = top();
      if (frame.block !== close[1]) return syntaxError(`{{${tag}}} sin su apertura`, { tag });
      stack.pop();
      top().nodes.push(
        frame.block === 'each'
          ? { kind: 'each', path: frame.path, body: frame.nodes }
          : {
              kind: 'if',
              path: frame.path,
              then: frame.then ?? frame.nodes,
              otherwise: frame.then === undefined ? [] : frame.nodes,
            },
      );
      continue;
    }
    if (!PATH.test(tag)) return syntaxError(`Etiqueta inválida: {{${tag}}}`, { tag });
    top().nodes.push({ kind: 'var', path: tag });
  }
  if (stack.length > 1) return syntaxError(`Falta cerrar {{#${top().block} ${top().path}}}`);
  if (last < source.length) top().nodes.push({ kind: 'text', value: source.slice(last) });
  if (/\{\{|\}\}/.test(stripTags(source)) || /\{{3}|\}{3}/.test(source)) {
    return syntaxError('Llaves {{ }} sin cerrar o mal formadas (no se admite {{{ }}})');
  }
  return ok(stack[0]!.nodes);
}

function stripTags(source: string): string {
  return source.replace(TAG, '');
}

/** Nombres de primer nivel que usa la plantilla (fuera de los bloques `each`, solo la lista). */
export function referencedVariables(nodes: readonly TemplateNode[]): Set<string> {
  const names = new Set<string>();
  const visit = (list: readonly TemplateNode[], inLoop: boolean) => {
    for (const node of list) {
      if (node.kind === 'text') continue;
      const root = node.path.split('.')[0]!;
      if (!inLoop && root !== 'this') names.add(root);
      if (node.kind === 'each') visit(node.body, true);
      if (node.kind === 'if') {
        visit(node.then, inLoop);
        visit(node.otherwise, inLoop);
      }
    }
  };
  visit(nodes, false);
  return names;
}

type Scope = readonly unknown[];

function lookup(path: string, scopes: Scope): unknown {
  const [head, ...rest] = path.split('.');
  const pick = (value: unknown, keys: readonly string[]): unknown =>
    keys.reduce<unknown>(
      (current, key) =>
        current !== null && typeof current === 'object'
          ? (current as Record<string, unknown>)[key]
          : undefined,
      value,
    );
  if (head === 'this') return pick(scopes[scopes.length - 1], rest);
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const scope = scopes[i];
    if (scope !== null && typeof scope === 'object' && head! in (scope as object)) {
      return pick((scope as Record<string, unknown>)[head!], rest);
    }
  }
  return undefined;
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== false && value !== '' && value !== 0;
}

function display(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'sí' : 'no';
  return '';
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderTemplate(
  nodes: readonly TemplateNode[],
  variables: Readonly<Record<string, unknown>>,
  mode: RenderMode,
): string {
  const render = (list: readonly TemplateNode[], scopes: Scope): string =>
    list
      .map((node) => {
        switch (node.kind) {
          case 'text':
            return node.value;
          case 'var': {
            const value = display(lookup(node.path, scopes));
            return mode === 'html' ? escapeHtml(value).replaceAll('\n', '<br>') : value;
          }
          case 'each': {
            const items = lookup(node.path, scopes);
            return Array.isArray(items)
              ? items.map((item) => render(node.body, [...scopes, item])).join('')
              : '';
          }
          case 'if':
            return render(truthy(lookup(node.path, scopes)) ? node.then : node.otherwise, scopes);
        }
      })
      .join('');
  return render(nodes, [variables]);
}

// ─── Contenido de una versión ─────────────────────────────────────────────────

export interface TemplateContent {
  readonly subject: string;
  readonly bodyHtml: string;
  readonly bodyText: string;
}

export interface RenderedMessage {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

const MAX_SUBJECT = 250;
const MAX_BODY = 100_000;

export interface ParsedContent {
  readonly subject: readonly TemplateNode[];
  readonly html: readonly TemplateNode[];
  readonly text: readonly TemplateNode[];
}

/**
 * Valida una versión: sintaxis, tamaños y que use las variables **obligatorias** de la
 * plantilla (p. ej. la copia de la hoja en la constancia del reclamo), en el HTML y en el texto.
 */
export function validateContent(
  content: TemplateContent,
  required: readonly string[],
): Result<ParsedContent, DomainError> {
  const subjectSource = content.subject.trim();
  if (subjectSource.length === 0 || subjectSource.length > MAX_SUBJECT) {
    return err(
      DomainError.validation(
        'notifications.invalid_subject',
        'El asunto es obligatorio (hasta 250 caracteres)',
      ),
    );
  }
  if (content.bodyHtml.trim().length === 0 || content.bodyText.trim().length === 0) {
    return err(
      DomainError.validation(
        'notifications.empty_body',
        'La versión necesita cuerpo en HTML y en texto plano',
      ),
    );
  }
  if (content.bodyHtml.length > MAX_BODY || content.bodyText.length > MAX_BODY) {
    return err(DomainError.validation('notifications.body_too_long', 'Cuerpo de hasta 100 000 caracteres'));
  }
  const subject = parseTemplate(subjectSource);
  if (!subject.ok) return subject;
  const html = parseTemplate(content.bodyHtml);
  if (!html.ok) return html;
  const text = parseTemplate(content.bodyText);
  if (!text.ok) return text;
  for (const [part, nodes] of [
    ['HTML', html.value],
    ['texto', text.value],
  ] as const) {
    const used = referencedVariables(nodes);
    const missing = required.filter((name) => !used.has(name));
    if (missing.length > 0) {
      return err(
        DomainError.validation(
          'notifications.missing_variables',
          `El cuerpo en ${part} debe usar: ${missing.join(', ')}`,
          { missing, part },
        ),
      );
    }
  }
  return ok({ subject: subject.value, html: html.value, text: text.value });
}

export function renderContent(
  parsed: ParsedContent,
  variables: Readonly<Record<string, unknown>>,
): RenderedMessage {
  const subject = renderTemplate(parsed.subject, variables, 'text').replace(/\s+/g, ' ').trim();
  return {
    subject: subject.slice(0, MAX_SUBJECT),
    html: renderTemplate(parsed.html, variables, 'html'),
    text: renderTemplate(parsed.text, variables, 'text'),
  };
}
