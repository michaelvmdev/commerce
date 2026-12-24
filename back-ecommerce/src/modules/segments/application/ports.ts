import { type Segment, type SegmentProps, type SegmentRules, type SegmentType } from '../domain/segment';

export interface SegmentRepository {
  findById(id: string): Promise<Segment | null>;
  /** false si el código ya existe. */
  create(segment: Segment, createdBy: string): Promise<boolean>;
  /** Concurrencia optimista (`ConcurrencyConflictError`). */
  save(segment: Segment, expectedVersion: number): Promise<void>;
}

export interface MetricsRefresh {
  /** Clientes con métricas (no anonimizados). */
  readonly customers: number;
  /** Con RFM (alguna compra pagada). */
  readonly ranked: number;
}

export interface MembershipRefresh {
  readonly members: number;
  readonly added: number;
  readonly removed: number;
}

export interface CustomerRef {
  readonly customerId: string;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
}

export interface AddMembersResult {
  readonly added: number;
  readonly alreadyMembers: number;
  /** Correos sin una cuenta activa. */
  readonly notFound: readonly string[];
}

export interface SegmentationStore {
  /**
   * Recalcula `customer_metrics` de todos los clientes no anonimizados (pedidos pagados, gasto
   * neto, últimos 365 días, devoluciones, último NPS) y su RFM; borra las de los anonimizados.
   */
  refreshMetrics(now: Date): Promise<MetricsRefresh>;
  /**
   * Deja como miembros de un dinámico a los clientes activos con `profiling` que cumplen las reglas
   * (conserva la fecha de alta de los que siguen); de un estático, solo recuenta. Una transacción.
   */
  refreshMembers(
    segment: { readonly id: string; readonly type: SegmentType; readonly rules: SegmentRules | null },
    now: Date,
  ): Promise<MembershipRefresh>;
  /** Cuántos cumplirían las reglas hoy y algunos ejemplos (sin escribir nada). */
  preview(rules: SegmentRules, now: Date, sample: number): Promise<{ count: number; sample: CustomerRef[] }>;
  /** Por correo (en minúsculas), solo cuentas activas; recuenta el segmento. */
  addMembers(
    segmentId: string,
    emails: readonly string[],
    staffId: string,
    now: Date,
  ): Promise<AddMembersResult>;
  /** false si no era miembro. */
  removeMember(segmentId: string, customerId: string, now: Date): Promise<boolean>;
  /** Dinámicos activos, para la corrida nocturna. */
  activeDynamic(): Promise<{ id: string; code: string; rules: SegmentRules }[]>;
}

export interface SegmentSummary extends SegmentProps {
  readonly membersCount: number;
  readonly lastComputedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SegmentMember extends CustomerRef {
  readonly addedAt: Date;
  /** Personal que lo agregó (estáticos). */
  readonly addedBy: string | null;
  readonly rfmSegment: string | null;
  readonly ordersCount: number;
  readonly totalSpentCents: number;
  readonly lastOrderAt: Date | null;
}

export interface CustomerMetricsView {
  readonly ordersCount: number;
  readonly ordersLast365Days: number;
  readonly totalSpentCents: number;
  readonly spentLast365DaysCents: number;
  readonly averageOrderValueCents: number;
  readonly firstOrderAt: Date | null;
  readonly lastOrderAt: Date | null;
  readonly returnsCount: number;
  readonly npsLastScore: number | null;
  readonly rfm: {
    readonly recency: number;
    readonly frequency: number;
    readonly monetary: number;
    readonly segment: string;
  } | null;
  readonly computedAt: Date;
}

export interface CustomerSegmentation {
  readonly customerId: string;
  readonly email: string;
  readonly profilingConsent: boolean;
  readonly metrics: CustomerMetricsView | null;
  readonly segments: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly type: SegmentType;
    readonly isActive: boolean;
    readonly addedAt: Date;
  }[];
}

export interface SegmentListFilter {
  readonly q: string | null;
  readonly type: SegmentType | null;
  readonly active: boolean | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface RfmDistribution {
  readonly segment: string;
  readonly customers: number;
  readonly totalSpentCents: number;
}

export interface SegmentQueries {
  list(filter: SegmentListFilter): Promise<{ items: SegmentSummary[]; total: number }>;
  detail(id: string): Promise<SegmentSummary | null>;
  members(
    segmentId: string,
    q: string | null,
    page: number,
    pageSize: number,
  ): Promise<{ items: SegmentMember[]; total: number }>;
  /** null si el cliente no existe o está anonimizado. */
  customer(customerId: string): Promise<CustomerSegmentation | null>;
  /** Clientes por segmento RFM (con la fecha de la última corrida). */
  rfm(): Promise<{ computedAt: Date | null; ranked: number; segments: RfmDistribution[] }>;
}

export const SEGMENT_REPOSITORY = Symbol('SegmentRepository');
export const SEGMENTATION_STORE = Symbol('SegmentationStore');
export const SEGMENT_QUERIES = Symbol('SegmentQueries');
