import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import {
  addBusinessDays,
  IdentityDocument,
  type IdentityDocumentType,
  type IsoDate,
  limaDate,
} from '@commerce/peru';

/**
 * Hoja del Libro de Reclamaciones virtual (doc 06 §6, doc 10 §3.3). Se registra **sin exigir
 * cuenta ni número de pedido**, recibe un correlativo sin huecos por año («2026-000123») y debe
 * responderse en **15 días hábiles improrrogables** (DS 101-2022-PCM). Lo que declaró el
 * consumidor y la respuesta no cambian una vez registrados (también lo impide la BD).
 */

export type ComplaintKind = 'claim' | 'grievance';
export type GoodType = 'product' | 'service';
export type ResponseChannel = 'email' | 'address';
export type ComplaintStatus = 'filed' | 'in_review' | 'answered' | 'closed';

export const COMPLAINT_KINDS: readonly ComplaintKind[] = ['claim', 'grievance'];
export const GOOD_TYPES: readonly GoodType[] = ['product', 'service'];
export const RESPONSE_CHANNELS: readonly ResponseChannel[] = ['email', 'address'];
export const COMPLAINT_STATUSES: readonly ComplaintStatus[] = ['filed', 'in_review', 'answered', 'closed'];
export const IDENTITY_DOCUMENT_TYPES: readonly IdentityDocumentType[] = ['dni', 'ce', 'ruc', 'passport'];

/** Plazo legal de respuesta (improrrogable). */
export const RESPONSE_BUSINESS_DAYS = 15;
/** Desde cuántos días calendario restantes el plazo se muestra «por vencer». */
export const DUE_SOON_DAYS = 3;

const MAX_AMOUNT_CENTS = 100_000_000_000;
const MAX_TEXT = 5_000;
const MAX_RESPONSE = 10_000;

export interface ConsumerData {
  readonly name: string;
  readonly documentType: IdentityDocumentType;
  readonly documentNumber: string;
  readonly address: string;
  readonly phone: string | null;
  readonly email: string;
  /** Si es menor de edad, la hoja la presenta su padre, madre o apoderado. */
  readonly isMinor: boolean;
  readonly guardianName: string | null;
}

export interface ContractedGood {
  readonly type: GoodType;
  readonly description: string;
  readonly amountClaimedCents: number | null;
  /** Opcional: nunca se exige (Indecopi sanciona pedirlo como requisito). */
  readonly orderNumber: string | null;
}

/** Lo que declara el consumidor en la hoja. */
export interface ComplaintSheet {
  readonly kind: ComplaintKind;
  readonly consumer: ConsumerData;
  readonly good: ContractedGood;
  readonly detail: string;
  readonly consumerRequest: string;
  readonly responseChannel: ResponseChannel;
}

const invalid = (field: string, message: string) =>
  err(DomainError.validation(`complaints.invalid_${field}`, message, { field }));

/** Texto obligatorio: sin espacios a los lados y con un máximo. */
function requiredText(value: string, max: number): string | null {
  const text = value.trim();
  return text.length === 0 || text.length > max ? null : text;
}

function oneLine(value: string, max: number): string | null {
  return requiredText(value.replace(/\s+/g, ' '), max);
}

/** Celular peruano de 9 dígitos → E.164; otros números se guardan como se escribieron (sin separadores). */
function normalizePhone(raw: string | null): Result<string | null, DomainError> {
  if (raw === null || raw.trim() === '') return ok(null);
  const compact = raw.replace(/[\s().-]/g, '');
  if (!/^\+?\d{6,15}$/.test(compact)) {
    return invalid('phone', 'Teléfono de 6 a 15 dígitos (puede empezar con +)');
  }
  if (/^9\d{8}$/.test(compact)) return ok(`+51${compact}`);
  return ok(compact);
}

export function validateSheet(input: ComplaintSheet): Result<ComplaintSheet, DomainError> {
  if (!COMPLAINT_KINDS.includes(input.kind)) {
    return invalid('kind', 'Elige «reclamo» (producto o servicio) o «queja» (atención)');
  }
  const c = input.consumer;
  const name = oneLine(c.name, 200);
  if (name === null) return invalid('name', 'Escribe tu nombre completo (hasta 200 caracteres)');
  if (!IDENTITY_DOCUMENT_TYPES.includes(c.documentType)) {
    return invalid('document_type', 'Tipo de documento desconocido');
  }
  const document = IdentityDocument.create(c.documentType, c.documentNumber);
  if (!document.ok) return document;
  const address = oneLine(c.address, 250);
  if (address === null) return invalid('address', 'Escribe tu domicilio (hasta 250 caracteres)');
  const phone = normalizePhone(c.phone);
  if (!phone.ok) return phone;
  const email = c.email.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return invalid('email', 'Correo electrónico inválido: allí enviamos la constancia');
  }
  let guardianName: string | null = null;
  if (c.isMinor) {
    guardianName = oneLine(c.guardianName ?? '', 200);
    if (guardianName === null) {
      return invalid(
        'guardian_name',
        'Si eres menor de edad, indica el nombre de tu padre, madre o apoderado',
      );
    }
  }

  const g = input.good;
  if (!GOOD_TYPES.includes(g.type)) return invalid('good_type', 'Elige producto o servicio');
  const description = oneLine(g.description, 500);
  if (description === null) {
    return invalid('good_description', 'Describe el producto o servicio (hasta 500 caracteres)');
  }
  const amount = g.amountClaimedCents;
  if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_AMOUNT_CENTS)) {
    return invalid('amount', 'Monto reclamado inválido');
  }
  let orderNumber: string | null = null;
  if (g.orderNumber !== null && g.orderNumber.trim() !== '') {
    orderNumber = g.orderNumber.trim().replace(/^#/, '');
    if (!/^[A-Za-z0-9-]{1,30}$/.test(orderNumber)) {
      return invalid('order_number', 'Número de pedido inválido (puedes dejarlo vacío)');
    }
  }

  const detail = requiredText(input.detail, MAX_TEXT);
  if (detail === null) return invalid('detail', 'Cuéntanos qué pasó (hasta 5 000 caracteres)');
  const consumerRequest = requiredText(input.consumerRequest, MAX_TEXT);
  if (consumerRequest === null) {
    return invalid('consumer_request', 'Indica qué solicitas (hasta 5 000 caracteres)');
  }
  if (!RESPONSE_CHANNELS.includes(input.responseChannel)) {
    return invalid('response_channel', 'Elige recibir la respuesta por correo o en tu domicilio');
  }

  return ok({
    kind: input.kind,
    consumer: {
      name,
      documentType: document.value.type,
      documentNumber: document.value.number,
      address,
      phone: phone.value,
      email,
      isMinor: c.isMinor,
      guardianName,
    },
    good: { type: g.type, description, amountClaimedCents: amount, orderNumber },
    detail,
    consumerRequest,
    responseChannel: input.responseChannel,
  });
}

/** Correlativo visible: «2026-000123». */
export function complaintCode(year: number, sequence: number): string {
  return `${year}-${String(sequence).padStart(6, '0')}`;
}

/** Año del correlativo: el de la fecha de Lima en que se registró. */
export function complaintYear(filedAt: Date): number {
  return Number(limaDate(filedAt).slice(0, 4));
}

/** Vence a los 15 días hábiles contados desde el día siguiente al registro (fecha de Lima). */
export function responseDueOn(filedAt: Date, holidays: ReadonlySet<IsoDate>): IsoDate {
  return addBusinessDays(limaDate(filedAt), RESPONSE_BUSINESS_DAYS, holidays);
}

export type DeadlineState = 'on_time' | 'due_soon' | 'overdue' | 'answered_on_time' | 'answered_late';

export interface Deadline {
  readonly state: DeadlineState;
  /** Días calendario hasta el vencimiento (negativo si ya venció); null si ya se respondió. */
  readonly daysLeft: number | null;
}

/** Semáforo del plazo para la bandeja del backoffice. */
export function deadlineOf(dueOn: IsoDate, respondedAt: Date | null, now: Date): Deadline {
  if (respondedAt !== null) {
    return { state: limaDate(respondedAt) <= dueOn ? 'answered_on_time' : 'answered_late', daysLeft: null };
  }
  const daysLeft = Math.round(
    (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${limaDate(now)}T00:00:00Z`)) / 86_400_000,
  );
  if (daysLeft < 0) return { state: 'overdue', daysLeft };
  return { state: daysLeft <= DUE_SOON_DAYS ? 'due_soon' : 'on_time', daysLeft };
}

export interface ComplaintProps {
  readonly id: string;
  readonly year: number;
  readonly sequence: number;
  readonly code: string;
  readonly sheet: ComplaintSheet;
  /** El pedido que coincide con el número declarado, si existe (solo referencia). */
  readonly orderId: string | null;
  readonly status: ComplaintStatus;
  readonly filedAt: Date;
  readonly dueOn: IsoDate;
  readonly acknowledgmentSentAt: Date | null;
  readonly response: string | null;
  readonly respondedAt: Date | null;
  readonly respondedByStaffId: string | null;
  readonly responseSentAt: Date | null;
  readonly closedAt: Date | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly version: number;
}

export interface FileComplaintInput {
  readonly id: string;
  readonly sequence: number;
  /** Ya validada con `validateSheet`. */
  readonly sheet: ComplaintSheet;
  readonly orderId: string | null;
  readonly filedAt: Date;
  readonly holidays: ReadonlySet<IsoDate>;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

const transition = (code: string, message: string) => err(DomainError.conflict(code, message));

export class Complaint extends AggregateRoot {
  private constructor(private props: ComplaintProps) {
    super(props.id);
  }

  static file(input: FileComplaintInput): Complaint {
    const year = complaintYear(input.filedAt);
    return new Complaint({
      id: input.id,
      year,
      sequence: input.sequence,
      code: complaintCode(year, input.sequence),
      sheet: input.sheet,
      orderId: input.orderId,
      status: 'filed',
      filedAt: input.filedAt,
      dueOn: responseDueOn(input.filedAt, input.holidays),
      acknowledgmentSentAt: null,
      response: null,
      respondedAt: null,
      respondedByStaffId: null,
      responseSentAt: null,
      closedAt: null,
      ip: input.ip,
      userAgent: input.userAgent,
      version: 0,
    });
  }

  static restore(props: ComplaintProps): Complaint {
    return new Complaint({ ...props });
  }

  get snapshot(): ComplaintProps {
    return this.props;
  }

  get version(): number {
    return this.props.version;
  }

  get code(): string {
    return this.props.code;
  }

  get status(): ComplaintStatus {
    return this.props.status;
  }

  /** La respuesta se envía por correo solo si el consumidor eligió ese medio. */
  get respondsByEmail(): boolean {
    return this.props.sheet.responseChannel === 'email';
  }

  deadline(now: Date): Deadline {
    return deadlineOf(this.props.dueOn, this.props.respondedAt, now);
  }

  /** Solo el dueño del correo puede consultar su hoja (con el correlativo). */
  belongsTo(email: string): boolean {
    return this.props.sheet.consumer.email === email.trim().toLowerCase();
  }

  /** El repositorio la llama tras guardar: la versión en la BD subió. */
  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  markAcknowledged(at: Date): void {
    this.props = { ...this.props, acknowledgmentSentAt: at };
  }

  startReview(): Result<void, DomainError> {
    if (this.props.status !== 'filed') {
      return transition('complaints.not_filed', 'Solo una hoja recién registrada pasa a revisión');
    }
    this.props = { ...this.props, status: 'in_review' };
    return ok(undefined);
  }

  /** La respuesta es única y definitiva; se puede dar aunque el plazo haya vencido (queda como tardía). */
  respond(text: string, staffId: string, at: Date): Result<void, DomainError> {
    if (this.props.status !== 'filed' && this.props.status !== 'in_review') {
      return transition('complaints.already_answered', 'La hoja ya tiene respuesta');
    }
    const response = requiredText(text, MAX_RESPONSE);
    if (response === null) {
      return invalid('response', 'Escribe la respuesta al consumidor (hasta 10 000 caracteres)');
    }
    this.props = {
      ...this.props,
      status: 'answered',
      response,
      respondedAt: at,
      respondedByStaffId: staffId,
    };
    return ok(undefined);
  }

  markResponseSent(at: Date): void {
    this.props = { ...this.props, responseSentAt: at };
  }

  close(at: Date): Result<void, DomainError> {
    if (this.props.status !== 'answered') {
      return transition('complaints.not_answered', 'Solo se cierra una hoja ya respondida');
    }
    this.props = { ...this.props, status: 'closed', closedAt: at };
    return ok(undefined);
  }
}
