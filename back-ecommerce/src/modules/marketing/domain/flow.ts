import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { isMarketingTopic, type MarketingTopic } from './audience';

/**
 * Flujo de marketing automatizado (doc 09 §4): disparador → esperas → correo de cada paso →
 * criterio de salida. Las salidas dependen del disparador (`exitReasonFor`); los pasos usan
 * plantillas de marketing de `notifications` y, si tienen promoción, generan un cupón personal.
 */

export const FLOW_TRIGGERS = ['welcome', 'cart_abandoned', 'win_back', 'post_purchase'] as const;
export type FlowTrigger = (typeof FLOW_TRIGGERS)[number];

export const FLOW_TRIGGER_NAMES: Record<FlowTrigger, string> = {
  welcome: 'Bienvenida (al dar el consentimiento de marketing)',
  cart_abandoned: 'Carrito abandonado (cliente con cuenta)',
  win_back: 'Recuperar clientes sin compras',
  post_purchase: 'Poscompra (pedido entregado)',
};

export const FLOW_LIMITS = {
  name: { min: 3, max: 120 },
  steps: 5,
  priority: { min: 0, max: 100 },
  inactivityDays: { min: 30, max: 730 },
  /** 365 días. */
  delayMinutes: 525_600,
  couponValidDays: { min: 1, max: 90 },
  /** El primer recordatorio de carrito espera al menos 30 min de inactividad. */
  cartFirstDelayMinutes: 30,
} as const;

export const FLOW_CODE_PATTERN = /^[a-z0-9_]{3,60}$/;

export interface FlowStep {
  readonly position: number;
  /** Desde el disparador (paso 1) o desde el envío del paso anterior. */
  readonly delayMinutes: number;
  readonly templateCode: string;
  readonly couponPromotionId: string | null;
  readonly couponValidDays: number | null;
}

export interface FlowDefinition {
  readonly name: string;
  readonly priority: number;
  readonly topic: MarketingTopic;
  readonly segmentId: string | null;
  readonly inactivityDays: number | null;
  readonly steps: readonly FlowStep[];
}

export interface RawFlowStep {
  readonly delayMinutes: number;
  readonly templateCode: string;
  readonly couponPromotionId?: string | null;
  readonly couponValidDays?: number | null;
}

export interface RawFlowDefinition {
  readonly name: string;
  readonly priority?: number;
  readonly topic?: string;
  readonly segmentId?: string | null;
  readonly inactivityDays?: number | null;
  readonly steps: readonly RawFlowStep[];
}

export interface FlowProps extends FlowDefinition {
  readonly id: string;
  readonly code: string;
  readonly trigger: FlowTrigger;
  readonly isActive: boolean;
  readonly activatedAt: Date | null;
  readonly version: number;
}

interface Problem {
  readonly field: string;
  readonly message: string;
}

const invalid = (problems: Problem[]) =>
  DomainError.validation('marketing.invalid_flow', 'El flujo tiene datos inválidos', { problems });

const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

export function parseFlowDefinition(
  trigger: FlowTrigger,
  raw: RawFlowDefinition,
): Result<FlowDefinition, DomainError> {
  const problems: Problem[] = [];
  const name = (raw.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < FLOW_LIMITS.name.min || name.length > FLOW_LIMITS.name.max) {
    problems.push({ field: 'name', message: 'El nombre va de 3 a 120 caracteres' });
  }
  const priority = raw.priority ?? 0;
  if (!isInt(priority) || priority < FLOW_LIMITS.priority.min || priority > FLOW_LIMITS.priority.max) {
    problems.push({ field: 'priority', message: 'La prioridad va de 0 a 100' });
  }
  const topic = raw.topic ?? 'offers';
  if (!isMarketingTopic(topic)) problems.push({ field: 'topic', message: 'Tema desconocido' });
  const inactivityDays = raw.inactivityDays ?? null;
  if (trigger === 'win_back') {
    if (
      !isInt(inactivityDays) ||
      inactivityDays < FLOW_LIMITS.inactivityDays.min ||
      inactivityDays > FLOW_LIMITS.inactivityDays.max
    ) {
      problems.push({ field: 'inactivityDays', message: 'Los días sin comprar van de 30 a 730' });
    }
  } else if (inactivityDays !== null) {
    problems.push({
      field: 'inactivityDays',
      message: 'Solo los flujos de recuperación usan días sin comprar',
    });
  }

  const steps: FlowStep[] = [];
  if (!Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > FLOW_LIMITS.steps) {
    problems.push({ field: 'steps', message: 'Un flujo tiene de 1 a 5 pasos' });
  } else {
    raw.steps.forEach((step, index) => {
      const field = `steps[${index}]`;
      const delay = step.delayMinutes;
      const minDelay = trigger === 'cart_abandoned' && index === 0 ? FLOW_LIMITS.cartFirstDelayMinutes : 0;
      if (!isInt(delay) || delay < minDelay || delay > FLOW_LIMITS.delayMinutes) {
        problems.push({
          field: `${field}.delayMinutes`,
          message:
            minDelay > 0
              ? 'El primer recordatorio de carrito espera de 30 min a 365 días'
              : 'La espera va de 0 min a 365 días',
        });
      }
      const templateCode = (step.templateCode ?? '').trim();
      if (!/^[a-z0-9_]{3,80}$/.test(templateCode)) {
        problems.push({ field: `${field}.templateCode`, message: 'Código de plantilla inválido' });
      }
      const couponPromotionId = step.couponPromotionId ?? null;
      const couponValidDays = step.couponValidDays ?? null;
      if ((couponPromotionId === null) !== (couponValidDays === null)) {
        problems.push({
          field: `${field}.couponValidDays`,
          message: 'Un cupón necesita su promoción y sus días de validez',
        });
      } else if (
        couponValidDays !== null &&
        (!isInt(couponValidDays) ||
          couponValidDays < FLOW_LIMITS.couponValidDays.min ||
          couponValidDays > FLOW_LIMITS.couponValidDays.max)
      ) {
        problems.push({ field: `${field}.couponValidDays`, message: 'El cupón vale de 1 a 90 días' });
      }
      steps.push({
        position: index + 1,
        delayMinutes: delay,
        templateCode,
        couponPromotionId: couponPromotionId?.toLowerCase() ?? null,
        couponValidDays,
      });
    });
  }
  if (problems.length > 0) return err(invalid(problems));
  return ok({
    name,
    priority,
    topic: topic as MarketingTopic,
    segmentId: raw.segmentId?.toLowerCase() ?? null,
    inactivityDays,
    steps,
  });
}

function sameDefinition(a: FlowDefinition, b: FlowDefinition): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class MarketingFlow {
  private constructor(private props: FlowProps) {}

  static create(
    id: string,
    rawCode: string,
    trigger: FlowTrigger,
    raw: RawFlowDefinition,
  ): Result<MarketingFlow, DomainError> {
    const code = rawCode.trim().toLowerCase();
    if (!FLOW_CODE_PATTERN.test(code)) {
      return err(
        DomainError.validation(
          'marketing.invalid_code',
          'El código va de 3 a 60 caracteres: minúsculas, dígitos y _',
        ),
      );
    }
    if (!(FLOW_TRIGGERS as readonly string[]).includes(trigger)) {
      return err(invalid([{ field: 'trigger', message: 'Disparador desconocido' }]));
    }
    const definition = parseFlowDefinition(trigger, raw);
    if (!definition.ok) return definition;
    return ok(
      new MarketingFlow({
        id,
        code,
        trigger,
        ...definition.value,
        isActive: false,
        activatedAt: null,
        version: 0,
      }),
    );
  }

  static restore(props: FlowProps): MarketingFlow {
    return new MarketingFlow(props);
  }

  get id(): string {
    return this.props.id;
  }

  get code(): string {
    return this.props.code;
  }

  get trigger(): FlowTrigger {
    return this.props.trigger;
  }

  get version(): number {
    return this.props.version;
  }

  get isActive(): boolean {
    return this.props.isActive;
  }

  get steps(): readonly FlowStep[] {
    return this.props.steps;
  }

  get snapshot(): FlowProps {
    return this.props;
  }

  /**
   * Cambia la definición y si está activo. Activar fija `activatedAt` = ahora: la bienvenida solo
   * inscribe a quien se suscribió desde entonces. Las inscripciones en curso siguen con los pasos
   * nuevos (por posición).
   */
  update(raw: RawFlowDefinition, isActive: boolean, now: Date): Result<{ changed: boolean }, DomainError> {
    const definition = parseFlowDefinition(this.props.trigger, raw);
    if (!definition.ok) return definition;
    const current: FlowDefinition = {
      name: this.props.name,
      priority: this.props.priority,
      topic: this.props.topic,
      segmentId: this.props.segmentId,
      inactivityDays: this.props.inactivityDays,
      steps: this.props.steps,
    };
    const activating = isActive && !this.props.isActive;
    if (sameDefinition(current, definition.value) && isActive === this.props.isActive) {
      return ok({ changed: false });
    }
    this.props = {
      ...this.props,
      ...definition.value,
      isActive,
      activatedAt: activating ? now : this.props.activatedAt,
      version: this.props.version + 1,
    };
    return ok({ changed: true });
  }
}

// ─── Ejecución ────────────────────────────────────────────────────────────────

export interface ExitFacts {
  /** Pagó un pedido desde que entró al flujo. */
  readonly purchasedSinceEnrollment: boolean;
  /** cart_abandoned: el carrito sigue activo y con productos. */
  readonly cartOpen: boolean;
}

export type FlowExitReason =
  | 'purchased'
  | 'cart_closed'
  | 'flow_inactive'
  | 'customer_inactive'
  | 'no_consent'
  | 'topic_disabled'
  | 'suppressed'
  | 'coupon_unavailable'
  | 'anonymized';

/** Salida propia del disparador (doc 09 §4, columna «Sale del flujo si…»). */
export function exitReasonFor(trigger: FlowTrigger, facts: ExitFacts): FlowExitReason | null {
  if (trigger === 'post_purchase') return null;
  if (facts.purchasedSinceEnrollment) return 'purchased';
  if (trigger === 'cart_abandoned' && !facts.cartOpen) return 'cart_closed';
  return null;
}

const MINUTE = 60_000;

/** Cuándo corre un paso: su espera desde `from`, pero nunca antes de ahora. */
export function runAt(from: Date, delayMinutes: number, now: Date): Date {
  const at = from.getTime() + delayMinutes * MINUTE;
  return new Date(Math.max(at, now.getTime()));
}

/** Con el tope semanal alcanzado, el paso espera un día (no se pierde). */
export const FREQUENCY_CAP_POSTPONE_MS = 24 * 60 * MINUTE;
