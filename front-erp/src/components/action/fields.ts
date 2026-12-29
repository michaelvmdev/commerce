import { z } from 'zod';

/**
 * Formularios declarativos de las acciones del backoffice: cada campo dice cómo se edita, cómo
 * se valida y cómo se convierte al cuerpo que espera el backend (soles → céntimos, fecha y hora
 * de Lima → ISO UTC, listas, JSON y líneas). Es serializable: lo declaran los Server Components.
 */
export type FieldKind =
  | 'text'
  | 'textarea'
  | 'email'
  | 'number'
  | 'integer'
  | 'money'
  | 'date'
  | 'datetime'
  | 'month'
  | 'select'
  | 'checkbox'
  | 'list'
  | 'pairs'
  | 'multiselect'
  | 'json'
  | 'lines'
  | 'file';

export interface FieldOption {
  readonly value: string;
  readonly label: string;
}

export type FieldDefault =
  string | number | boolean | null | readonly unknown[] | Readonly<Record<string, unknown>>;

export interface FieldSpec {
  /** Ruta en el cuerpo, con puntos para anidar (`good.description`). */
  readonly name: string;
  readonly label: string;
  readonly kind?: FieldKind;
  readonly required?: boolean;
  readonly options?: readonly FieldOption[];
  /** Sugerencias de un campo de texto (`<datalist>`): el valor elegido es el `value`. */
  readonly suggestions?: readonly FieldOption[];
  readonly placeholder?: string;
  readonly help?: string;
  /** En las unidades del backend (céntimos para `money`, ISO para `datetime`). */
  readonly defaultValue?: FieldDefault;
  /** Vacío opcional: se omite (por defecto) o se manda `null`. */
  readonly emptyAs?: 'omit' | 'null';
  readonly min?: number;
  readonly max?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  /** Campos de cada fila de un `lines`. */
  readonly fields?: readonly FieldSpec[];
  readonly minItems?: number;
  /** Las filas de un `lines` vienen dadas (`defaultValue`): no se agregan ni se quitan. */
  readonly fixedRows?: boolean;
  /** Se muestra pero no se cambia (un `select` que identifica la fila de un `lines` fijo). */
  readonly readOnly?: boolean;
  readonly accept?: string;
  readonly wide?: boolean;
  /** Moneda que se muestra junto a un `money` (los céntimos se mandan igual); por defecto soles. */
  readonly currency?: 'PEN' | 'USD';
  /** `list` de enteros (p. ej. las opciones de canje en puntos): se valida y se envía cada uno como número. */
  readonly listOf?: 'integer';
}

export type FormValue = string | boolean | File | null | string[] | FormRow[];
export type FormRow = Record<string, FormValue>;
export type FormValues = Record<string, FormValue>;

const LIMA_OFFSET = '-05:00';
const NUMBER = /^-?\d+(\.\d+)?$/;
const INTEGER = /^-?\d+$/;
const MONEY = /^-?\d+(\.\d{1,2})?$/;

/** Nombre del campo en el formulario: por posición, para no confundir los puntos del cuerpo. */
export const keyOf = (index: number): string => `f${index}`;

const kindOf = (field: FieldSpec): FieldKind => field.kind ?? 'text';

/** «Talla: M, Color: Rojo» → `{ Talla: 'M', Color: 'Rojo' }`; `null` si una parte no tiene «:». */
export function pairsOf(text: string): Record<string, string> | null {
  const result: Record<string, string> = {};
  for (const part of text
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')) {
    const index = part.indexOf(':');
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (index <= 0 || name === '' || value === '') return null;
    result[name] = value;
  }
  return result;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** ISO UTC → «AAAA-MM-DDTHH:mm» en hora de Lima (para `datetime-local`). */
export function limaLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const lima = new Date(date.getTime() - 5 * 60 * 60 * 1000);
  return `${lima.getUTCFullYear()}-${pad(lima.getUTCMonth() + 1)}-${pad(lima.getUTCDate())}T${pad(lima.getUTCHours())}:${pad(lima.getUTCMinutes())}`;
}

function initialOf(field: FieldSpec, value: unknown): FormValue {
  const kind = kindOf(field);
  if (kind === 'checkbox') return value === true;
  if (kind === 'file') return null;
  if (kind === 'lines') {
    const rows = Array.isArray(value) ? value : [];
    const subfields = field.fields ?? [];
    const initial = rows.map((row) => rowOf(subfields, (row ?? {}) as Record<string, unknown>));
    const missing = Math.max(0, (field.minItems ?? (field.required ? 1 : 0)) - initial.length);
    return [...initial, ...Array.from({ length: missing }, () => rowOf(subfields, {}))];
  }
  if (kind === 'multiselect') return Array.isArray(value) ? value.map(String) : [];
  if (value === null || value === undefined) return '';
  if (kind === 'pairs' && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value as Record<string, unknown>)
      .map(([name, item]) => `${name}: ${String(item)}`)
      .join(', ');
  }
  if (kind === 'money' && typeof value === 'number') return (value / 100).toFixed(2);
  if (kind === 'datetime' && typeof value === 'string') return limaLocal(value);
  if (kind === 'list' && Array.isArray(value)) return value.join('\n');
  if (kind === 'json') return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return String(value);
}

function listItems(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function rowOf(fields: readonly FieldSpec[], row: Record<string, unknown>): FormRow {
  return Object.fromEntries(
    fields.map((field, index) => [keyOf(index), initialOf(field, row[field.name] ?? field.defaultValue)]),
  );
}

export function initialValues(fields: readonly FieldSpec[]): FormValues {
  return Object.fromEntries(
    fields.map((field, index) => [keyOf(index), initialOf(field, field.defaultValue)]),
  );
}

/** Fila vacía de un campo `lines` (para «Agregar línea»). */
export function emptyRow(field: FieldSpec): FormRow {
  return rowOf(field.fields ?? [], {});
}

const REQUIRED = 'Obligatorio';

function textSchema(field: FieldSpec): z.ZodType<FormValue> {
  const kind = kindOf(field);
  return z.string().superRefine((raw, context) => {
    const value = raw.trim();
    const fail = (message: string) => context.addIssue({ code: 'custom', message });
    if (value === '') {
      if (field.required) fail(REQUIRED);
      return;
    }
    if (field.minLength !== undefined && value.length < field.minLength) {
      fail(`Mínimo ${field.minLength} caracteres`);
    }
    if (field.maxLength !== undefined && value.length > field.maxLength) {
      fail(`Máximo ${field.maxLength} caracteres`);
    }
    if (kind === 'email' && !z.email().safeParse(value).success) fail('Correo no válido');
    if (kind === 'number' || kind === 'integer' || kind === 'money') {
      const pattern = kind === 'integer' ? INTEGER : kind === 'money' ? MONEY : NUMBER;
      if (!pattern.test(value)) {
        fail(
          kind === 'integer'
            ? 'Número entero'
            : kind === 'money'
              ? 'Monto con hasta 2 decimales'
              : 'Número no válido',
        );
        return;
      }
      const number = Number(value);
      if (field.min !== undefined && number < field.min) fail(`Mínimo ${field.min}`);
      if (field.max !== undefined && number > field.max) fail(`Máximo ${field.max}`);
    }
    if (
      kind === 'list' &&
      field.listOf === 'integer' &&
      !listItems(value).every((item) => INTEGER.test(item))
    ) {
      fail('Solo números enteros');
    }
    if (kind === 'pairs' && pairsOf(value) === null) fail('Usa «nombre: valor», separados por comas');
    if (kind === 'json') {
      try {
        JSON.parse(value);
      } catch {
        fail('JSON no válido');
      }
    }
  });
}

function fieldSchema(field: FieldSpec): z.ZodType<FormValue> {
  const kind = kindOf(field);
  if (kind === 'checkbox') return z.boolean();
  if (kind === 'file') {
    return z.custom<File | null>(
      (value) => !field.required || (typeof File !== 'undefined' && value instanceof File),
      {
        message: 'Elige un archivo',
      },
    );
  }
  if (kind === 'multiselect') {
    return z
      .array(z.string())
      .refine(
        (values) => !field.required || values.length > 0,
        'Elige al menos una opción',
      ) as unknown as z.ZodType<FormValue>;
  }
  if (kind === 'lines') {
    const min = field.minItems ?? (field.required ? 1 : 0);
    return z
      .array(rowSchema(field.fields ?? []))
      .min(
        min,
        min === 1 ? 'Agrega al menos una línea' : `Agrega al menos ${min} líneas`,
      ) as unknown as z.ZodType<FormValue>;
  }
  return textSchema(field);
}

function rowSchema(fields: readonly FieldSpec[]) {
  return z.object(Object.fromEntries(fields.map((field, index) => [keyOf(index), fieldSchema(field)])));
}

export function schemaFor(fields: readonly FieldSpec[]) {
  return rowSchema(fields);
}

function convert(field: FieldSpec, raw: FormValue): unknown {
  const kind = kindOf(field);
  if (kind === 'checkbox') return raw === true;
  if (kind === 'file') return raw instanceof File ? raw : undefined;
  if (kind === 'multiselect') return Array.isArray(raw) ? raw.filter((item) => typeof item === 'string') : [];
  if (kind === 'lines') {
    const rows = Array.isArray(raw) ? (raw as FormRow[]) : [];
    if (rows.length === 0 && field.emptyAs !== undefined) return field.emptyAs === 'null' ? null : undefined;
    return rows.map((row) => bodyOf(field.fields ?? [], row));
  }
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value === '') return field.emptyAs === 'null' ? null : undefined;
  switch (kind) {
    case 'number':
      return Number(value);
    case 'integer':
      return Number.parseInt(value, 10);
    case 'money':
      return Math.round(Number(value) * 100);
    case 'datetime':
      return new Date(`${value}:00${LIMA_OFFSET}`).toISOString();
    case 'list':
      return field.listOf === 'integer'
        ? listItems(value).map((item) => Number.parseInt(item, 10))
        : listItems(value);
    case 'json':
      return JSON.parse(value) as unknown;
    case 'pairs':
      return pairsOf(value) ?? {};
    default:
      return value;
  }
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) node[part] = {};
    node = node[part] as Record<string, unknown>;
  }
  node[parts.at(-1) as string] = value;
}

/** Valores del formulario → cuerpo de la petición (los opcionales vacíos no se mandan). */
export function bodyOf(
  fields: readonly FieldSpec[],
  values: Readonly<FormRow>,
  base: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = structuredClone({ ...base });
  fields.forEach((field, index) => {
    const value = convert(field, values[keyOf(index)] ?? null);
    if (value !== undefined) setPath(body, field.name, value);
  });
  return body;
}

export const hasFiles = (fields: readonly FieldSpec[]): boolean =>
  fields.some((field) => kindOf(field) === 'file');

/** Cuerpo multipart (subidas): los archivos tal cual y lo demás como texto. */
export function formDataOf(body: Readonly<Record<string, unknown>>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(body)) {
    if (value === undefined || value === null) continue;
    if (value instanceof Blob) data.append(name, value);
    else data.append(name, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return data;
}

/**
 * Ruta de un error del backend (`lines.0.quantity`) → nombre en el formulario (`f2.0.f1`), o
 * `null` si no corresponde a un campo visible.
 */
export function formPathOf(fields: readonly FieldSpec[], serverPath: string): string | null {
  for (const [index, field] of fields.entries()) {
    if (serverPath === field.name) return keyOf(index);
    if (kindOf(field) === 'lines' && serverPath.startsWith(`${field.name}.`)) {
      const [row, ...rest] = serverPath.slice(field.name.length + 1).split('.');
      if (row === undefined || !/^\d+$/.test(row)) return keyOf(index);
      if (rest.length === 0) return keyOf(index);
      const inner = formPathOf(field.fields ?? [], rest.join('.'));
      return inner === null ? keyOf(index) : `${keyOf(index)}.${row}.${inner}`;
    }
  }
  return null;
}

/**
 * Errores de un Problem Details por campo: `errors[{field, messages}]` (class-validator) o
 * `details.issues[{field, message}]` (validaciones de dominio, con rutas como `lines[0].quantity`).
 */
export function serverFieldErrors(problem: unknown): { field: string; messages: string[] }[] {
  if (typeof problem !== 'object' || problem === null) return [];
  const record = problem as { errors?: unknown; details?: { issues?: unknown } };
  const out: { field: string; messages: string[] }[] = [];
  if (Array.isArray(record.errors)) {
    for (const item of record.errors as { field?: unknown; messages?: unknown }[]) {
      if (typeof item.field === 'string' && Array.isArray(item.messages)) {
        out.push({
          field: item.field,
          messages: item.messages.filter((m): m is string => typeof m === 'string'),
        });
      }
    }
  }
  const issues = record.details?.issues;
  if (Array.isArray(issues)) {
    for (const item of issues as { field?: unknown; message?: unknown }[]) {
      if (typeof item.field === 'string' && typeof item.message === 'string') {
        out.push({ field: item.field.replace(/\[(\d+)\]/g, '.$1'), messages: [item.message] });
      }
    }
  }
  return out;
}

/**
 * Como `formPathOf`, pero si la ruta no calza prueba con el primer tramo de los campos anidados
 * (`buyer.email` → `order.buyer.email`): el backend valida a veces un objeto del cuerpo por dentro.
 */
export function formPathOfServer(fields: readonly FieldSpec[], serverPath: string): string | null {
  const direct = formPathOf(fields, serverPath);
  if (direct !== null) return direct;
  const prefixes = new Set(
    fields.map((field) => field.name.split('.')[0]).filter((_, i) => fields[i]?.name.includes('.')),
  );
  for (const prefix of prefixes) {
    const path = formPathOf(fields, `${prefix}.${serverPath}`);
    if (path !== null) return path;
  }
  return null;
}

/**
 * Sustituye `{campo}` (o `{a.b}`) con los datos de la respuesta (p. ej. `/compras/{id}`). Si falta
 * algún dato devuelve `null`: quien redirige recarga la página en lugar de ir a una URL rota.
 */
export function fillTemplate(template: string, data: unknown): string | null {
  let complete = true;
  const filled = template.replace(/\{([\w.]+)\}/g, (match, path: string) => {
    let value: unknown = data;
    for (const key of path.split('.')) {
      value =
        typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
    }
    if (typeof value === 'string' || typeof value === 'number') return encodeURIComponent(String(value));
    complete = false;
    return match;
  });
  return complete ? filled : null;
}

/** Pone en la ruta los `pathFields` (`/x/{scope}`) y los quita del cuerpo. */
export function routeOf(
  template: string,
  pathFields: readonly string[],
  body: Record<string, unknown>,
): { readonly path: string; readonly rest: Record<string, unknown> } {
  if (pathFields.length === 0) return { path: template, rest: body };
  const rest = { ...body };
  for (const name of pathFields) delete rest[name];
  return { path: fillTemplate(template, body) ?? template, rest };
}

/** Lleva a la página del `redirect` o, sin él (o si la respuesta no trae sus datos), recarga. */
/** Dato de la respuesta que se muestra una sola vez al terminar (ver `RevealDialog`). */
export interface RevealSpec {
  /** Campo de la respuesta, con puntos si está anidado (`temporaryPassword`). */
  readonly field: string;
  readonly title: string;
  readonly description: string;
}

/** El valor a mostrar, o `null` si no se pidió o la respuesta no lo trae como texto. */
export function revealedValue(reveal: RevealSpec | undefined, response: unknown): string | null {
  if (reveal === undefined) return null;
  let node: unknown = response;
  for (const part of reveal.field.split('.')) {
    if (typeof node !== 'object' || node === null) return null;
    node = (node as Record<string, unknown>)[part];
  }
  if (typeof node === 'number') return String(node);
  return typeof node === 'string' && node !== '' ? node : null;
}

export function redirectTarget(redirect: string | undefined, response: unknown): string | null {
  return redirect === undefined ? null : fillTemplate(redirect, response);
}

const VALIDATION_MESSAGES: readonly [RegExp, (match: RegExpMatchArray) => string][] = [
  [/must be longer than or equal to (\d+) characters/, (m) => `Mínimo ${m[1]} caracteres`],
  [/must be shorter than or equal to (\d+) characters/, (m) => `Máximo ${m[1]} caracteres`],
  [/must not be less than (-?[\d.]+)/, (m) => `Mínimo ${m[1]}`],
  [/must not be greater than (-?[\d.]+)/, (m) => `Máximo ${m[1]}`],
  [/should not be empty|must be a string|should not be null or undefined/, () => 'Obligatorio'],
  [/must be a UUID/, () => 'Identificador no válido'],
  [/must be an integer number/, () => 'Número entero'],
  [/must be a number|must be a positive number/, () => 'Número no válido'],
  [/must be an email/, () => 'Correo no válido'],
  [/must be a valid ISO 8601 date string|must be a Date instance/, () => 'Fecha no válida'],
  [/must be one of the following values/, () => 'Valor no permitido'],
  [/must be a boolean value/, () => 'Sí o no'],
  [/must contain at least (\d+) elements/, (m) => `Al menos ${m[1]}`],
  [/must be an array/, () => 'Lista no válida'],
];

/** Mensajes por defecto de class-validator (en inglés) → español; los propios del backend pasan igual. */
export function translateValidation(message: string): string {
  for (const [pattern, text] of VALIDATION_MESSAGES) {
    const match = message.match(pattern);
    if (match) return text(match);
  }
  return message;
}
