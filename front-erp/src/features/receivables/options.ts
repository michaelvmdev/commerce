import type { FieldOption } from '@/components/action/fields';
import type { CustomerRow } from '@/features/sales/b2b';
import { formatDate, formatMoney } from '@/lib/format';
import type { Page } from '@/lib/page';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { loadOr } from '@/lib/server/load';
import type { CustomerReceivable, CustomerReceivableRow } from './receivables';

/** Clientes B2B (los 100 primeros); sin `erp:sales.read` la lista queda vacía. */
export async function b2bCustomerOptions(): Promise<FieldOption[]> {
  const page = await loadOr(
    () => apiFetch<Page<CustomerRow>>('erp', withQuery('/sales/customers', { pageSize: 100 })),
    null,
  );
  return (page?.items ?? []).map((customer) => ({
    value: customer.id,
    label: `${customer.legalName} · ${customer.documentNumber}`,
  }));
}

/** Cuotas abiertas de un cliente, las que vencen antes primero, para aplicar un cobro. */
export async function openInstallmentOptions(customerId: string): Promise<FieldOption[]> {
  const page = await loadOr(
    () =>
      apiFetch<Page<CustomerReceivableRow>>(
        'erp',
        withQuery('/receivables/b2b', { customerId, pageSize: 50 }),
      ),
    null,
  );
  const open = (page?.items ?? []).filter((row) => row.balanceCents > 0);
  const details = await Promise.all(
    open.map((row) => loadOr(() => apiFetch<CustomerReceivable>('erp', `/receivables/b2b/${row.id}`), null)),
  );
  return details
    .flatMap((detail) =>
      detail === null
        ? []
        : detail.installments
            .filter((installment) => installment.balanceCents > 0)
            .map((installment) => ({ detail, installment })),
    )
    .sort((a, b) => a.installment.dueDate.localeCompare(b.installment.dueDate))
    .map(({ detail, installment }) => ({
      value: installment.id,
      label: `${detail.invoiceNumber} cuota ${installment.number} · vence ${formatDate(installment.dueDate)} · saldo ${formatMoney(installment.balanceCents)}`,
    }));
}
