import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { type SourceAccountKind } from './payment-batch';

export const BANK_ACCOUNT_KINDS: readonly SourceAccountKind[] = ['current', 'savings', 'detraction'];

export interface CompanyBankAccountProps {
  readonly id: string;
  readonly bankName: string;
  readonly kind: SourceAccountKind;
  readonly currency: 'PEN' | 'USD';
  readonly accountNumber: string;
  readonly cci: string | null;
  /** Cuenta contable PCGE (10xx). */
  readonly accountingAccount: string | null;
  readonly isActive: boolean;
}

export interface BankAccountInput {
  readonly bankName: string;
  readonly kind: string;
  readonly currency: string;
  readonly accountNumber: string;
  readonly cci: string | null;
  readonly accountingAccount: string | null;
}

export interface BankAccountChange {
  readonly bankName: string;
  readonly cci: string | null;
  readonly accountingAccount: string | null;
  readonly isActive: boolean;
}

const invalid = (code: string, message: string) => err(DomainError.validation(code, message));

function checkCommon(
  bankName: string,
  cciText: string | null,
  accountingText: string | null,
): Result<{ bankName: string; cci: string | null; accountingAccount: string | null }, DomainError> {
  const name = bankName.trim();
  if (name.length < 2 || name.length > 80) return invalid('treasury.invalid_bank_name', 'Indica el banco');
  const cci = cciText?.replace(/\s/g, '') || null;
  if (cci !== null && !/^\d{20}$/.test(cci))
    return invalid('treasury.invalid_cci', 'El CCI tiene 20 dígitos');
  const accountingAccount = accountingText?.trim() || null;
  if (accountingAccount !== null && !/^10\d{1,8}$/.test(accountingAccount)) {
    return invalid('treasury.invalid_accounting_account', 'La cuenta contable de un banco es del PCGE 10');
  }
  return ok({ bankName: name, cci, accountingAccount });
}

/** Cuenta bancaria de la empresa (doc 14 §8.5): origen de los pagos. */
export function newCompanyBankAccount(
  id: string,
  input: BankAccountInput,
): Result<CompanyBankAccountProps, DomainError> {
  const common = checkCommon(input.bankName, input.cci, input.accountingAccount);
  if (!common.ok) return common;
  if (!(BANK_ACCOUNT_KINDS as readonly string[]).includes(input.kind)) {
    return invalid('treasury.invalid_account_kind', 'Tipo: corriente, ahorros o detracciones');
  }
  if (input.currency !== 'PEN' && input.currency !== 'USD') {
    return invalid('treasury.invalid_currency', 'La cuenta es en PEN o USD');
  }
  if (input.kind === 'detraction' && input.currency !== 'PEN') {
    return invalid('treasury.invalid_currency', 'La cuenta de detracciones es en soles');
  }
  const accountNumber = input.accountNumber.trim();
  if (!/^\d[\d-]{4,28}\d$/.test(accountNumber)) {
    return invalid('treasury.invalid_account_number', 'Número de cuenta: dígitos y guiones');
  }
  return ok({
    id,
    ...common.value,
    kind: input.kind as SourceAccountKind,
    currency: input.currency,
    accountNumber,
    isActive: true,
  });
}

/** Banco, CCI, cuenta contable y estado; el número, el tipo y la moneda no cambian. */
export function changeCompanyBankAccount(
  current: CompanyBankAccountProps,
  change: BankAccountChange,
): Result<CompanyBankAccountProps, DomainError> {
  const common = checkCommon(change.bankName, change.cci, change.accountingAccount);
  if (!common.ok) return common;
  return ok({ ...current, ...common.value, isActive: change.isActive });
}
