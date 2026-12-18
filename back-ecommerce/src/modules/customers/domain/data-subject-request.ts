import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { addBusinessDays, type IsoDate, limaDate } from '@commerce/peru';
import { EmailAddress } from './contact';

/**
 * Solicitudes de derechos ARCO (Ley 29733, doc 08 §2.2): acceso, rectificación, cancelación y
 * oposición. Se registran todas —las que el titular resuelve solo desde su cuenta y las que llegan
 * por otro canal y atiende el personal— con su plazo legal y la respuesta, como prueba ante la
 * Autoridad Nacional de Protección de Datos Personales.
 */

export const DATA_SUBJECT_REQUEST_TYPES = ['access', 'rectification', 'cancellation', 'opposition'] as const;
export type DataSubjectRequestType = (typeof DATA_SUBJECT_REQUEST_TYPES)[number];

export const DATA_SUBJECT_REQUEST_STATUSES = ['received', 'in_progress', 'completed', 'rejected'] as const;
export type DataSubjectRequestStatus = (typeof DATA_SUBJECT_REQUEST_STATUSES)[number];

/** `self_service`: el titular desde su cuenta; `staff`: llegó por correo u otro canal. */
export const DATA_SUBJECT_REQUEST_CHANNELS = ['self_service', 'staff'] as const;
export type DataSubjectRequestChannel = (typeof DATA_SUBJECT_REQUEST_CHANNELS)[number];

/**
 * Plazo de respuesta en días hábiles contados desde el día siguiente a la recepción (fecha de
 * Lima). ⚠️ Validar con el abogado contra el reglamento vigente (DS 016-2024-JUS).
 */
export const ARCO_RESPONSE_BUSINESS_DAYS: Readonly<Record<DataSubjectRequestType, number>> = {
  access: 20,
  rectification: 10,
  cancellation: 10,
  opposition: 10,
};

export const DATA_SUBJECT_REQUEST_LIMITS = { detailsMax: 2_000, responseMin: 3, responseMax: 5_000 } as const;

export function arcoDueOn(
  receivedAt: Date,
  type: DataSubjectRequestType,
  holidays: ReadonlySet<IsoDate>,
): IsoDate {
  return addBusinessDays(limaDate(receivedAt), ARCO_RESPONSE_BUSINESS_DAYS[type], holidays);
}

export interface DataSubjectRequestProps {
  readonly id: string;
  readonly customerId: string | null;
  readonly email: string;
  readonly type: DataSubjectRequestType;
  readonly channel: DataSubjectRequestChannel;
  readonly status: DataSubjectRequestStatus;
  readonly details: string | null;
  readonly dueOn: IsoDate;
  readonly response: string | null;
  readonly handledByStaffId: string | null;
  readonly completedAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
}

export class DataSubjectRequest extends AggregateRoot {
  private constructor(private props: DataSubjectRequestProps) {
    super(props.id);
  }

  static receive(input: {
    id: string;
    customerId: string | null;
    email: string;
    type: DataSubjectRequestType;
    channel: DataSubjectRequestChannel;
    details: string | null;
    receivedAt: Date;
    holidays: ReadonlySet<IsoDate>;
  }): Result<DataSubjectRequest, DomainError> {
    const email = EmailAddress.create(input.email);
    if (!email.ok) return email;
    const details = input.details?.trim() ?? '';
    if (details.length > DATA_SUBJECT_REQUEST_LIMITS.detailsMax) {
      return err(
        DomainError.validation(
          'customers.invalid_request_details',
          `El detalle admite hasta ${DATA_SUBJECT_REQUEST_LIMITS.detailsMax} caracteres`,
        ),
      );
    }
    return ok(
      new DataSubjectRequest({
        id: input.id,
        customerId: input.customerId,
        email: email.value.value,
        type: input.type,
        channel: input.channel,
        status: 'received',
        details: details === '' ? null : details,
        dueOn: arcoDueOn(input.receivedAt, input.type, input.holidays),
        response: null,
        handledByStaffId: null,
        completedAt: null,
        createdAt: input.receivedAt,
        version: 0,
      }),
    );
  }

  static restore(props: DataSubjectRequestProps): DataSubjectRequest {
    return new DataSubjectRequest(props);
  }

  get type(): DataSubjectRequestType {
    return this.props.type;
  }
  get customerId(): string | null {
    return this.props.customerId;
  }
  get email(): string {
    return this.props.email;
  }
  get version(): number {
    return this.props.version;
  }

  snapshot(): DataSubjectRequestProps {
    return this.props;
  }

  /** El personal empezó a atenderla. */
  start(staffId: string): Result<void, DomainError> {
    if (this.props.status !== 'received') return err(notOpen('received'));
    this.props = { ...this.props, status: 'in_progress', handledByStaffId: staffId };
    return ok(undefined);
  }

  /** Atendida: la respuesta queda como constancia (para la cancelación, tras anonimizar). */
  complete(response: string, staffId: string | null, now: Date): Result<void, DomainError> {
    return this.close('completed', response, staffId, now);
  }

  /** Denegada con su motivo (p. ej. no se pudo verificar la identidad del titular). */
  reject(response: string, staffId: string, now: Date): Result<void, DomainError> {
    return this.close('rejected', response, staffId, now);
  }

  /** La nueva versión tras guardarla. */
  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  private close(
    status: 'completed' | 'rejected',
    response: string,
    staffId: string | null,
    now: Date,
  ): Result<void, DomainError> {
    if (this.props.status === 'completed' || this.props.status === 'rejected') {
      return err(notOpen('received o in_progress'));
    }
    const text = response.trim();
    if (
      text.length < DATA_SUBJECT_REQUEST_LIMITS.responseMin ||
      text.length > DATA_SUBJECT_REQUEST_LIMITS.responseMax
    ) {
      return err(
        DomainError.validation(
          'customers.invalid_request_response',
          `La respuesta debe tener entre ${DATA_SUBJECT_REQUEST_LIMITS.responseMin} y ${DATA_SUBJECT_REQUEST_LIMITS.responseMax} caracteres`,
        ),
      );
    }
    this.props = {
      ...this.props,
      status,
      response: text,
      handledByStaffId: staffId ?? this.props.handledByStaffId,
      completedAt: now,
    };
    return ok(undefined);
  }
}

function notOpen(expected: string): DomainError {
  return DomainError.conflict(
    'customers.request_not_open',
    'La solicitud ya fue atendida o no está en el estado esperado',
    { expected },
  );
}

/** Vencida: sigue abierta y su fecha límite ya pasó (fecha de Lima). */
export function isOverdue(props: Pick<DataSubjectRequestProps, 'status' | 'dueOn'>, today: IsoDate): boolean {
  return (props.status === 'received' || props.status === 'in_progress') && props.dueOn < today;
}

// ─── Cancelación: anonimizar ───────────────────────────────────────────────────

/** Lo que reemplaza a los datos personales (doc 12: los datos personales se anonimizan). */
export const ANONYMIZED_NAME = 'Anonimizado';

/** Correo de reemplazo, único por titular (dominio reservado `.invalid`, RFC 2606). */
export function anonymizedEmail(subjectId: string): string {
  return `anonimizado+${subjectId}@anonimizado.invalid`;
}

/** Lo que impide anonimizar ahora: pedidos o devoluciones que todavía necesitan los datos. */
export interface PendingObligations {
  /** Números de pedidos sin pagar todavía (se cancelan o vencen solos en 30 min). */
  readonly unpaidOrders: readonly number[];
  /** Pagados y aún no entregados (el courier necesita la dirección). */
  readonly ordersInProgress: readonly number[];
  /** Números de devoluciones abiertas (falta recibir, inspeccionar o reembolsar). */
  readonly returnsInProgress: readonly string[];
}

export function ensureCanAnonymize(obligations: PendingObligations): Result<void, DomainError> {
  const { unpaidOrders, ordersInProgress, returnsInProgress } = obligations;
  if (unpaidOrders.length + ordersInProgress.length + returnsInProgress.length === 0) return ok(undefined);
  return err(
    DomainError.conflict(
      'customers.cancellation_blocked',
      'Hay pedidos o devoluciones en curso; podrás eliminar la cuenta cuando terminen',
      {
        unpaidOrders: [...unpaidOrders],
        ordersInProgress: [...ordersInProgress],
        returnsInProgress: [...returnsInProgress],
      },
    ),
  );
}
