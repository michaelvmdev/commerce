import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Encuestas de la tienda (doc 07 §4–§6): NPS (0–10), CSAT (1–5) y CES (1–7). Cada encuesta tiene
 * una pregunta con escala y, opcional, una abierta («¿Cuál es la principal razón de tu puntaje?»).
 * Por ahora el único disparador es la entrega del pedido más N días (`order.delivered+7d`).
 */
export const SURVEY_TYPES = ['nps', 'csat', 'ces'] as const;
export type SurveyType = (typeof SURVEY_TYPES)[number];

export interface Scale {
  readonly min: number;
  readonly max: number;
  /** Como se guarda en `survey_questions.scale`. */
  readonly code: '0-10' | '1-5' | '1-7';
}

export const SCALES: Record<SurveyType, Scale> = {
  nps: { min: 0, max: 10, code: '0-10' },
  csat: { min: 1, max: 5, code: '1-5' },
  ces: { min: 1, max: 7, code: '1-7' },
};

export const SURVEY_LIMITS = {
  name: 160,
  question: 300,
  delayDaysMax: 60,
  frequencyDaysMax: 730,
  /** Días que vale el enlace de la invitación. */
  invitationDays: 30,
  /** Hasta cuántos días después del disparador se sigue invitando (la experiencia ya está lejos). */
  windowDays: 14,
} as const;

const TRIGGER = /^order\.delivered\+(\d{1,2})d$/;

/** `order.delivered+7d` → 7; otros disparadores aún no se implementan (null). */
export function deliveryDelayOf(trigger: string): number | null {
  const match = TRIGGER.exec(trigger);
  return match === null ? null : Number(match[1]);
}

export const deliveryTrigger = (delayDays: number): string => `order.delivered+${delayDays}d`;

export interface SurveyDefinition {
  readonly name: string;
  /** Días tras la última entrega del pedido. */
  readonly delayDays: number;
  /** No volver a invitar al mismo correo a una encuesta del mismo tipo antes de N días (null = sin límite). */
  readonly frequencyDays: number | null;
  readonly question: string;
  /** Pregunta abierta de seguimiento (null = sin comentario). */
  readonly commentQuestion: string | null;
}

export interface SurveyProps extends SurveyDefinition {
  readonly id: string;
  readonly code: string;
  readonly type: SurveyType;
  readonly isActive: boolean;
  readonly version: number;
}

const clean = (text: string | null | undefined): string => (text ?? '').trim().replace(/\s+/g, ' ');

function definitionOf(input: SurveyDefinition): Result<SurveyDefinition, DomainError> {
  const name = clean(input.name);
  const question = clean(input.question);
  const comment = clean(input.commentQuestion);
  const problems: { field: string; message: string }[] = [];
  if (name.length < 3 || name.length > SURVEY_LIMITS.name) {
    problems.push({ field: 'name', message: `El nombre admite de 3 a ${SURVEY_LIMITS.name} caracteres` });
  }
  if (question.length < 10 || question.length > SURVEY_LIMITS.question) {
    problems.push({
      field: 'question',
      message: `La pregunta admite de 10 a ${SURVEY_LIMITS.question} caracteres`,
    });
  }
  if (comment.length > SURVEY_LIMITS.question) {
    problems.push({
      field: 'commentQuestion',
      message: `La pregunta abierta admite hasta ${SURVEY_LIMITS.question}`,
    });
  }
  if (
    !Number.isInteger(input.delayDays) ||
    input.delayDays < 1 ||
    input.delayDays > SURVEY_LIMITS.delayDaysMax
  ) {
    problems.push({
      field: 'delayDays',
      message: `De 1 a ${SURVEY_LIMITS.delayDaysMax} días tras la entrega`,
    });
  }
  if (
    input.frequencyDays !== null &&
    (!Number.isInteger(input.frequencyDays) ||
      input.frequencyDays < 0 ||
      input.frequencyDays > SURVEY_LIMITS.frequencyDaysMax)
  ) {
    problems.push({ field: 'frequencyDays', message: `De 0 a ${SURVEY_LIMITS.frequencyDaysMax} días` });
  }
  if (problems.length > 0) {
    return err(DomainError.validation('feedback.invalid_survey', 'Revisa la encuesta', { problems }));
  }
  return ok({
    name,
    question,
    commentQuestion: comment.length > 0 ? comment : null,
    delayDays: input.delayDays,
    frequencyDays: input.frequencyDays,
  });
}

export class Survey extends AggregateRoot<string> {
  private constructor(private props: SurveyProps) {
    super(props.id);
  }

  static restore(props: SurveyProps): Survey {
    return new Survey(props);
  }

  /** Nace inactiva: se activa cuando el texto está revisado. */
  static create(
    id: string,
    code: string,
    type: SurveyType,
    definition: SurveyDefinition,
  ): Result<Survey, DomainError> {
    const normalized = (code ?? '').trim().toLowerCase();
    if (!/^[a-z0-9_]{3,60}$/.test(normalized)) {
      return err(
        DomainError.validation(
          'feedback.invalid_survey_code',
          'El código admite de 3 a 60 letras, dígitos o «_»',
        ),
      );
    }
    if (!(SURVEY_TYPES as readonly string[]).includes(type)) {
      return err(DomainError.validation('feedback.invalid_survey_type', 'Tipo de encuesta desconocido'));
    }
    const valid = definitionOf(definition);
    if (!valid.ok) return valid;
    return ok(new Survey({ id, code: normalized, type, isActive: false, version: 0, ...valid.value }));
  }

  get code(): string {
    return this.props.code;
  }
  get type(): SurveyType {
    return this.props.type;
  }
  get version(): number {
    return this.props.version;
  }
  get scale(): Scale {
    return SCALES[this.props.type];
  }

  snapshot(): SurveyProps {
    return this.props;
  }

  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  update(definition: SurveyDefinition, isActive: boolean): Result<boolean, DomainError> {
    const valid = definitionOf(definition);
    if (!valid.ok) return valid;
    const next = { ...this.props, ...valid.value, isActive };
    const changed = JSON.stringify(next) !== JSON.stringify(this.props);
    this.props = next;
    return ok(changed);
  }
}
