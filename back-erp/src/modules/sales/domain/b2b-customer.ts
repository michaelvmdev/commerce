import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, Ruc } from '@commerce/peru';

/**
 * Cliente B2B (doc 15 §2 y §7): maestro propio del ERP sobre la fila `customers` (`kind = b2b`),
 * identificado por su **RUC** (no cambia). Lleva sus contactos, la lista de precios acordada, si es
 * agente de retención o buen contribuyente, el vendedor y la **línea de crédito**.
 *
 * Crédito (decisión §16.4): todo cliente nace **al contado**; el crédito se pide con un límite y un
 * plazo (15, 30 o 60 días) y lo aprueba `admin` con el motor de aprobaciones (`customer_credit`).
 * Mientras se decide, rige la línea anterior (si había). Suspenderla vuelve al contado.
 */

export const B2B_CUSTOMER_STATUSES = ['active', 'credit_hold', 'blocked'] as const;
export type B2bCustomerStatus = (typeof B2B_CUSTOMER_STATUSES)[number];

export const CREDIT_TERMS_DAYS = [15, 30, 60] as const;
export type CreditTermsDays = (typeof CREDIT_TERMS_DAYS)[number];

/** `pending`: primera solicitud sin decidir; `rejected`: se negó la primera; `suspended`: al contado. */
export type CreditStatus = 'pending' | 'active' | 'suspended' | 'rejected';

export const B2B_LIMITS = {
  legalName: 200,
  tradeName: 200,
  fiscalAddress: 250,
  email: 254,
  phone: 20,
  notes: 2_000,
  contacts: 10,
  contactName: 160,
  contactRole: 60,
  /** S/ 10 000 000 en céntimos. */
  maxCreditLimitCents: 1_000_000_000,
} as const;

export interface B2bContact {
  readonly id: string;
  readonly name: string;
  readonly role: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isPrimary: boolean;
}

export interface CreditRequest {
  readonly limitCents: number;
  readonly termsDays: CreditTermsDays;
  readonly approvalRequestId: string;
  readonly notes: string | null;
}

export interface CreditLine {
  /** Límite vigente (0 mientras no se aprobó ninguno). */
  readonly limitCents: number;
  readonly termsDays: number;
  readonly status: CreditStatus;
  readonly approvedByUserId: string | null;
  readonly approvedAt: Date | null;
  readonly reviewOn: IsoDate | null;
  readonly notes: string | null;
  /** Solicitud en curso (aumento, primera línea o reactivación). */
  readonly request: CreditRequest | null;
}

export interface B2bCustomerData {
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly fiscalAddress: string;
  readonly ubigeoCode: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isWithholdingAgent: boolean;
  readonly isGoodTaxpayer: boolean;
  readonly priceListId: string | null;
  readonly salesRepUserId: string | null;
}

export interface B2bCustomerProps extends B2bCustomerData {
  readonly id: string;
  readonly documentNumber: string;
  readonly status: B2bCustomerStatus;
  readonly contacts: readonly B2bContact[];
  readonly credit: CreditLine | null;
  readonly version: number;
}

export interface B2bCustomerInput {
  readonly legalName: string;
  readonly tradeName?: string | null;
  readonly fiscalAddress: string;
  readonly ubigeoCode?: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly isWithholdingAgent?: boolean;
  readonly isGoodTaxpayer?: boolean;
  readonly priceListId?: string | null;
  readonly salesRepUserId?: string | null;
}

export interface ContactInput {
  readonly name: string;
  readonly role?: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly isPrimary?: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9 ()-]{6,20}$/;
const UBIGEO = /^\d{6}$/;

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

function text(value: string | null | undefined, max: number): string | null | false {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) return null;
  return trimmed.length > max ? false : trimmed;
}

function validateData(input: B2bCustomerInput): Result<B2bCustomerData, DomainError> {
  const legalName = text(input.legalName, B2B_LIMITS.legalName);
  if (legalName === null || legalName === false)
    return invalid('sales.invalid_customer', 'La razón social es obligatoria (hasta 200 caracteres)', {
      field: 'legalName',
    });
  const fiscalAddress = text(input.fiscalAddress, B2B_LIMITS.fiscalAddress);
  if (fiscalAddress === null || fiscalAddress === false)
    return invalid('sales.invalid_customer', 'El domicilio fiscal es obligatorio (hasta 250 caracteres)', {
      field: 'fiscalAddress',
    });
  const tradeName = text(input.tradeName, B2B_LIMITS.tradeName);
  if (tradeName === false)
    return invalid('sales.invalid_customer', 'El nombre comercial admite hasta 200 caracteres', {
      field: 'tradeName',
    });
  const email = text(input.email, B2B_LIMITS.email);
  if (email === false || (email !== null && !EMAIL.test(email)))
    return invalid('sales.invalid_customer', 'El correo no es válido', { field: 'email' });
  const phone = text(input.phone, B2B_LIMITS.phone);
  if (phone === false || (phone !== null && !PHONE.test(phone)))
    return invalid('sales.invalid_customer', 'El teléfono no es válido', { field: 'phone' });
  const ubigeoCode = text(input.ubigeoCode, 6);
  if (ubigeoCode === false || (ubigeoCode !== null && !UBIGEO.test(ubigeoCode)))
    return invalid('sales.invalid_customer', 'El Ubigeo debe tener 6 dígitos', { field: 'ubigeoCode' });
  return ok({
    legalName,
    tradeName,
    fiscalAddress,
    ubigeoCode,
    email: email?.toLowerCase() ?? null,
    phone,
    isWithholdingAgent: input.isWithholdingAgent ?? false,
    isGoodTaxpayer: input.isGoodTaxpayer ?? false,
    priceListId: input.priceListId ?? null,
    salesRepUserId: input.salesRepUserId ?? null,
  });
}

function validateContacts(
  inputs: readonly ContactInput[],
  ids: readonly string[],
): Result<B2bContact[], DomainError> {
  if (inputs.length > B2B_LIMITS.contacts)
    return invalid('sales.invalid_contacts', 'Un cliente admite hasta 10 contactos');
  const contacts: B2bContact[] = [];
  for (const [index, input] of inputs.entries()) {
    const name = text(input.name, B2B_LIMITS.contactName);
    const role = text(input.role, B2B_LIMITS.contactRole);
    const email = text(input.email, B2B_LIMITS.email);
    const phone = text(input.phone, B2B_LIMITS.phone);
    if (
      name === null ||
      name === false ||
      role === false ||
      email === false ||
      phone === false ||
      (email !== null && !EMAIL.test(email)) ||
      (phone !== null && !PHONE.test(phone))
    ) {
      return invalid(
        'sales.invalid_contacts',
        'Un contacto no es válido: nombre obligatorio, correo y teléfono válidos',
        {
          index,
        },
      );
    }
    const id = ids[index];
    if (id === undefined) throw new Error('Faltan ids para los contactos');
    contacts.push({
      id,
      name,
      role,
      email: email?.toLowerCase() ?? null,
      phone,
      isPrimary: input.isPrimary ?? false,
    });
  }
  const primaries = contacts.filter((contact) => contact.isPrimary).length;
  if (primaries > 1) return invalid('sales.invalid_contacts', 'Solo un contacto puede ser el principal');
  if (primaries === 0 && contacts.length > 0) contacts[0] = { ...contacts[0]!, isPrimary: true };
  return ok(contacts);
}

export class B2bCustomer {
  private constructor(private props: B2bCustomerProps) {}

  static restore(props: B2bCustomerProps): B2bCustomer {
    return new B2bCustomer(props);
  }

  static create(input: {
    id: string;
    documentNumber: string;
    data: B2bCustomerInput;
    contacts: readonly ContactInput[];
    contactIds: readonly string[];
  }): Result<B2bCustomer, DomainError> {
    const ruc = Ruc.create(input.documentNumber);
    if (!ruc.ok) return ruc;
    const data = validateData(input.data);
    if (!data.ok) return data;
    const contacts = validateContacts(input.contacts, input.contactIds);
    if (!contacts.ok) return contacts;
    return ok(
      new B2bCustomer({
        id: input.id,
        documentNumber: ruc.value.value,
        ...data.value,
        status: 'active',
        contacts: contacts.value,
        credit: null,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): B2bCustomerProps {
    return this.props;
  }

  /** Plazo de pago de un pedido nuevo: el de la línea activa; si no hay, contado (0). */
  get paymentTermsDays(): number {
    return this.props.credit?.status === 'active' ? this.props.credit.termsDays : 0;
  }

  /** Límite que se puede usar hoy (0 si no hay línea activa). */
  get creditLimitCents(): number {
    return this.props.credit?.status === 'active' ? this.props.credit.limitCents : 0;
  }

  update(
    data: B2bCustomerInput,
    contacts: readonly ContactInput[],
    contactIds: readonly string[],
  ): Result<void, DomainError> {
    const validData = validateData(data);
    if (!validData.ok) return validData;
    const validContacts = validateContacts(contacts, contactIds);
    if (!validContacts.ok) return validContacts;
    this.props = {
      ...this.props,
      ...validData.value,
      contacts: validContacts.value,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Bloquear o desbloquear a mano (bloqueado: no se le cotiza ni vende). */
  setBlocked(blocked: boolean): Result<boolean, DomainError> {
    const status: B2bCustomerStatus = blocked ? 'blocked' : 'active';
    if (this.props.status === status) return ok(false);
    if (!blocked && this.props.status !== 'blocked') return ok(false);
    this.props = { ...this.props, status, version: this.props.version + 1 };
    return ok(true);
  }

  /**
   * Retención por cobranza (doc 15 §7 y §8.4: deuda vencida en el paso que bloquea): los pedidos
   * nuevos quedan en `credit_hold`. Un cliente bloqueado a mano sigue bloqueado.
   */
  holdForCollections(): boolean {
    if (this.props.status !== 'active') return false;
    this.props = { ...this.props, status: 'credit_hold', version: this.props.version + 1 };
    return true;
  }

  /** Se libera solo cuando ya no debe nada vencido (doc 15 §7: «Liberación: pago»). */
  releaseCollectionsHold(): boolean {
    if (this.props.status !== 'credit_hold') return false;
    this.props = { ...this.props, status: 'active', version: this.props.version + 1 };
    return true;
  }

  /** Puede recibir cotizaciones y pedidos (no bloqueado). */
  canSell(): Result<void, DomainError> {
    if (this.props.status === 'blocked')
      return err(
        DomainError.businessRule('sales.customer_blocked', 'El cliente está bloqueado: no se le vende'),
      );
    return ok(undefined);
  }

  /** Valida una solicitud de crédito antes de pedir la aprobación. */
  static validateCreditRequest(input: {
    limitCents: number;
    termsDays: number;
    reviewOn: IsoDate | null;
    today: IsoDate;
    notes: string | null;
  }): Result<
    { limitCents: number; termsDays: CreditTermsDays; reviewOn: IsoDate | null; notes: string | null },
    DomainError
  > {
    if (
      !Number.isSafeInteger(input.limitCents) ||
      input.limitCents <= 0 ||
      input.limitCents > B2B_LIMITS.maxCreditLimitCents
    )
      return invalid('sales.invalid_credit', 'El límite debe estar entre S/ 0.01 y S/ 10 000 000', {
        field: 'limitCents',
      });
    if (!(CREDIT_TERMS_DAYS as readonly number[]).includes(input.termsDays))
      return invalid('sales.invalid_credit', 'El plazo debe ser de 15, 30 o 60 días', { field: 'termsDays' });
    if (input.reviewOn !== null && input.reviewOn <= input.today)
      return invalid('sales.invalid_credit', 'La fecha de revisión debe ser futura', { field: 'reviewOn' });
    const notes = text(input.notes, B2B_LIMITS.notes);
    if (notes === false)
      return invalid('sales.invalid_credit', 'El sustento admite hasta 2 000 caracteres', { field: 'notes' });
    return ok({
      limitCents: input.limitCents,
      termsDays: input.termsDays as CreditTermsDays,
      reviewOn: input.reviewOn,
      notes,
    });
  }

  /** Abre la solicitud: la línea anterior sigue rigiendo hasta que se decida. */
  requestCredit(request: {
    limitCents: number;
    termsDays: CreditTermsDays;
    reviewOn: IsoDate | null;
    notes: string | null;
    approvalRequestId: string;
  }): Result<void, DomainError> {
    if ((this.props.credit?.request ?? null) !== null)
      return err(
        DomainError.conflict('sales.credit_request_pending', 'Ya hay una solicitud de crédito en curso'),
      );
    const current = this.props.credit;
    this.props = {
      ...this.props,
      credit: {
        limitCents: current?.limitCents ?? 0,
        termsDays: current?.termsDays ?? request.termsDays,
        status: current === null || current.status === 'rejected' ? 'pending' : current.status,
        approvedByUserId: current?.approvedByUserId ?? null,
        approvedAt: current?.approvedAt ?? null,
        reviewOn: request.reviewOn ?? current?.reviewOn ?? null,
        notes: current?.notes ?? null,
        request: {
          limitCents: request.limitCents,
          termsDays: request.termsDays,
          approvalRequestId: request.approvalRequestId,
          notes: request.notes,
        },
      },
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Se decidió la solicitud. false si no era la que está en curso. */
  resolveCreditRequest(
    approvalRequestId: string,
    outcome: 'approved' | 'rejected' | 'cancelled',
    decidedByUserId: string | null,
    now: Date,
  ): boolean {
    const credit = this.props.credit;
    if (credit?.request?.approvalRequestId !== approvalRequestId) return false;
    const request = credit.request;
    let next: CreditLine | null;
    if (outcome === 'approved') {
      next = {
        ...credit,
        limitCents: request.limitCents,
        termsDays: request.termsDays,
        status: 'active',
        approvedByUserId: decidedByUserId,
        approvedAt: now,
        notes: request.notes,
        request: null,
      };
    } else if (credit.status !== 'pending') {
      // Rige la línea que había (activa o suspendida).
      next = { ...credit, request: null };
    } else {
      // La primera solicitud: rechazada queda registrada; retirada, como si no se hubiera pedido.
      next = outcome === 'rejected' ? { ...credit, status: 'rejected', request: null } : null;
    }
    this.props = { ...this.props, credit: next, version: this.props.version + 1 };
    return true;
  }

  /** Vuelve al contado (los pedidos nuevos no usan crédito). */
  suspendCredit(reason: string | null): Result<boolean, DomainError> {
    const credit = this.props.credit;
    if (credit === null || credit.status !== 'active') return ok(false);
    const notes = text(reason, B2B_LIMITS.notes);
    this.props = {
      ...this.props,
      credit: {
        ...credit,
        status: 'suspended',
        notes: notes === false ? credit.notes : (notes ?? credit.notes),
      },
      version: this.props.version + 1,
    };
    return ok(true);
  }
}

export type CreditHoldReason = 'customer_on_hold' | 'over_limit' | 'overdue';

/**
 * Control de crédito de un pedido nuevo (doc 15 §4.2): al contado no usa crédito; con línea activa,
 * la exposición más el pedido no debe pasar el límite ni haber deuda vencida. Un cliente retenido
 * por cobranza (`credit_hold`) siempre retiene.
 */
export function creditCheck(
  customer: B2bCustomer,
  facts: { readonly exposureCents: number; readonly overdueCents: number },
  orderTotalCents: number,
): readonly CreditHoldReason[] {
  const props = customer.snapshot();
  const reasons: CreditHoldReason[] = [];
  if (props.status === 'credit_hold') reasons.push('customer_on_hold');
  if (customer.paymentTermsDays === 0) return reasons;
  if (facts.exposureCents + orderTotalCents > customer.creditLimitCents) reasons.push('over_limit');
  if (facts.overdueCents > 0) reasons.push('overdue');
  return reasons;
}
