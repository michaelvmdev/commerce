import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import {
  type LoyaltyLiability,
  type LoyaltyProgram,
  TRANSACTION_TYPE,
  TRANSACTION_TYPES,
  customersTabs,
  programFields,
} from '@/features/store/customers/customers';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrProblem } from '@/lib/server/load';
import { param, type SearchParams } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Programa de puntos' };

const points = (value: number) => new Intl.NumberFormat('es-PE').format(value);

export default async function LoyaltyProgramPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('ecommerce:loyalty.manage');
  const search = await searchParams;
  const from = param(search, 'from');
  const to = param(search, 'to');
  const [program, liability] = await Promise.all([
    apiFetch<LoyaltyProgram>('store', '/backoffice/loyalty/program'),
    loadOrProblem(() =>
      apiFetch<LoyaltyLiability>('store', withQuery('/backoffice/loyalty/liability', { from, to })),
    ),
  ]);

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Clientes"
        description="Puntos por lo pagado en productos al cerrarse el pedido, con vencimiento por lotes y canje por un cupón personal de monto fijo."
        actions={
          <ActionButton
            label="Editar programa"
            title="Programa de puntos"
            description="No es retroactivo: los puntos ganados conservan su vencimiento y los cupones creados, su valor."
            request={{
              api: 'store',
              method: 'PUT',
              path: '/backoffice/loyalty/program',
              body: { version: program.version },
            }}
            fields={programFields(program)}
            success="Programa guardado"
          />
        }
      />
      <LinkTabs label="Clientes" tabs={customersTabs('loyalty', user.permissions)} />
      <Section
        title={program.name}
        description={program.isActive ? 'Activo' : 'Inactivo: no se ganan ni canjean puntos'}
      >
        <DetailList
          columns={3}
          items={[
            ['Puntos por S/ 1', program.pointsPerSol],
            ['100 puntos valen', formatMoney(program.centsPerHundredPoints)],
            ['Canje mínimo', `${points(program.minRedeemPoints)} puntos`],
            ['Tope del cupón', `${program.maxRedeemPercent} % del pedido`],
            [
              'Vencimiento',
              program.expirationMonths === null ? 'No vencen' : `${program.expirationMonths} meses (FIFO)`,
            ],
            ['Validez del cupón', `${program.couponValidDays} días`],
            ['Activo desde', formatDateTime(program.startedAt)],
          ]}
        />
      </Section>
      <Section title="Opciones de canje">
        <RecordTable
          rows={program.options}
          rowKey={(option) => String(option.points)}
          empty="Sin opciones."
          columns={[
            { header: 'Puntos', align: 'right', cell: (option) => points(option.points) },
            { header: 'Cupón', align: 'right', cell: (option) => formatMoney(option.valueCents) },
            {
              header: 'Pedido mínimo',
              align: 'right',
              cell: (option) => formatMoney(option.minimumSubtotalCents),
            },
          ]}
        />
      </Section>
      <Section
        title="Pasivo"
        description="Movimientos del periodo (fechas de Lima; sin fechas, desde el inicio) y saldo vigente."
      >
        <QueryForm
          path="/tienda/clientes/puntos"
          values={{ from, to }}
          fields={[
            { name: 'from', label: 'Desde', type: 'date' },
            { name: 'to', label: 'Hasta', type: 'date' },
          ]}
        />
        {!liability.ok ? (
          <p className="text-sm text-destructive">{liability.message}</p>
        ) : (
          <div className="grid gap-3">
            <DetailList
              columns={3}
              items={[
                [
                  'Saldo vigente',
                  `${points(liability.value.outstandingPoints)} puntos = ${formatMoney(liability.value.outstandingCents)}`,
                ],
                ['Cuentas con saldo', liability.value.accounts],
                [
                  'Cupones sin usar',
                  `${points(liability.value.openCouponPoints)} puntos = ${formatMoney(liability.value.openCouponCents)}`,
                ],
                liability.value.debtPoints > 0 && [
                  'Puntos por recuperar',
                  points(liability.value.debtPoints),
                ],
              ]}
            />
            <RecordTable
              rows={TRANSACTION_TYPES.map((type) => ({ type, value: liability.value.byType[type] ?? 0 }))}
              rowKey={(row) => row.type}
              empty="Sin movimientos."
              columns={[
                { header: 'Movimiento', cell: (row) => labelOf(TRANSACTION_TYPE, row.type) },
                { header: 'Puntos', align: 'right', cell: (row) => points(row.value) },
              ]}
            />
          </div>
        )}
      </Section>
    </div>
  );
}
