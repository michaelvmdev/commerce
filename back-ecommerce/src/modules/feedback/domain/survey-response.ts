import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

import { type SurveyType, SCALES } from './survey';

/** Grupo NPS (doc 07 §4.1): 9–10 promotores, 7–8 pasivos, 0–6 detractores. */
export type NpsCategory = 'promoter' | 'passive' | 'detractor';

export function npsCategoryOf(score: number): NpsCategory {
  if (score >= 9) return 'promoter';
  if (score >= 7) return 'passive';
  return 'detractor';
}

/**
 * Quién necesita que lo contacten (doc 07 §4.4, «cerrar el ciclo»): detractores del NPS, CSAT de 1–2
 * (insatisfecho) y CES de 1–3 (le costó).
 */
export function needsFollowUp(type: SurveyType, score: number): boolean {
  switch (type) {
    case 'nps':
      return score <= 6;
    case 'csat':
      return score <= 2;
    case 'ces':
      return score <= 3;
  }
}

/** Plazo para contactar a quien quedó insatisfecho. */
export const FOLLOW_UP_HOURS = 48;
export const COMMENT_MAX = 2_000;

/** Temas para clasificar los comentarios (doc 07 §4.4), a mano por ahora. */
export const FEEDBACK_THEMES = [
  'delivery',
  'packaging',
  'price',
  'quality',
  'product',
  'service',
  'web',
  'returns',
  'other',
] as const;
export type FeedbackTheme = (typeof FEEDBACK_THEMES)[number];

export interface InvitationState {
  readonly id: string;
  readonly surveyId: string;
  readonly customerId: string | null;
  readonly expiresAt: Date;
  readonly respondedAt: Date | null;
}

export interface Answer {
  readonly score: number;
  readonly comment: string | null;
}

export interface ResponseRecord {
  readonly id: string;
  readonly invitationId: string;
  readonly surveyId: string;
  readonly customerId: string | null;
  readonly score: number;
  readonly npsCategory: NpsCategory | null;
  readonly comment: string | null;
  readonly respondedAt: Date;
  /** Fecha límite del contacto si hace falta cerrar el ciclo. */
  readonly followUpDueAt: Date | null;
}

/**
 * Valida la respuesta a una invitación: una sola vez, antes de que venza, con un puntaje de la
 * escala del tipo. El comentario es opcional (hasta 2 000 caracteres).
 */
export function answerInvitation(
  invitation: InvitationState,
  type: SurveyType,
  answer: Answer,
  responseId: string,
  now: Date,
): Result<ResponseRecord, DomainError> {
  if (invitation.respondedAt !== null) {
    return err(DomainError.conflict('feedback.already_answered', 'Ya respondiste esta encuesta. ¡Gracias!'));
  }
  if (invitation.expiresAt.getTime() <= now.getTime()) {
    return err(DomainError.businessRule('feedback.invitation_expired', 'Esta encuesta ya cerró'));
  }
  const scale = SCALES[type];
  if (!Number.isInteger(answer.score) || answer.score < scale.min || answer.score > scale.max) {
    return err(
      DomainError.validation('feedback.invalid_score', `Elige un puntaje de ${scale.min} a ${scale.max}`),
    );
  }
  const comment = (answer.comment ?? '').trim();
  if (comment.length > COMMENT_MAX) {
    return err(
      DomainError.validation(
        'feedback.invalid_comment',
        `El comentario admite hasta ${COMMENT_MAX} caracteres`,
      ),
    );
  }
  return ok({
    id: responseId,
    invitationId: invitation.id,
    surveyId: invitation.surveyId,
    customerId: invitation.customerId,
    score: answer.score,
    npsCategory: type === 'nps' ? npsCategoryOf(answer.score) : null,
    comment: comment.length > 0 ? comment : null,
    respondedAt: now,
    followUpDueAt: needsFollowUp(type, answer.score)
      ? new Date(now.getTime() + FOLLOW_UP_HOURS * 3_600_000)
      : null,
  });
}

/** Normaliza los temas que asigna el personal (sin repetir, solo los de la lista). */
export function themesOf(themes: readonly string[]): Result<FeedbackTheme[], DomainError> {
  const unique = [...new Set(themes.map((theme) => theme.trim()))];
  if (unique.some((theme) => !(FEEDBACK_THEMES as readonly string[]).includes(theme))) {
    return err(
      DomainError.validation('feedback.invalid_theme', `Temas válidos: ${FEEDBACK_THEMES.join(', ')}`),
    );
  }
  return ok(FEEDBACK_THEMES.filter((theme) => unique.includes(theme)));
}

// ─── Seguimiento (cierre del ciclo) ──────────────────────────────────────────

export type FollowUpStatus = 'open' | 'resolved';

export interface FollowUpProps {
  readonly id: string;
  readonly responseId: string;
  readonly status: FollowUpStatus;
  readonly assignedToStaffId: string | null;
  readonly note: string | null;
  readonly dueAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly resolvedByStaffId: string | null;
  readonly version: number;
}

export const NOTE_LIMITS = { min: 5, max: 2_000 } as const;

export class FollowUp extends AggregateRoot<string> {
  private constructor(private props: FollowUpProps) {
    super(props.id);
  }

  static restore(props: FollowUpProps): FollowUp {
    return new FollowUp(props);
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): FollowUpProps {
    return this.props;
  }

  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  /** Toma el caso (o lo pasa a otra persona); null lo deja sin responsable. */
  assign(staffId: string | null): Result<void, DomainError> {
    if (this.props.status !== 'open') return this.closed();
    this.props = { ...this.props, assignedToStaffId: staffId };
    return ok(undefined);
  }

  /** Cierra el ciclo con la acción tomada (contacto, solución, resultado). */
  resolve(staffId: string, note: string, now: Date): Result<void, DomainError> {
    if (this.props.status !== 'open') return this.closed();
    const text = (note ?? '').trim();
    if (text.length < NOTE_LIMITS.min || text.length > NOTE_LIMITS.max) {
      return err(
        DomainError.validation(
          'feedback.invalid_follow_up_note',
          `Cuenta qué se hizo: de ${NOTE_LIMITS.min} a ${NOTE_LIMITS.max} caracteres`,
        ),
      );
    }
    this.props = {
      ...this.props,
      status: 'resolved',
      note: text,
      resolvedAt: now,
      resolvedByStaffId: staffId,
      assignedToStaffId: this.props.assignedToStaffId ?? staffId,
    };
    return ok(undefined);
  }

  private closed() {
    return err(DomainError.conflict('feedback.follow_up_resolved', 'El seguimiento ya está cerrado'));
  }
}
