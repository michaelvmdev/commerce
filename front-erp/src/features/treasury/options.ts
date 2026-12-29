import type { FieldOption } from '@/components/action/fields';
import type { Page } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';
import { type CompanyBankAccount, type InstallmentToPay, accountLabel, installmentOption } from './treasury';

export async function companyAccounts(): Promise<readonly CompanyBankAccount[]> {
  return loadOr(() => apiFetch<CompanyBankAccount[]>('erp', '/treasury/bank-accounts'), []);
}

/**
 * Cuentas activas de la empresa que no son de detracciones: de ellas salen los pagos y a ellas
 * entran los cobros (`penOnly`).
 */
export const operatingAccountOptions = (
  accounts: readonly CompanyBankAccount[],
  { penOnly = false }: { readonly penOnly?: boolean } = {},
): FieldOption[] =>
  accounts
    .filter((account) => account.isActive && account.kind !== 'detraction')
    .filter((account) => !penOnly || account.currency === 'PEN')
    .map((account) => ({ value: account.id, label: accountLabel(account) }));

/** Cuotas que se pueden pagar a una cuenta verificada (las 100 que vencen antes). */
export async function payableInstallmentOptions(): Promise<FieldOption[]> {
  const page = await loadOr(
    () => apiFetch<Page<InstallmentToPay>>('erp', withQuery('/treasury/installments', { pageSize: 100 })),
    null,
  );
  return (page?.items ?? [])
    .filter((installment) => installment.payableToAccount && installment.availableCents > 0)
    .map(installmentOption);
}
