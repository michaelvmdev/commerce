import type { Metadata } from 'next';
import { ActionForm } from '@/components/action/action-form';
import { PageHeader, Section } from '@/components/page-header';
import { STATEMENTS, type StatementLineInput } from '@/features/accounting/accounting';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { type SearchParams, oneOf, param } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Mapeo de los estados financieros' };

export default async function StatementMappingPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  await requirePermission('erp:accounting.configure');
  const statement =
    oneOf(
      param(await searchParams, 'statement'),
      STATEMENTS.map((item) => item.value),
    ) ?? 'balance_sheet';
  const label = STATEMENTS.find((item) => item.value === statement)?.label ?? statement;
  const definition = await apiFetch<{ statement: string; lines: StatementLineInput[] }>(
    'erp',
    `/accounting/statement-definitions/${statement}`,
  );

  return (
    <div className="grid gap-4">
      <PageHeader
        title={`Mapeo: ${label}`}
        description="Rubros del estado con sus cuentas. Se reemplaza la definición completa y el cambio queda auditado."
        back={{ href: `/contabilidad/estados?statement=${statement}`, label: 'Estados financieros' }}
      />
      <Section
        title="Definición"
        description="Cada rubro: código, nombre, rubro padre, orden, signo (1 o -1), si se oculta y sus cuentas (el prefijo incluye las subcuentas). Un rubro con hijos suma sus hijos."
      >
        <ActionForm
          request={{ api: 'erp', method: 'PUT', path: `/accounting/statement-definitions/${statement}` }}
          fields={[
            {
              name: 'lines',
              label: 'Rubros (JSON)',
              kind: 'json',
              required: true,
              defaultValue: definition.lines,
              wide: true,
            },
          ]}
          submitLabel="Guardar el mapeo"
          confirm={{
            title: '¿Reemplazar el mapeo?',
            description: 'Cambia cómo se presentan los estados de todos los periodos, también los cerrados.',
          }}
          redirect={`/contabilidad/estados?statement=${statement}`}
          success="Mapeo guardado"
        />
      </Section>
    </div>
  );
}
