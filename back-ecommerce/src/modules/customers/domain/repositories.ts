import { type AddressBook } from './address-book';
import { type ConsentEvent } from './consent';
import { type EmailAddress } from './contact';
import { type Customer } from './customer';
import { type OneTimeToken, type RefreshToken, type RefreshTokenRevocationReason } from './session';

export interface CustomerRepository {
  findById(id: string): Promise<Customer | null>;
  findByEmail(email: EmailAddress): Promise<Customer | null>;
  /** Alta: cliente + credencial + consentimientos iniciales, en una transacción. */
  create(customer: Customer, consents: readonly ConsentEvent[]): Promise<void>;
  /**
   * Guarda el perfil con concurrencia optimista (`customers.version`); si otro lo cambió,
   * lanza `ConcurrencyConflictError`. También guarda la credencial.
   */
  save(customer: Customer): Promise<void>;
  /**
   * Seguridad de la cuenta (credencial: hash, intentos, bloqueo, último login; y correo
   * verificado) sin tocar la versión del perfil: un login no invalida un formulario abierto.
   */
  saveCredential(customer: Customer): Promise<void>;
}

export interface RefreshTokenRepository {
  save(token: RefreshToken): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshToken | null>;
  /**
   * Revoca `current` y guarda `next` solo si `current` seguía vigente; `false` si otro
   * request lo rotó primero.
   */
  saveRotation(current: RefreshToken, next: RefreshToken): Promise<boolean>;
  revokeFamily(familyId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void>;
  revokeAllForCustomer(customerId: string, reason: RefreshTokenRevocationReason, now: Date): Promise<void>;
}

export type OneTimeTokenKind = 'email_verification' | 'password_reset';

export interface OneTimeTokenRepository {
  save(kind: OneTimeTokenKind, token: OneTimeToken, requestedIp?: string | null): Promise<void>;
  findByHash(kind: OneTimeTokenKind, tokenHash: string): Promise<OneTimeToken | null>;
  /** Momento del último enlace emitido (para no reenviar en ráfaga). */
  lastIssuedAt(kind: OneTimeTokenKind, customerId: string): Promise<Date | null>;
}

export interface ConsentRepository {
  record(events: readonly ConsentEvent[]): Promise<void>;
  history(customerId: string): Promise<ConsentEvent[]>;
  /** Versión publicada y vigente de un texto legal (`legal_documents.code`), o null. */
  currentLegalVersion(documentCode: string, now: Date): Promise<string | null>;
}

export interface LoginAttemptLog {
  record(attempt: {
    email: string;
    customerId: string | null;
    succeeded: boolean;
    reason: string | null;
    ip: string | null;
    userAgent: string | null;
    at: Date;
  }): Promise<void>;
}

export interface AddressBookRepository {
  /** Libreta con las direcciones activas del cliente. */
  load(customerId: string): Promise<AddressBook>;
  /** Guarda en una transacción las direcciones que cambiaron (`book.changes`). */
  save(book: AddressBook): Promise<void>;
}

export const CUSTOMER_REPOSITORY = Symbol('CustomerRepository');
export const ADDRESS_BOOK_REPOSITORY = Symbol('AddressBookRepository');
export const REFRESH_TOKEN_REPOSITORY = Symbol('CustomerRefreshTokenRepository');
export const ONE_TIME_TOKEN_REPOSITORY = Symbol('OneTimeTokenRepository');
export const CONSENT_REPOSITORY = Symbol('ConsentRepository');
export const LOGIN_ATTEMPT_LOG = Symbol('CustomerLoginAttemptLog');
