import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { IdentityDocument } from '@commerce/peru';

/**
 * Maestro de proveedores (doc 14 §2). El documento (RUC con dígito verificador, DNI, CE, pasaporte o
 * identificación tributaria extranjera para los no domiciliados) no cambia después de crearlo.
 */

export const SUPPLIER_STATUSES = ['prospect', 'active', 'blocked', 'inactive'] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

export const SUPPLIER_KINDS = ['goods', 'services', 'import', 'individual', 'non_domiciled'] as const;
export type SupplierKind = (typeof SUPPLIER_KINDS)[number];

export const PARTY_DOCUMENT_TYPES = ['ruc', 'dni', 'ce', 'passport', 'foreign_tax_id'] as const;
export type PartyDocumentType = (typeof PARTY_DOCUMENT_TYPES)[number];

export const BANK_ACCOUNT_KINDS = ['regular', 'detraction'] as const;
export type BankAccountKind = (typeof BANK_ACCOUNT_KINDS)[number];

export type VerificationStatus = 'pending' | 'verified' | 'rejected';

export const PURCHASE_CURRENCIES = ['PEN', 'USD'] as const;
export type PurchaseCurrency = (typeof PURCHASE_CURRENCIES)[number];

export const SUPPLIER_LIMITS = {
  legalName: 200,
  tradeName: 200,
  fiscalAddress: 250,
  email: 254,
  phone: 20,
  website: 200,
  notes: 2_000,
  paymentTermsDays: 365,
  contacts: 20,
  contactName: 160,
  contactRole: 60,
  activeBankAccounts: 10,
  bankName: 80,
  holderName: 200,
} as const;

/** Cuentas de detracciones: siempre en el Banco de la Nación y en soles (doc 14 §9.2). */
export const DETRACTION_BANK = 'Banco de la Nación';

/** Estados a los que se puede pasar desde cada uno (doc 14 §2: bloqueado = no se le compra ni paga). */
const TRANSITIONS: Record<SupplierStatus, readonly SupplierStatus[]> = {
  prospect: ['active', 'inactive'],
  active: ['blocked', 'inactive'],
  blocked: ['active', 'inactive'],
  inactive: ['active'],
};

export interface SupplierContact {
  readonly id: string;
  readonly name: string;
  readonly role: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isPrimary: boolean;
}

export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

export interface SupplierBankAccount {
  readonly id: string;
  readonly kind: BankAccountKind;
  readonly bankName: string;
  readonly currency: PurchaseCurrency;
  readonly accountNumber: string;
  readonly cci: string | null;
  readonly holderName: string;
  readonly verificationStatus: VerificationStatus;
  /** Cómo se verificó (hoy siempre `approval`: la decisión y su comentario están en `approvals`). */
  readonly verificationMethod: string | null;
  readonly verifiedByUserId: string | null;
  readonly verifiedAt: Date | null;
  readonly createdByUserId: string;
  readonly isActive: boolean;
  readonly createdAt: Date;
}

export interface SupplierData {
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly kind: SupplierKind;
  readonly country: string;
  readonly fiscalAddress: string | null;
  readonly ubigeoCode: string | null;
  readonly paymentTermsDays: number;
  readonly currency: PurchaseCurrency;
  readonly isPerceptionAgent: boolean;
  readonly isWithholdingAgent: boolean;
  readonly isGoodTaxpayer: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  readonly website: string | null;
  readonly notes: string | null;
}

export interface SupplierProps extends SupplierData {
  readonly id: string;
  readonly documentType: PartyDocumentType;
  readonly documentNumber: string;
  readonly status: SupplierStatus;
  readonly contacts: readonly SupplierContact[];
  readonly bankAccounts: readonly SupplierBankAccount[];
  readonly createdAt: Date;
  readonly version: number;
}

export interface ContactInput {
  readonly name: string;
  readonly role?: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly isPrimary?: boolean;
}

export interface BankAccountInput {
  readonly kind: BankAccountKind;
  readonly bankName: string;
  readonly currency: PurchaseCurrency;
  readonly accountNumber: string;
  readonly cci: string | null;
  readonly holderName: string;
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function optionalText(value: string | null | undefined, max: number): string | null | false {
  const text = value?.trim() ?? '';
  if (text.length === 0) return null;
  return text.length > max ? false : text;
}

function normalizeDocument(type: PartyDocumentType, raw: string): Result<string, DomainError> {
  if (type === 'foreign_tax_id') {
    const value = raw.trim().toUpperCase();
    return /^[A-Z0-9][A-Z0-9-]{2,19}$/.test(value)
      ? ok(value)
      : invalid(
          'purchasing.invalid_document',
          'La identificación tributaria extranjera debe tener de 3 a 20 letras, dígitos o guiones',
        );
  }
  const document = IdentityDocument.create(type, raw);
  return document.ok ? ok(document.value.number) : document;
}

function validateData(
  data: SupplierData,
  documentType: PartyDocumentType,
): Result<SupplierData, DomainError> {
  const legalName = data.legalName.trim();
  if (legalName.length < 2 || legalName.length > SUPPLIER_LIMITS.legalName) {
    return invalid('purchasing.invalid_legal_name', 'Indica la razón social (2 a 200 caracteres)');
  }
  const country = data.country.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    return invalid('purchasing.invalid_country', 'El país va en código ISO de 2 letras (PE, US…)');
  }
  const foreign = documentType === 'foreign_tax_id';
  if (foreign !== (country !== 'PE')) {
    return invalid(
      'purchasing.document_country_mismatch',
      foreign
        ? 'Un proveedor con identificación extranjera no puede ser de Perú'
        : 'Un proveedor extranjero se registra con su identificación tributaria extranjera',
    );
  }
  if (data.kind === 'non_domiciled' && !foreign) {
    return invalid('purchasing.document_country_mismatch', 'Un proveedor no domiciliado no es de Perú');
  }
  const tradeName = optionalText(data.tradeName, SUPPLIER_LIMITS.tradeName);
  const fiscalAddress = optionalText(data.fiscalAddress, SUPPLIER_LIMITS.fiscalAddress);
  const email = optionalText(data.email, SUPPLIER_LIMITS.email);
  const phone = optionalText(data.phone, SUPPLIER_LIMITS.phone);
  const website = optionalText(data.website, SUPPLIER_LIMITS.website);
  const notes = optionalText(data.notes, SUPPLIER_LIMITS.notes);
  if (
    tradeName === false ||
    fiscalAddress === false ||
    phone === false ||
    website === false ||
    notes === false
  ) {
    return invalid('purchasing.invalid_text', 'Algún dato supera el largo permitido');
  }
  if (email === false || (email !== null && !EMAIL.test(email))) {
    return invalid('purchasing.invalid_email', 'El correo no es válido');
  }
  const ubigeoCode = data.ubigeoCode?.trim() ?? '';
  if (ubigeoCode.length > 0 && (!/^\d{6}$/.test(ubigeoCode) || foreign)) {
    return invalid(
      'purchasing.invalid_ubigeo',
      'El Ubigeo es el código de 6 dígitos de un distrito del Perú',
    );
  }
  if (
    !Number.isInteger(data.paymentTermsDays) ||
    data.paymentTermsDays < 0 ||
    data.paymentTermsDays > SUPPLIER_LIMITS.paymentTermsDays
  ) {
    return invalid('purchasing.invalid_payment_terms', 'El plazo de pago va de 0 (contado) a 365 días');
  }
  return ok({
    ...data,
    legalName,
    country,
    tradeName,
    fiscalAddress,
    ubigeoCode: ubigeoCode.length > 0 ? ubigeoCode : null,
    email: email === null ? null : email.toLowerCase(),
    phone,
    website,
    notes,
  });
}

function buildContacts(
  inputs: readonly ContactInput[],
  ids: readonly string[],
): Result<SupplierContact[], DomainError> {
  if (inputs.length > SUPPLIER_LIMITS.contacts) {
    return invalid('purchasing.too_many_contacts', `Hasta ${SUPPLIER_LIMITS.contacts} contactos`);
  }
  if (inputs.filter((contact) => contact.isPrimary === true).length > 1) {
    return invalid('purchasing.invalid_contacts', 'Solo un contacto puede ser el principal');
  }
  const contacts: SupplierContact[] = [];
  for (const [index, input] of inputs.entries()) {
    const id = ids[index];
    if (id === undefined) throw new Error('Falta el id de un contacto');
    const name = input.name.trim();
    const role = optionalText(input.role, SUPPLIER_LIMITS.contactRole);
    const email = optionalText(input.email, SUPPLIER_LIMITS.email);
    const phone = optionalText(input.phone, SUPPLIER_LIMITS.phone);
    if (name.length < 2 || name.length > SUPPLIER_LIMITS.contactName || role === false || phone === false) {
      return invalid('purchasing.invalid_contacts', 'Revisa los datos del contacto', { contact: index + 1 });
    }
    if (email === false || (email !== null && !EMAIL.test(email))) {
      return invalid('purchasing.invalid_email', 'El correo del contacto no es válido', {
        contact: index + 1,
      });
    }
    contacts.push({
      id,
      name,
      role,
      email: email === null ? null : email.toLowerCase(),
      phone,
      isPrimary: input.isPrimary === true,
    });
  }
  return ok(contacts);
}

function sameAccount(a: string, b: string): boolean {
  return a.replace(/\D/g, '') === b.replace(/\D/g, '');
}

export class Supplier extends AggregateRoot {
  private constructor(private props: SupplierProps) {
    super(props.id);
  }

  static rehydrate(props: SupplierProps): Supplier {
    return new Supplier(props);
  }

  static create(input: {
    readonly id: string;
    readonly documentType: PartyDocumentType;
    readonly documentNumber: string;
    readonly data: SupplierData;
    readonly contacts: readonly ContactInput[];
    readonly contactIds: readonly string[];
    readonly now: Date;
  }): Result<Supplier, DomainError> {
    const number = normalizeDocument(input.documentType, input.documentNumber);
    if (!number.ok) return number;
    const data = validateData(input.data, input.documentType);
    if (!data.ok) return data;
    const contacts = buildContacts(input.contacts, input.contactIds);
    if (!contacts.ok) return contacts;
    return ok(
      new Supplier({
        ...data.value,
        id: input.id,
        documentType: input.documentType,
        documentNumber: number.value,
        status: 'prospect',
        contacts: contacts.value,
        bankAccounts: [],
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  get status(): SupplierStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): SupplierProps {
    return this.props;
  }

  /** ¿Se le puede emitir una orden de compra? Solo activo (doc 14 §2). */
  canBuyFrom(): Result<void, DomainError> {
    if (this.props.status === 'active') return ok(undefined);
    return err(
      DomainError.businessRule(
        'purchasing.supplier_not_active',
        this.props.status === 'blocked'
          ? 'El proveedor está bloqueado: no se le puede comprar'
          : 'Activa el proveedor antes de comprarle',
        { status: this.props.status },
      ),
    );
  }

  /** Reemplaza los datos editables y los contactos (el documento no cambia). */
  update(
    data: SupplierData,
    contacts: readonly ContactInput[],
    contactIds: readonly string[],
  ): Result<void, DomainError> {
    const valid = validateData(data, this.props.documentType);
    if (!valid.ok) return valid;
    const built = buildContacts(contacts, contactIds);
    if (!built.ok) return built;
    this.props = { ...this.props, ...valid.value, contacts: built.value, version: this.props.version + 1 };
    return ok(undefined);
  }

  changeStatus(status: SupplierStatus): Result<void, DomainError> {
    if (status === this.props.status) return ok(undefined);
    if (!TRANSITIONS[this.props.status].includes(status)) {
      return err(
        DomainError.businessRule(
          'purchasing.invalid_status_change',
          `No se puede pasar de ${this.props.status} a ${status}`,
          { from: this.props.status, to: status },
        ),
      );
    }
    this.props = { ...this.props, status, version: this.props.version + 1 };
    return ok(undefined);
  }

  /**
   * Alta de cuenta bancaria (doc 14 §2.1): nace `pending` y solo se le paga cuando otra persona la
   * verifica por un canal independiente (aprobación `supplier_bank_account`). Un cambio de cuenta es
   * una cuenta nueva: la anterior se desactiva.
   */
  addBankAccount(
    input: BankAccountInput,
    id: string,
    by: StaffRef,
    now: Date,
  ): Result<SupplierBankAccount, DomainError> {
    const bankName = input.bankName.trim();
    const holderName = input.holderName.trim();
    const accountNumber = input.accountNumber.trim();
    const cci = input.cci?.replace(/\s/g, '') ?? '';
    if (bankName.length < 2 || bankName.length > SUPPLIER_LIMITS.bankName) {
      return invalid('purchasing.invalid_bank_account', 'Indica el banco');
    }
    if (holderName.length < 2 || holderName.length > SUPPLIER_LIMITS.holderName) {
      return invalid('purchasing.invalid_bank_account', 'Indica el titular de la cuenta');
    }
    if (!/^\d[\d-]{4,28}\d$/.test(accountNumber)) {
      return invalid(
        'purchasing.invalid_bank_account',
        'El número de cuenta lleva de 6 a 30 dígitos o guiones',
      );
    }
    if (cci.length > 0 && !/^\d{20}$/.test(cci)) {
      return invalid('purchasing.invalid_cci', 'El CCI tiene 20 dígitos');
    }
    if (input.kind === 'detraction' && (input.currency !== 'PEN' || bankName !== DETRACTION_BANK)) {
      return invalid(
        'purchasing.invalid_detraction_account',
        `La cuenta de detracciones es del ${DETRACTION_BANK} y en soles`,
      );
    }
    const active = this.props.bankAccounts.filter((account) => account.isActive);
    if (active.length >= SUPPLIER_LIMITS.activeBankAccounts) {
      return err(
        DomainError.businessRule(
          'purchasing.too_many_bank_accounts',
          `Hasta ${SUPPLIER_LIMITS.activeBankAccounts} cuentas activas: desactiva alguna`,
        ),
      );
    }
    if (active.some((account) => sameAccount(account.accountNumber, accountNumber))) {
      return err(DomainError.conflict('purchasing.bank_account_exists', 'Esa cuenta ya está registrada'));
    }
    const account: SupplierBankAccount = {
      id,
      kind: input.kind,
      bankName,
      currency: input.currency,
      accountNumber,
      cci: cci.length > 0 ? cci : null,
      holderName,
      verificationStatus: 'pending',
      verificationMethod: null,
      verifiedByUserId: null,
      verifiedAt: null,
      createdByUserId: by.userId,
      isActive: true,
      createdAt: now,
    };
    this.props = {
      ...this.props,
      bankAccounts: [...this.props.bankAccounts, account],
      version: this.props.version + 1,
    };
    return ok(account);
  }

  bankAccount(accountId: string): SupplierBankAccount | null {
    return this.props.bankAccounts.find((account) => account.id === accountId) ?? null;
  }

  /** Resultado de la verificación (la decisión de `approvals`, donde nadie aprueba lo que pidió). */
  resolveBankAccount(
    accountId: string,
    outcome: 'verified' | 'rejected',
    by: StaffRef | null,
    now: Date,
  ): Result<void, DomainError> {
    const account = this.bankAccount(accountId);
    if (account === null || account.verificationStatus !== 'pending' || !account.isActive) {
      return err(
        DomainError.conflict('purchasing.bank_account_not_pending', 'La cuenta ya no espera verificación'),
      );
    }
    return this.replaceAccount({
      ...account,
      verificationStatus: outcome,
      verificationMethod: outcome === 'verified' ? 'approval' : null,
      verifiedByUserId: outcome === 'verified' ? (by?.userId ?? null) : null,
      verifiedAt: outcome === 'verified' ? now : null,
    });
  }

  /** Desactiva una cuenta (cambio de cuenta o cierre). No se borra: los pagos la referencian. */
  deactivateBankAccount(accountId: string): Result<void, DomainError> {
    const account = this.bankAccount(accountId);
    if (account === null) {
      return err(DomainError.notFound('purchasing.bank_account_not_found', 'No encontramos esa cuenta'));
    }
    if (!account.isActive) return ok(undefined);
    if (account.verificationStatus === 'pending') {
      return err(
        DomainError.conflict(
          'purchasing.approval_pending',
          'La cuenta espera verificación: retira primero la solicitud de aprobación',
        ),
      );
    }
    return this.replaceAccount({ ...account, isActive: false });
  }

  private replaceAccount(account: SupplierBankAccount): Result<void, DomainError> {
    this.props = {
      ...this.props,
      bankAccounts: this.props.bankAccounts.map((current) => (current.id === account.id ? account : current)),
      version: this.props.version + 1,
    };
    return ok(undefined);
  }
}
