import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  CLOSE_SESSION_FIELDS,
  MOVEMENT_FIELDS,
  MOVEMENT_KIND,
  SESSION_STATUS,
  STEP_STATUS,
  type SaleRow,
  type Session,
  mediumText,
} from '@/features/pos/pos';
import { DOC_TYPE } from '@/features/sales/labels';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import type { Page } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Turno de caja' };

export default async function SessionPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('erp:pos.read');
  const { id } = await params;
  const session = await loadOrNotFound(() => apiFetch<Session>('erp', `/pos/sessions/${id}`));
  if (session === null) notFound();
  const sales = await apiFetch<Page<SaleRow>>(
    'erp',
    withQuery('/pos/sales', { sessionId: session.id, pageSize: 50 }),
  );
  const open = session.status === 'open';
  const isCashier = session.cashierUserId === user.id;
  const canSell = hasPermission(user.permissions, 'erp:pos.sell');
  const canClose = open && canSell && (isCashier || hasPermission(user.permissions, 'erp:pos.manage'));
  const path = `/pos/sessions/${session.id}`;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Turno ${session.number}`}
        description={`Caja ${session.registerCode} · ${session.cashierName} · abierto ${formatDateTime(session.openedAt)}`}
        back={{ href: '/pos/turnos', label: 'Turnos' }}
        badge={<StatusBadge map={SESSION_STATUS} value={session.status} />}
        actions={
          <div className="flex flex-wrap gap-2">
            {open && isCashier && canSell && (
              <>
                <Link
                  href={`/pos/turnos/${session.id}/vender`}
                  className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
                >
                  Vender
                </Link>
                <ActionButton
                  label="Ingreso o retiro"
                  variant="outline"
                  title="Movimiento de efectivo"
                  request={{ api: 'erp', path: `${path}/movements` }}
                  fields={MOVEMENT_FIELDS}
                  success="Movimiento registrado"
                />
              </>
            )}
            {canClose && (
              <ActionButton
                label="Cerrar turno"
                variant="outline"
                title="Cerrar el turno"
                description="Cuenta el efectivo sin ver lo esperado. Al cerrar se calcula la diferencia y el asiento del turno."
                request={{ api: 'erp', path: `${path}/close`, body: { version: session.version } }}
                fields={CLOSE_SESSION_FIELDS}
                success="Turno cerrado"
              />
            )}
          </div>
        }
      />
      <Section title="Informe Z">
        <DetailList
          columns={3}
          items={[
            ['Efectivo inicial', formatMoney(session.previousCashCents)],
            ['Fondo declarado', formatMoney(session.openingFloatCents)],
            [
              'Ventas',
              `${session.sales.count} por ${formatMoney(session.sales.totalCents)}${session.sales.pendingCount > 0 ? ` · ${session.sales.pendingCount} con pasos pendientes` : ''}`,
            ],
            ['Devoluciones', `${session.returns.count} por ${formatMoney(session.returns.totalCents)}`],
            ['Vuelto entregado', formatMoney(session.changeCents)],
            session.closedAt !== null && ['Cerrado', formatDateTime(session.closedAt)],
          ]}
        />
      </Section>
      <Section title="Por medio de pago">
        <RecordTable
          rows={session.byMedium}
          rowKey={(row) => `${row.medium}:${row.provider ?? ''}`}
          empty="Sin cobros todavía."
          columns={[
            { header: 'Medio', cell: (row) => mediumText(row.medium, row.provider) },
            { header: 'Cobrado', align: 'right', cell: (row) => formatMoney(row.collectedCents) },
            { header: 'Devuelto', align: 'right', cell: (row) => formatMoney(row.refundedCents) },
            {
              header: 'Neto',
              align: 'right',
              cell: (row) => formatMoney(row.collectedCents - row.refundedCents),
            },
          ]}
        />
      </Section>
      {session.invoices.length > 0 && (
        <Section title="Comprobantes">
          <DetailList
            columns={3}
            items={session.invoices.map((row) => [
              labelOf(DOC_TYPE, row.docType),
              `${row.count} por ${formatMoney(row.totalCents)}`,
            ])}
          />
        </Section>
      )}
      <Section title="Movimientos de efectivo">
        <RecordTable
          rows={session.movements}
          rowKey={(movement) => movement.id}
          empty="Sin ingresos ni retiros."
          columns={[
            { header: 'Tipo', cell: (movement) => <StatusBadge map={MOVEMENT_KIND} value={movement.kind} /> },
            { header: 'Monto', align: 'right', cell: (movement) => formatMoney(movement.amountCents) },
            { header: 'Motivo', cell: (movement) => movement.reason },
            { header: 'Hora', cell: (movement) => formatDateTime(movement.createdAt) },
          ]}
        />
      </Section>
      {session.closing !== null && (
        <Section title="Arqueo">
          <DetailList
            columns={3}
            items={[
              ['Esperado', formatMoney(session.closing.expectedCashCents)],
              ['Contado', formatMoney(session.closing.countedCashCents)],
              [
                'Diferencia',
                <span
                  key="d"
                  className={
                    session.closing.differenceCents === 0 ? undefined : 'font-medium text-destructive'
                  }
                >
                  {formatMoney(session.closing.differenceCents)}
                </span>,
              ],
              ['Depositado', formatMoney(session.closing.depositCents)],
              ['Cerró', session.closing.closedByName],
              session.closing.notes !== null && ['Notas', session.closing.notes],
            ]}
          />
        </Section>
      )}
      <Section title="Ventas del turno">
        <RecordTable
          rows={sales.items}
          rowKey={(sale) => sale.id}
          empty="Sin ventas todavía."
          columns={[
            {
              header: 'Venta',
              cell: (sale) => (
                <Link
                  href={`/pos/ventas/${sale.id}`}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {sale.number}
                </Link>
              ),
            },
            { header: 'Hora', cell: (sale) => formatDateTime(sale.createdAt) },
            { header: 'Cliente', cell: (sale) => sale.customerName },
            { header: 'Total', align: 'right', cell: (sale) => formatMoney(sale.totalCents) },
            { header: 'Estado', cell: (sale) => <StatusBadge map={STEP_STATUS} value={sale.status} /> },
          ]}
        />
      </Section>
    </div>
  );
}
