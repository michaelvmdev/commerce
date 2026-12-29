import type { FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import { type LabelMap, optionsOf } from '@/lib/labels';

// ─── Reseñas ───────────────────────────────────────────────────────────────────

export interface ReviewRow {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly customerEmail: string;
  readonly displayName: string;
  readonly status: string;
  readonly rating: number;
  readonly title: string | null;
  readonly excerpt: string | null;
  readonly flags: readonly string[];
  readonly openReports: number;
  readonly createdAt: string;
  readonly editedAt: string | null;
}

export interface ReviewReport {
  readonly id: string;
  readonly reason: string;
  readonly details: string | null;
  readonly status: string;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export interface Review {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly productSlug: string;
  readonly variantTitle: string | null;
  readonly status: string;
  readonly rating: number;
  readonly title: string | null;
  readonly body: string | null;
  readonly fit: string | null;
  readonly wouldRecommend: boolean | null;
  readonly aspects: readonly { readonly aspect: string; readonly rating: number }[];
  readonly rejectionReason: string | null;
  readonly response: { readonly body: string; readonly at: string } | null;
  readonly helpfulYes: number;
  readonly helpfulNo: number;
  readonly publishedAt: string | null;
  readonly editedAt: string | null;
  readonly createdAt: string;
  readonly version: number;
  readonly customerId: string;
  readonly customerEmail: string;
  readonly displayName: string;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly flags: readonly string[];
  readonly rejectionCode: string | null;
  readonly moderatedAt: string | null;
  readonly reports: readonly ReviewReport[];
}

export interface RatingSettings {
  readonly settings: readonly {
    readonly scope: string;
    readonly meanRating: number;
    readonly confidenceWeight: number;
    readonly updatedAt: string;
  }[];
  readonly suggested: { readonly meanRating: number; readonly confidenceWeight: number } | null;
}

export const REVIEW_STATUS: LabelMap = {
  pending: ['Pendiente', 'warning'],
  flagged: ['Marcada', 'destructive'],
  approved: ['Publicada', 'success'],
  rejected: ['Rechazada', 'outline'],
};

export const REVIEW_STATUSES = ['pending', 'flagged', 'approved', 'rejected'] as const;

/** Marcas que ponen los filtros automáticos (`reviews/domain`). */
export const FLAG: LabelMap = {
  personal_data: ['Datos personales', 'destructive'],
  link: ['Enlace', 'warning'],
  profanity: ['Groserías', 'destructive'],
  spam: ['Spam', 'warning'],
};

export const REJECTION_CODE: LabelMap = {
  offensive: ['Ofensiva'],
  personal_data: ['Datos personales'],
  spam: ['Spam o publicidad'],
  unrelated: ['No trata del producto'],
  other: ['Otro motivo'],
};

export const REPORT_REASON: LabelMap = {
  ...REJECTION_CODE,
  fake: ['Falsa'],
};

export const REPORT_STATUS: LabelMap = {
  open: ['Abierto', 'warning'],
  dismissed: ['Descartado', 'outline'],
  upheld: ['Aceptado', 'destructive'],
};

export const FIT: LabelMap = {
  small: ['Talla pequeña'],
  true_to_size: ['Talla exacta'],
  large: ['Talla grande'],
};

export const ASPECT: LabelMap = {
  quality: ['Calidad'],
  value: ['Precio'],
  comfort: ['Comodidad'],
};

export const stars = (rating: number) => '★'.repeat(rating) + '☆'.repeat(Math.max(0, 5 - rating));

/** Rechazo con un motivo de la guía de contenido; nunca por ser negativa. */
export const REJECT_FIELDS: FieldSpec[] = [
  { name: 'code', label: 'Motivo', kind: 'select', required: true, options: optionsOf(REJECTION_CODE) },
  {
    name: 'note',
    label: 'Nota para el autor',
    kind: 'textarea',
    maxLength: 500,
    emptyAs: 'null',
    help: 'La ve quien escribió y puede corregirla',
  },
];

export function responseFields(current: string | null): FieldSpec[] {
  return [
    {
      name: 'body',
      label: 'Respuesta pública',
      kind: 'textarea',
      required: true,
      maxLength: 2000,
      defaultValue: current,
      help: 'Se publica con la reseña y reemplaza la anterior',
    },
  ];
}

export function ratingSettingsFields(
  current?: { readonly meanRating: number; readonly confidenceWeight: number },
  suggested?: { readonly meanRating: number; readonly confidenceWeight: number } | null,
): FieldSpec[] {
  return [
    {
      name: 'meanRating',
      label: 'm: promedio de referencia',
      kind: 'number',
      required: true,
      min: 1,
      max: 5,
      defaultValue: current?.meanRating ?? suggested?.meanRating ?? 4,
      help: suggested ? `Sugerido: ${suggested.meanRating}` : 'De 1 a 5',
    },
    {
      name: 'confidenceWeight',
      label: 'C: peso de confianza',
      kind: 'integer',
      required: true,
      min: 0,
      defaultValue: current?.confidenceWeight ?? suggested?.confidenceWeight ?? 10,
      help: suggested
        ? `Sugerido: ${suggested.confidenceWeight} reseñas`
        : 'Cuántas reseñas «imaginarias» de valor m suma el promedio',
    },
  ];
}

// ─── Preguntas ─────────────────────────────────────────────────────────────────

export interface QuestionRow {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly customerEmail: string | null;
  readonly displayName: string;
  readonly body: string;
  readonly status: string;
  readonly flags: readonly string[];
  readonly answersCount: number;
  readonly pendingAnswers: number;
  readonly createdAt: string;
}

export interface Answer {
  readonly id: string;
  readonly authorType: 'staff' | 'customer';
  readonly displayName: string;
  readonly body: string;
  readonly isVerifiedBuyer: boolean;
  readonly status: string;
  readonly flags: readonly string[];
  readonly rejectionReason: string | null;
  readonly publishedAt: string | null;
  readonly createdAt: string;
}

export interface Question {
  readonly id: string;
  readonly productId: string;
  readonly productTitle: string;
  readonly productSlug: string;
  readonly customerEmail: string | null;
  readonly displayName: string;
  readonly body: string;
  readonly status: string;
  readonly flags: readonly string[];
  readonly rejectionReason: string | null;
  readonly moderatedAt: string | null;
  readonly publishedAt: string | null;
  readonly createdAt: string;
  readonly version: number;
  readonly answers: readonly Answer[];
}

export const QUESTION_STATUS: LabelMap = {
  pending: ['Pendiente', 'warning'],
  approved: ['Publicada', 'success'],
  rejected: ['Rechazada', 'outline'],
};

export const QUESTION_STATUSES = ['pending', 'approved', 'rejected'] as const;

export const ANSWER_FIELDS: FieldSpec[] = [
  {
    name: 'body',
    label: 'Respuesta de la tienda',
    kind: 'textarea',
    required: true,
    maxLength: 2000,
    help: 'Se publica al darla y se avisa por correo a quien preguntó',
  },
];

// ─── Encuestas ─────────────────────────────────────────────────────────────────

export interface Survey {
  readonly id: string;
  readonly code: string;
  readonly type: string;
  readonly name: string;
  readonly delayDays: number;
  readonly frequencyDays: number | null;
  readonly question: string;
  readonly commentQuestion: string | null;
  readonly isActive: boolean;
  readonly version: number;
}

export interface Score {
  readonly responses: number;
  readonly score: number | null;
  readonly average: number | null;
  readonly promoters: number | null;
  readonly passives: number | null;
  readonly detractors: number | null;
}

export interface SurveyMetrics {
  readonly code: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly invitations: number;
  readonly responseRate: number | null;
  readonly total: Score;
  readonly months: readonly (Score & { readonly month: string })[];
  readonly themes: readonly { readonly theme: string; readonly count: number }[];
}

export interface FollowUp {
  readonly id: string;
  readonly status: string;
  readonly assignedToStaffId: string | null;
  readonly note: string | null;
  readonly dueAt: string | null;
  readonly overdue: boolean;
  readonly resolvedAt: string | null;
  readonly version: number;
}

export interface SurveyResponseRow {
  readonly id: string;
  readonly surveyCode: string;
  readonly surveyType: string;
  readonly score: number;
  readonly npsCategory: string | null;
  readonly comment: string | null;
  readonly themes: readonly string[];
  readonly email: string;
  readonly customerId: string | null;
  readonly orderNumber: number | null;
  readonly followUpStatus: string | null;
  readonly respondedAt: string;
}

export interface SurveyResponse extends SurveyResponseRow {
  readonly surveyName: string;
  readonly question: string;
  readonly commentQuestion: string | null;
  readonly customerName: string | null;
  readonly orderId: string | null;
  readonly followUp: FollowUp | null;
}

export interface FollowUpRow extends FollowUp {
  readonly responseId: string;
  readonly surveyCode: string;
  readonly score: number;
  readonly comment: string | null;
  readonly email: string;
  readonly orderNumber: number | null;
  readonly respondedAt: string;
}

export const SURVEY_TYPE: LabelMap = {
  nps: ['NPS'],
  csat: ['CSAT', 'secondary'],
  ces: ['CES', 'outline'],
};

export const NPS_CATEGORY: LabelMap = {
  promoter: ['Promotor', 'success'],
  passive: ['Pasivo', 'outline'],
  detractor: ['Detractor', 'destructive'],
};

export const NPS_CATEGORIES = ['promoter', 'passive', 'detractor'] as const;

export const THEME: LabelMap = {
  delivery: ['Entrega'],
  packaging: ['Empaque'],
  price: ['Precio'],
  quality: ['Calidad'],
  product: ['Producto'],
  service: ['Atención'],
  web: ['Web'],
  returns: ['Devoluciones'],
  other: ['Otro'],
};

export const THEMES = Object.keys(THEME);

export const FOLLOW_UP_STATUS: LabelMap = {
  open: ['Abierto', 'warning'],
  resolved: ['Resuelto', 'success'],
};

const SCALE: Record<string, string> = {
  nps: 'Escala de 0 a 10',
  csat: 'Escala de 1 a 5',
  ces: 'Escala de 1 a 7',
};

export const scaleOf = (type: string) => SCALE[type] ?? '';

/** Valor principal de la encuesta: NPS (−100 a 100) o el promedio de CSAT y CES. */
export function scoreText(type: string, score: Score): string {
  if (score.responses === 0) return 'Sin respuestas';
  if (type === 'nps') return score.score === null ? '—' : `NPS ${score.score > 0 ? '+' : ''}${score.score}`;
  return score.average === null ? '—' : `Promedio ${score.average.toFixed(2)}`;
}

export function surveyFields(survey?: Survey): FieldSpec[] {
  return [
    ...(survey
      ? []
      : ([
          {
            name: 'code',
            label: 'Código',
            required: true,
            maxLength: 60,
            placeholder: 'csat_soporte',
            help: 'Minúsculas, números y "_"; no cambia',
          },
          {
            name: 'type',
            label: 'Tipo',
            kind: 'select',
            required: true,
            options: [
              { value: 'nps', label: 'NPS (0 a 10)' },
              { value: 'csat', label: 'CSAT (1 a 5)' },
              { value: 'ces', label: 'CES (1 a 7)' },
            ],
            defaultValue: 'csat',
          },
        ] satisfies FieldSpec[])),
    { name: 'name', label: 'Nombre', required: true, maxLength: 120, defaultValue: survey?.name },
    {
      name: 'delayDays',
      label: 'Días tras la entrega',
      kind: 'integer',
      required: true,
      min: 0,
      defaultValue: survey?.delayDays ?? 5,
    },
    {
      name: 'frequencyDays',
      label: 'No repetir antes de (días)',
      kind: 'integer',
      min: 1,
      emptyAs: 'null',
      defaultValue: survey?.frequencyDays,
      help: 'Por correo; vacío: una por pedido sin otro tope',
    },
    {
      name: 'question',
      label: 'Pregunta',
      kind: 'textarea',
      required: true,
      maxLength: 300,
      defaultValue: survey?.question,
    },
    {
      name: 'commentQuestion',
      label: 'Pregunta del comentario',
      maxLength: 300,
      emptyAs: 'null',
      defaultValue: survey?.commentQuestion,
    },
    ...(survey
      ? ([
          { name: 'isActive', label: 'Activa (se envía)', kind: 'checkbox', defaultValue: survey.isActive },
        ] satisfies FieldSpec[])
      : []),
  ];
}

export function themesFields(current: readonly string[]): FieldSpec[] {
  return [
    {
      name: 'themes',
      label: 'Temas',
      kind: 'multiselect',
      options: optionsOf(THEME),
      defaultValue: [...current],
    },
  ];
}

export const RESOLVE_FOLLOW_UP_FIELDS: FieldSpec[] = [
  {
    name: 'note',
    label: 'Qué se hizo',
    kind: 'textarea',
    required: true,
    maxLength: 2000,
    help: 'Cierra el ciclo con el cliente',
  },
];

/** Pestañas de postventa que la persona puede abrir (reseñas y encuestas tienen permisos distintos). */
export function aftersalesTabs(
  active: 'reviews' | 'rating' | 'questions' | 'surveys' | 'responses' | 'followups',
  permissions: readonly string[],
): Tab[] {
  const reviews = permissions.includes('ecommerce:reviews.moderate');
  const feedback = permissions.includes('ecommerce:feedback.manage');
  return [
    ...(reviews
      ? [
          { href: '/tienda/resenas', label: 'Reseñas', active: active === 'reviews' },
          { href: '/tienda/resenas/valoracion', label: 'Valoración', active: active === 'rating' },
          { href: '/tienda/resenas/preguntas', label: 'Preguntas', active: active === 'questions' },
        ]
      : []),
    ...(feedback
      ? [
          { href: '/tienda/encuestas', label: 'Encuestas', active: active === 'surveys' },
          { href: '/tienda/encuestas/respuestas', label: 'Respuestas', active: active === 'responses' },
          { href: '/tienda/encuestas/seguimientos', label: 'Seguimientos', active: active === 'followups' },
        ]
      : []),
  ];
}
