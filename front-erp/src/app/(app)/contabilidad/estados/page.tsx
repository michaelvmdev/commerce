import type { Metadata } from 'next';
import Link from 'next/link';
import { FilterChips, LinkTabs, QueryForm } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import {
  type FinancialStatement,
  STATEMENTS,
  type StatementNode,
  bookTabs,
  periodLabel,
  periodParam,
} from '@/features/accounting/accounting';
import { formatMoney, limaToday } from '@/lib/format';
import { listQuery } from '@/lib/page';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, withQuery } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Estados financieros' };

function StatementLines({
  nodes,
  depth = 0,
}: {
  readonly nodes: readonly StatementNode[];
  readonly depth?: number;
}) {
  return (
    <>
      {nodes.map((node) => (
        <div key={node.code} className="contents">
          <div
            className={`flex justify-between gap-4 border-b py-1.5 text-sm ${depth === 0 ? 'font-semibold' : ''}`}
            style={{ paddingLeft: `${depth * 1.25}rem` }}
          >
            <span>{node.name}</span>
            <span className="tabular-nums">{formatMoney(node.amountCents)}</span>
          </div>
          {node.children.length > 0 ? (
            <StatementLines nodes={node.children} depth={depth + 1} />
          ) : (
            node.accounts.map((account) => (
              <div
                key={account.code}
                className="flex justify-between gap-4 py-1 text-xs text-muted-foreground"
                style={{ paddingLeft: `${(depth + 1) * 1.25}rem` }}
              >
                <span>
                  <span className="font-mono">{account.code}</span> {account.name}
                </span>
                <span className="tabular-nums">{formatMoney(account.amountCents)}</span>
              </div>
            ))
          )}
        </div>
      ))}
    </>
  );
}

export default async function StatementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const user = await requirePermission('erp:accounting.read');
  const query = listQuery('/contabilidad/estados', await searchParams, ['statement', 'period']);
  const statement =
    oneOf(
      query.values.statement,
      STATEMENTS.map((item) => item.value),
    ) ?? 'balance_sheet';
  const period = periodParam(query.values.period) ?? limaToday().slice(0, 7);
  const view = await apiFetch<FinancialStatement>(
    'erp',
    withQuery(`/accounting/financial-statements/${statement}`, { period }),
  );
  const isBalance = statement === 'balance_sheet';

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Libros contables"
        description="Acumulado del ejercicio hasta el mes, con el mapeo de cuentas a rubros que define el contador."
        actions={
          hasPermission(user.permissions, 'erp:accounting.configure') && (
            <Link href={`/contabilidad/estados/mapeo?statement=${statement}`} className="text-sm underline">
              Editar el mapeo
            </Link>
          )
        }
      />
      <LinkTabs label="Libros" tabs={bookTabs('statements')} />
      <QueryForm
        path="/contabilidad/estados"
        fields={[{ name: 'period', label: 'Hasta el periodo', type: 'month' }]}
        values={{ period }}
        keep={{ statement }}
      />
      <FilterChips
        label="Estado"
        options={STATEMENTS.map((item) => ({ value: item.value, label: item.label }))}
        current={statement}
        href={(value) => query.href({ statement: value })}
        allLabel={null}
      />
      {view.unmapped.length > 0 && (
        <Section
          title="Cuentas sin rubro"
          description="Tienen saldo y no están en el mapeo: el estado no las muestra hasta asignarlas."
        >
          <RecordTable
            rows={view.unmapped}
            rowKey={(row) => row.code}
            columns={[
              { header: 'Cuenta', cell: (row) => `${row.code} · ${row.name}` },
              { header: 'Saldo', align: 'right', cell: (row) => formatMoney(row.balanceCents) },
            ]}
          />
        </Section>
      )}
      <Section
        title={`${STATEMENTS.find((item) => item.value === statement)?.label} · ${periodLabel(view.period)}`}
      >
        {view.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">El estado no tiene rubros: defínelos en el mapeo.</p>
        ) : (
          <div className="grid">
            <StatementLines nodes={view.lines} />
          </div>
        )}
        <p
          className={`text-right text-sm font-semibold ${isBalance && view.totalCents !== 0 ? 'text-destructive' : ''}`}
        >
          {isBalance
            ? view.totalCents === 0
              ? 'Activo = pasivo + patrimonio'
              : `Diferencia: ${formatMoney(view.totalCents)}`
            : `Resultado: ${formatMoney(view.totalCents)}`}
        </p>
      </Section>
      {view.excluded.length > 0 && (
        <Section title="Rubros ocultos" description="Se calculan pero no se muestran ni suman.">
          <RecordTable
            rows={view.excluded}
            rowKey={(row) => row.code}
            columns={[
              { header: 'Rubro', cell: (row) => `${row.code} · ${row.name}` },
              { header: 'Monto', align: 'right', cell: (row) => formatMoney(row.amountCents) },
            ]}
          />
        </Section>
      )}
    </div>
  );
}
