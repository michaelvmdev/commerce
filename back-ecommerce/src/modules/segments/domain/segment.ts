import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

import { RFM_SEGMENT_CODES } from './rfm';

/**
 * Segmentos de clientes (doc 08 §3.1; decisiones en §3.5).
 * - **Estático**: lista manual (clientes de un evento); el personal agrega y quita miembros.
 * - **Dinámico**: reglas sobre las métricas del cliente; la membresía se recalcula cada noche y al
 *   cambiar las reglas. Solo entran clientes activos que dieron el consentimiento de
 *   **perfilamiento** (`profiling`, Ley 29733): las métricas y el RFM se calculan para todos, pero
 *   segmentar para promociones o campañas exige ese consentimiento.
 * El tipo no cambia después de crear el segmento; uno inactivo no se recalcula ni da acceso a
 * promociones.
 */
export const SEGMENT_TYPES = ['static', 'dynamic'] as const;
export type SegmentType = (typeof SEGMENT_TYPES)[number];

export const SEGMENT_LIMITS = {
  name: 120,
  description: 500,
  conditions: 10,
  enumValues: 10,
  /** Correos por llamada al agregar miembros a un segmento estático. */
  membersPerCall: 500,
} as const;

interface NumberField {
  readonly kind: 'number';
  readonly label: string;
  readonly min: number;
  readonly max: number;
}
interface EnumField {
  readonly kind: 'enum';
  readonly label: string;
  readonly values: readonly string[];
}
interface BooleanField {
  readonly kind: 'boolean';
  readonly label: string;
}
type FieldDefinition = NumberField | EnumField | BooleanField;

const MONEY_MAX = 100_000_000_000;
const DAYS_MAX = 36_500;

/**
 * Campos de las reglas. Los de días se calculan en la fecha de Lima al evaluar; los contadores
 * vienen de `customer_metrics` (recalculadas cada noche). Un cliente sin pedidos no cumple ninguna
 * condición sobre fechas de pedido, y uno sin encuesta NPS ninguna sobre `nps_last_score`.
 */
export const SEGMENT_FIELDS = {
  orders_count: { kind: 'number', label: 'Pedidos pagados', min: 0, max: 100_000 },
  orders_last_365_days: { kind: 'number', label: 'Pedidos de los últimos 365 días', min: 0, max: 100_000 },
  total_spent_cents: { kind: 'number', label: 'Gasto total (céntimos)', min: 0, max: MONEY_MAX },
  spent_last_365_days_cents: {
    kind: 'number',
    label: 'Gasto de los últimos 365 días (céntimos)',
    min: 0,
    max: MONEY_MAX,
  },
  average_order_value_cents: { kind: 'number', label: 'Ticket promedio (céntimos)', min: 0, max: MONEY_MAX },
  returns_count: { kind: 'number', label: 'Devoluciones', min: 0, max: 100_000 },
  days_since_last_order: { kind: 'number', label: 'Días desde la última compra', min: 0, max: DAYS_MAX },
  days_since_first_order: { kind: 'number', label: 'Días desde la primera compra', min: 0, max: DAYS_MAX },
  days_since_registration: { kind: 'number', label: 'Días desde el registro', min: 0, max: DAYS_MAX },
  nps_last_score: { kind: 'number', label: 'Último puntaje NPS', min: 0, max: 10 },
  loyalty_points: { kind: 'number', label: 'Saldo de puntos', min: 0, max: 1_000_000_000 },
  rfm_segment: { kind: 'enum', label: 'Segmento RFM', values: RFM_SEGMENT_CODES },
  customer_type: { kind: 'enum', label: 'Tipo de cliente', values: ['person', 'company'] },
  marketing_email_consent: { kind: 'boolean', label: 'Acepta correos de marketing' },
} as const satisfies Record<string, FieldDefinition>;

export type SegmentField = keyof typeof SEGMENT_FIELDS;
export const SEGMENT_FIELD_NAMES = Object.keys(SEGMENT_FIELDS) as SegmentField[];

export type NumberOperator = 'gte' | 'lte' | 'eq';
export type EnumOperator = 'in' | 'not_in';

export type SegmentCondition =
  | { readonly field: SegmentField; readonly op: NumberOperator; readonly value: number }
  | { readonly field: SegmentField; readonly op: EnumOperator; readonly value: readonly string[] }
  | { readonly field: SegmentField; readonly op: 'eq'; readonly value: boolean };

export interface SegmentRules {
  readonly match: 'all' | 'any';
  readonly conditions: readonly SegmentCondition[];
}

/** Lo que llega del borde: se valida campo por campo. */
export interface RawCondition {
  readonly field: string;
  readonly op: string;
  readonly value: unknown;
}
export interface RawRules {
  readonly match: string;
  readonly conditions: readonly RawCondition[];
}

const NUMBER_OPERATORS: readonly string[] = ['gte', 'lte', 'eq'];
const ENUM_OPERATORS: readonly string[] = ['in', 'not_in'];

type Problem = { field: string; message: string };

function conditionOf(raw: RawCondition, index: number, problems: Problem[]): SegmentCondition | null {
  const at = `conditions[${index}]`;
  const definition: FieldDefinition | undefined = (SEGMENT_FIELDS as Record<string, FieldDefinition>)[
    raw.field
  ];
  if (definition === undefined) {
    problems.push({ field: `${at}.field`, message: `Campo desconocido: ${String(raw.field)}` });
    return null;
  }
  const field = raw.field as SegmentField;
  switch (definition.kind) {
    case 'number': {
      if (!NUMBER_OPERATORS.includes(raw.op)) {
        problems.push({ field: `${at}.op`, message: 'Usa gte (≥), lte (≤) o eq (=)' });
        return null;
      }
      const value = raw.value;
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < definition.min ||
        value > definition.max
      ) {
        problems.push({
          field: `${at}.value`,
          message: `${definition.label}: un entero de ${definition.min} a ${definition.max}`,
        });
        return null;
      }
      return { field, op: raw.op as NumberOperator, value };
    }
    case 'enum': {
      if (!ENUM_OPERATORS.includes(raw.op)) {
        problems.push({ field: `${at}.op`, message: 'Usa in (es alguno de) o not_in (no es ninguno de)' });
        return null;
      }
      const values = Array.isArray(raw.value) ? [...new Set(raw.value as unknown[])] : [];
      if (
        values.length === 0 ||
        values.length > SEGMENT_LIMITS.enumValues ||
        !values.every((v) => typeof v === 'string' && definition.values.includes(v))
      ) {
        problems.push({
          field: `${at}.value`,
          message: `${definition.label}: de 1 a ${SEGMENT_LIMITS.enumValues} de ${definition.values.join(', ')}`,
        });
        return null;
      }
      return { field, op: raw.op as EnumOperator, value: (values as string[]).sort() };
    }
    case 'boolean': {
      if (raw.op !== 'eq' || typeof raw.value !== 'boolean') {
        problems.push({ field: `${at}.value`, message: `${definition.label}: eq con true o false` });
        return null;
      }
      return { field, op: 'eq', value: raw.value };
    }
  }
}

/** Valida y normaliza las reglas de un segmento dinámico. */
export function parseSegmentRules(raw: RawRules | null | undefined): Result<SegmentRules, DomainError> {
  const problems: Problem[] = [];
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return err(
      DomainError.validation('segments.invalid_rules', 'Un segmento dinámico necesita reglas', {
        problems: [{ field: 'rules', message: 'Faltan las reglas' }],
      }),
    );
  }
  if (raw.match !== 'all' && raw.match !== 'any') {
    problems.push({ field: 'match', message: 'all (todas) o any (alguna)' });
  }
  const list = Array.isArray(raw.conditions) ? raw.conditions : [];
  if (list.length === 0 || list.length > SEGMENT_LIMITS.conditions) {
    problems.push({ field: 'conditions', message: `De 1 a ${SEGMENT_LIMITS.conditions} condiciones` });
  }
  const conditions = list.flatMap((c, index) => {
    const condition = conditionOf(c, index, problems);
    return condition === null ? [] : [condition];
  });
  if (problems.length > 0) {
    return err(
      DomainError.validation('segments.invalid_rules', 'Revisa las reglas del segmento', { problems }),
    );
  }
  return ok({ match: raw.match as 'all' | 'any', conditions });
}

/** Igualdad por contenido (las reglas ya normalizadas). */
export const sameRules = (a: SegmentRules | null, b: SegmentRules | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export interface SegmentDefinition {
  readonly name: string;
  readonly description: string | null;
  /** Solo dinámicos. */
  readonly rules: SegmentRules | null;
}

export interface SegmentProps extends SegmentDefinition {
  readonly id: string;
  readonly code: string;
  readonly type: SegmentType;
  readonly isActive: boolean;
  readonly version: number;
}

export interface RawSegmentDefinition {
  readonly name: string;
  readonly description?: string | null;
  readonly rules?: RawRules | null;
}

const clean = (text: string | null | undefined): string => (text ?? '').trim().replace(/\s+/g, ' ');

function definitionOf(
  type: SegmentType,
  input: RawSegmentDefinition,
): Result<SegmentDefinition, DomainError> {
  const name = clean(input.name);
  const description = (input.description ?? '').trim();
  const problems: Problem[] = [];
  if (name.length < 3 || name.length > SEGMENT_LIMITS.name) {
    problems.push({ field: 'name', message: `El nombre admite de 3 a ${SEGMENT_LIMITS.name} caracteres` });
  }
  if (description.length > SEGMENT_LIMITS.description) {
    problems.push({
      field: 'description',
      message: `La descripción admite hasta ${SEGMENT_LIMITS.description} caracteres`,
    });
  }
  if (type === 'static' && input.rules !== null && input.rules !== undefined) {
    problems.push({
      field: 'rules',
      message: 'Un segmento estático no lleva reglas: sus miembros se agregan a mano',
    });
  }
  if (problems.length > 0) {
    return err(DomainError.validation('segments.invalid_segment', 'Revisa el segmento', { problems }));
  }
  let rules: SegmentRules | null = null;
  if (type === 'dynamic') {
    const parsed = parseSegmentRules(input.rules);
    if (!parsed.ok) return parsed;
    rules = parsed.value;
  }
  return ok({ name, description: description.length > 0 ? description : null, rules });
}

export const SEGMENT_CODE_PATTERN = /^[a-z0-9_]{3,60}$/;

export class Segment extends AggregateRoot<string> {
  private constructor(private props: SegmentProps) {
    super(props.id);
  }

  static restore(props: SegmentProps): Segment {
    return new Segment(props);
  }

  /** Nace activo. */
  static create(
    id: string,
    code: string,
    type: SegmentType,
    input: RawSegmentDefinition,
  ): Result<Segment, DomainError> {
    const normalized = (code ?? '').trim().toLowerCase();
    if (!SEGMENT_CODE_PATTERN.test(normalized)) {
      return err(
        DomainError.validation('segments.invalid_code', 'El código admite de 3 a 60 letras, dígitos o «_»', {
          field: 'code',
        }),
      );
    }
    if (!SEGMENT_TYPES.includes(type)) {
      return err(
        DomainError.validation('segments.invalid_segment', 'El tipo es static o dynamic', {
          problems: [{ field: 'type', message: 'static o dynamic' }],
        }),
      );
    }
    const definition = definitionOf(type, input);
    if (!definition.ok) return definition;
    return ok(new Segment({ id, code: normalized, type, isActive: true, version: 0, ...definition.value }));
  }

  get code(): string {
    return this.props.code;
  }
  get type(): SegmentType {
    return this.props.type;
  }
  get isActive(): boolean {
    return this.props.isActive;
  }
  get rules(): SegmentRules | null {
    return this.props.rules;
  }
  get version(): number {
    return this.props.version;
  }
  get snapshot(): SegmentProps {
    return this.props;
  }

  /**
   * Cambia nombre, descripción, reglas y si está activo. Devuelve si hay que recalcular la
   * membresía: un dinámico activo cuyas reglas cambiaron o que se acaba de reactivar.
   */
  update(
    input: RawSegmentDefinition,
    isActive: boolean,
  ): Result<{ changed: boolean; recompute: boolean }, DomainError> {
    const definition = definitionOf(this.props.type, input);
    if (!definition.ok) return definition;
    const next: SegmentProps = { ...this.props, ...definition.value, isActive };
    const changed =
      next.name !== this.props.name ||
      next.description !== this.props.description ||
      next.isActive !== this.props.isActive ||
      !sameRules(next.rules, this.props.rules);
    const recompute =
      next.type === 'dynamic' &&
      next.isActive &&
      (!this.props.isActive || !sameRules(next.rules, this.props.rules));
    if (changed) this.props = { ...next, version: this.props.version + 1 };
    return ok({ changed, recompute });
  }
}
