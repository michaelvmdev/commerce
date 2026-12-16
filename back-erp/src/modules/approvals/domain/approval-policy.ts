import {
  APPROVAL_DOCUMENT_TYPE_PATTERN,
  type ApprovalConditions,
  type SelectablePolicy,
} from '@commerce/contracts';
import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Política de aprobación (doc 17 §3.7): para un tipo de documento y unas condiciones (monto,
 * descuento), quién aprueba —niveles en orden, cada uno con los roles que pueden decidirlo— y
 * si exige haber entrado con 2FA. Entre las vigentes que aplican, gana la de mayor prioridad.
 */

export interface ApprovalLevel {
  /** 1, 2, 3… en orden. */
  readonly level: number;
  /** Roles que pueden decidir este nivel (uno cualquiera basta). */
  readonly roles: readonly string[];
}

export interface ApprovalPolicyInput {
  readonly name: string;
  readonly conditions: ApprovalConditions;
  readonly levels: readonly ApprovalLevel[];
  readonly requires2fa: boolean;
  readonly priority: number;
  readonly isActive: boolean;
  /** Fechas de Lima (AAAA-MM-DD) incluidas; null = sin límite. */
  readonly validFrom: string | null;
  readonly validTo: string | null;
}

export interface ApprovalPolicyProps extends ApprovalPolicyInput {
  readonly id: string;
  /** Fijo tras crearla (las solicitudes la referencian por tipo). */
  readonly documentType: string;
  readonly version: number;
}

export const APPROVAL_POLICY_LIMITS = { name: 160, levels: 5, rolesPerLevel: 10, priority: 1_000 } as const;

const ROLE_CODE = /^[a-z][a-z_]{1,39}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

function validDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function validateInput(input: ApprovalPolicyInput): Result<ApprovalPolicyInput, DomainError> {
  const name = input.name.trim();
  if (name.length === 0 || name.length > APPROVAL_POLICY_LIMITS.name) {
    return invalid('approvals.invalid_policy_name', 'El nombre es obligatorio (máx. 160 caracteres)');
  }
  const { minAmountCents, maxAmountCents, minDiscountPercent } = input.conditions;
  for (const amount of [minAmountCents, maxAmountCents]) {
    if (amount !== undefined && (!Number.isSafeInteger(amount) || amount < 0)) {
      return invalid('approvals.invalid_conditions', 'Los montos van en céntimos enteros, sin negativos');
    }
  }
  if (minAmountCents !== undefined && maxAmountCents !== undefined && minAmountCents > maxAmountCents) {
    return invalid('approvals.invalid_conditions', 'El monto desde no puede ser mayor que el monto hasta');
  }
  if (
    minDiscountPercent !== undefined &&
    (!Number.isFinite(minDiscountPercent) || minDiscountPercent < 0 || minDiscountPercent > 100)
  ) {
    return invalid('approvals.invalid_conditions', 'El descuento va de 0 a 100 %');
  }
  const levels = input.levels;
  if (levels.length === 0 || levels.length > APPROVAL_POLICY_LIMITS.levels) {
    return invalid('approvals.invalid_levels', 'Entre 1 y 5 niveles de aprobación');
  }
  const normalizedLevels: ApprovalLevel[] = [];
  for (const [index, level] of levels.entries()) {
    if (level.level !== index + 1) {
      return invalid('approvals.invalid_levels', 'Los niveles van numerados 1, 2, 3… en orden');
    }
    const roles = [...new Set(level.roles.map((role) => role.trim()))];
    if (roles.length === 0 || roles.length > APPROVAL_POLICY_LIMITS.rolesPerLevel) {
      return invalid('approvals.invalid_levels', 'Cada nivel necesita entre 1 y 10 roles', {
        level: level.level,
      });
    }
    const badRole = roles.find((role) => !ROLE_CODE.test(role));
    if (badRole !== undefined) {
      return invalid('approvals.invalid_levels', 'Código de rol inválido', { role: badRole });
    }
    normalizedLevels.push({ level: level.level, roles });
  }
  if (!Number.isInteger(input.priority) || Math.abs(input.priority) > APPROVAL_POLICY_LIMITS.priority) {
    return invalid('approvals.invalid_priority', 'La prioridad es un entero entre -1000 y 1000');
  }
  for (const date of [input.validFrom, input.validTo]) {
    if (date !== null && !validDate(date)) {
      return invalid('approvals.invalid_validity', 'Las fechas van como AAAA-MM-DD');
    }
  }
  if (input.validFrom !== null && input.validTo !== null && input.validTo < input.validFrom) {
    return invalid('approvals.invalid_validity', 'La vigencia termina antes de empezar');
  }
  return ok({ ...input, name, levels: normalizedLevels, conditions: { ...input.conditions } });
}

export class ApprovalPolicy extends AggregateRoot implements SelectablePolicy {
  private constructor(private props: ApprovalPolicyProps) {
    super(props.id);
  }

  static create(input: {
    readonly id: string;
    readonly documentType: string;
    readonly definition: ApprovalPolicyInput;
  }): Result<ApprovalPolicy, DomainError> {
    if (!APPROVAL_DOCUMENT_TYPE_PATTERN.test(input.documentType)) {
      return invalid(
        'approvals.invalid_document_type',
        'Tipo de documento inválido (minúsculas, números y guion bajo)',
      );
    }
    const definition = validateInput(input.definition);
    if (!definition.ok) return definition;
    return ok(
      new ApprovalPolicy({
        ...definition.value,
        id: input.id,
        documentType: input.documentType,
        version: 0,
      }),
    );
  }

  static restore(props: ApprovalPolicyProps): ApprovalPolicy {
    return new ApprovalPolicy(props);
  }

  get documentType(): string {
    return this.props.documentType;
  }
  get name(): string {
    return this.props.name;
  }
  get conditions(): ApprovalConditions {
    return this.props.conditions;
  }
  get levels(): readonly ApprovalLevel[] {
    return this.props.levels;
  }
  get requires2fa(): boolean {
    return this.props.requires2fa;
  }
  get priority(): number {
    return this.props.priority;
  }
  get isActive(): boolean {
    return this.props.isActive;
  }
  get validFrom(): string | null {
    return this.props.validFrom;
  }
  get validTo(): string | null {
    return this.props.validTo;
  }
  get version(): number {
    return this.props.version;
  }

  snapshot(): ApprovalPolicyProps {
    return this.props;
  }

  /**
   * Reemplaza la definición. Las solicitudes ya abiertas no cambian: guardan sus niveles al crearse.
   * Devuelve false si no hubo cambios (no sube la versión).
   */
  update(definition: ApprovalPolicyInput): Result<boolean, DomainError> {
    const validated = validateInput(definition);
    if (!validated.ok) return validated;
    const next = { ...this.props, ...validated.value };
    if (JSON.stringify(next) === JSON.stringify(this.props)) return ok(false);
    this.props = next;
    return ok(true);
  }
}
