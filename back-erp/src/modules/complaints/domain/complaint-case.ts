import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

/**
 * Gestión interna de una hoja del Libro de Reclamaciones (doc 06 §6.3). La **hoja y la respuesta
 * son de la tienda** (correos, inmutabilidad legal): llegan con `ComplaintFiled` y cada cambio de
 * estado con `ComplaintUpdated`. Aquí viven el **responsable**, el **historial de acciones**
 * (solo inserción) y el semáforo del plazo.
 */

export type ComplaintKind = 'claim' | 'grievance';
export type CaseStatus = 'open' | 'in_progress' | 'answered' | 'closed';
export type StoreStatus = 'filed' | 'in_review' | 'answered' | 'closed';
export type ActionKind = 'note' | 'contact' | 'remedy' | 'assignment' | 'status';
/** Lo que registra el personal a mano (asignación y estado los arma el agregado). */
export type ManualActionKind = Extract<ActionKind, 'note' | 'contact' | 'remedy'>;

export const CASE_STATUSES: readonly CaseStatus[] = ['open', 'in_progress', 'answered', 'closed'];
export const MANUAL_ACTION_KINDS: readonly ManualActionKind[] = ['note', 'contact', 'remedy'];
export const CASE_LIMITS = { noteMin: 3, noteMax: 2_000 } as const;
/** Por vencer: faltan 3 días calendario o menos (igual que la bandeja de la tienda). */
export const DUE_SOON_DAYS = 3;

const STATUS_FROM_STORE: Readonly<Record<StoreStatus, CaseStatus>> = {
  filed: 'open',
  in_review: 'in_progress',
  answered: 'answered',
  closed: 'closed',
};

const STATUS_NOTE: Readonly<Record<CaseStatus, string>> = {
  open: 'Registrada en la tienda',
  in_progress: 'En revisión en la tienda',
  answered: 'Respondida en la tienda',
  closed: 'Cerrada en la tienda',
};

export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

export interface CaseAction {
  readonly id: string;
  readonly kind: ActionKind;
  readonly note: string;
  /** null: cambio de estado que llegó de la tienda. */
  readonly by: StaffRef | null;
  readonly at: Date;
}

export interface FiledSheet {
  readonly complaintId: string;
  readonly code: string;
  readonly kind: ComplaintKind;
  readonly consumer: {
    readonly name: string;
    readonly email: string;
    readonly documentType: 'dni' | 'ce' | 'ruc' | 'passport';
    readonly documentNumber: string;
    readonly phone: string | null;
    readonly isMinor: boolean;
  };
  readonly good: {
    readonly type: 'product' | 'service';
    readonly description: string;
    readonly amountClaimedCents: number | null;
    readonly orderNumber: string | null;
    readonly orderId: string | null;
  };
  readonly detail: string;
  readonly consumerRequest: string;
  readonly responseChannel: 'email' | 'address';
  readonly filedAt: Date;
  readonly dueOn: IsoDate;
}

export interface StoreUpdate {
  readonly status: StoreStatus;
  readonly response: string | null;
  readonly respondedAt: Date | null;
  readonly closedAt: Date | null;
  readonly version: number;
}

export interface ComplaintCaseProps {
  readonly id: string;
  readonly sheet: FiledSheet;
  readonly status: CaseStatus;
  readonly sourceVersion: number;
  readonly response: string | null;
  readonly respondedAt: Date | null;
  readonly closedAt: Date | null;
  readonly assignee: StaffRef | null;
  readonly assignedAt: Date | null;
  /** Historial completo, del más antiguo al más reciente. */
  readonly actions: readonly CaseAction[];
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type DeadlineState = 'on_time' | 'due_soon' | 'overdue' | 'answered_on_time' | 'answered_late';

export interface Deadline {
  readonly state: DeadlineState;
  /** Días calendario que faltan (negativos si venció); null si ya se respondió. */
  readonly daysLeft: number | null;
}

/** Semáforo del plazo legal de 15 días hábiles (la fecha límite la calcula la tienda). */
export function deadlineOf(dueOn: IsoDate, respondedAt: Date | null, now: Date): Deadline {
  if (respondedAt !== null) {
    return { state: limaDate(respondedAt) <= dueOn ? 'answered_on_time' : 'answered_late', daysLeft: null };
  }
  const daysLeft = Math.round((Date.parse(dueOn) - Date.parse(limaDate(now))) / 86_400_000);
  if (daysLeft < 0) return { state: 'overdue', daysLeft };
  return { state: daysLeft <= DUE_SOON_DAYS ? 'due_soon' : 'on_time', daysLeft };
}

/** Fecha de Lima desplazada `days` días calendario. */
export function shiftDate(date: IsoDate, days: number): IsoDate {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

const invalid = (field: string, message: string) =>
  err(DomainError.validation('complaints.invalid_action', message, { field }));

export class ComplaintCase extends AggregateRoot {
  private props: ComplaintCaseProps;
  /** Acciones nuevas que el repositorio debe insertar. */
  private pending: CaseAction[] = [];

  private constructor(props: ComplaintCaseProps) {
    super(props.id);
    this.props = props;
  }

  /** La hoja recién registrada en la tienda (`ComplaintFiled`). */
  static open(input: { readonly id: string; readonly sheet: FiledSheet; readonly now: Date }): ComplaintCase {
    return new ComplaintCase({
      id: input.id,
      sheet: input.sheet,
      status: 'open',
      sourceVersion: 0,
      response: null,
      respondedAt: null,
      closedAt: null,
      assignee: null,
      assignedAt: null,
      actions: [],
      version: 0,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  static restore(props: ComplaintCaseProps): ComplaintCase {
    return new ComplaintCase(props);
  }

  snapshot(): ComplaintCaseProps {
    return this.props;
  }

  get version(): number {
    return this.props.version;
  }

  /** El repositorio la llama tras guardar: la versión en la BD subió. */
  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  /** Acciones por guardar (y las vacía). */
  pullNewActions(): CaseAction[] {
    const actions = this.pending;
    this.pending = [];
    return actions;
  }

  deadline(now: Date): Deadline {
    return deadlineOf(this.props.sheet.dueOn, this.props.respondedAt, now);
  }

  /**
   * Proyecta el estado de la tienda (`ComplaintUpdated`, foto completa). Una versión ya vista es
   * `duplicate` y una anterior `stale`: el relay no garantiza el orden.
   */
  syncFromStore(
    update: StoreUpdate,
    input: { readonly actionId: string; readonly now: Date },
  ): 'applied' | 'duplicate' | 'stale' {
    if (update.version === this.props.sourceVersion) return 'duplicate';
    if (update.version < this.props.sourceVersion) return 'stale';
    const status = STATUS_FROM_STORE[update.status];
    const changed = status !== this.props.status;
    this.props = {
      ...this.props,
      status,
      sourceVersion: update.version,
      response: update.response,
      respondedAt: update.respondedAt,
      closedAt: update.closedAt,
      updatedAt: input.now,
    };
    if (changed) {
      this.append({ id: input.actionId, kind: 'status', note: STATUS_NOTE[status], by: null, at: input.now });
    }
    return 'applied';
  }

  /** Responsable de la gestión (null lo quita). Una hoja cerrada ya no se reasigna. */
  assign(
    assignee: StaffRef | null,
    input: { readonly actionId: string; readonly by: StaffRef; readonly now: Date },
  ): Result<boolean, DomainError> {
    if (this.props.status === 'closed') {
      return err(DomainError.conflict('complaints.case_closed', 'La hoja ya está cerrada en la tienda'));
    }
    if ((assignee?.userId ?? null) === (this.props.assignee?.userId ?? null)) return ok(false);
    this.props = {
      ...this.props,
      assignee,
      assignedAt: assignee === null ? null : input.now,
      updatedAt: input.now,
    };
    this.append({
      id: input.actionId,
      kind: 'assignment',
      note: assignee === null ? 'Sin responsable' : `Asignada a ${assignee.name}`,
      by: input.by,
      at: input.now,
    });
    return ok(true);
  }

  /** Nota interna, contacto con el consumidor o remedio ofrecido (RMA, reembolso, cupón). */
  addAction(input: {
    readonly id: string;
    readonly kind: ManualActionKind;
    readonly note: string;
    readonly by: StaffRef;
    readonly now: Date;
  }): Result<CaseAction, DomainError> {
    if (!MANUAL_ACTION_KINDS.includes(input.kind)) {
      return invalid('kind', 'Tipo de acción desconocido');
    }
    const note = input.note.trim();
    if (note.length < CASE_LIMITS.noteMin || note.length > CASE_LIMITS.noteMax) {
      return invalid(
        'note',
        `Describe la acción (entre ${CASE_LIMITS.noteMin} y ${CASE_LIMITS.noteMax} caracteres)`,
      );
    }
    const action: CaseAction = { id: input.id, kind: input.kind, note, by: input.by, at: input.now };
    this.props = { ...this.props, updatedAt: input.now };
    this.append(action);
    return ok(action);
  }

  private append(action: CaseAction): void {
    this.props = { ...this.props, actions: [...this.props.actions, action] };
    this.pending.push(action);
  }
}
