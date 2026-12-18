import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { Ruc } from '@commerce/peru';
import { type OutboxMessage, type SettingsAudit } from './settings.repository';

/**
 * Datos de la empresa (una sola, un RUC): son el **emisor** de los comprobantes electrónicos.
 * Sin ellos `billing` no envía nada al PSE (los comprobantes esperan en cola).
 */
export interface CompanyProfile {
  readonly ruc: string;
  readonly legalName: string;
  readonly tradeName: string | null;
  readonly fiscalAddress: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly website: string | null;
}

const text = (value: string | null): string | null => value?.trim() || null;

export function validateCompany(input: CompanyProfile): Result<CompanyProfile, DomainError> {
  const ruc = Ruc.create(input.ruc);
  if (!ruc.ok) return ruc;
  if (!ruc.value.value.startsWith('20') && !ruc.value.value.startsWith('10')) {
    return err(DomainError.validation('company.invalid_ruc', 'El RUC del emisor debe empezar con 10 o 20'));
  }
  const legalName = input.legalName.trim();
  const fiscalAddress = input.fiscalAddress.trim();
  if (legalName.length < 3 || fiscalAddress.length < 5) {
    return err(
      DomainError.validation('company.invalid', 'La razón social y la dirección fiscal son obligatorias'),
    );
  }
  return ok({
    ruc: ruc.value.value,
    legalName,
    tradeName: text(input.tradeName),
    fiscalAddress,
    email: text(input.email),
    phone: text(input.phone),
    website: text(input.website),
  });
}

export interface CompanyRepository {
  get(): Promise<CompanyProfile | null>;
  /** Guarda los datos, la auditoría (antes y después) y los eventos en una transacción. */
  save(profile: CompanyProfile, audit: SettingsAudit, outbox: readonly OutboxMessage[]): Promise<void>;
}

export const COMPANY_REPOSITORY = Symbol('CompanyRepository');
