import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionButton } from '@/components/action/action-button';
import { LinkTabs } from '@/components/filters';
import { PageHeader } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  SURVEY_TYPE,
  type Survey,
  aftersalesTabs,
  scaleOf,
  surveyFields,
} from '@/features/store/aftersales/aftersales';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Encuestas' };

const ACTIVE = { true: ['Activa', 'success'], false: ['Inactiva', 'outline'] } as const;

export default async function SurveysPage() {
  const user = await requirePermission('ecommerce:feedback.manage');
  const surveys = await apiFetch<Survey[]>('store', '/backoffice/feedback/surveys');

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Postventa"
        description="Encuestas tras la entrega: una por pedido, con enlace de un solo uso que vence a los 30 días; no se encuesta a quien tiene un reclamo abierto."
        actions={
          <ActionButton
            label="Nueva encuesta"
            title="Nueva encuesta"
            description="Nace inactiva: actívala al editarla."
            request={{ api: 'store', path: '/backoffice/feedback/surveys' }}
            fields={surveyFields()}
            success="Encuesta creada"
          />
        }
      />
      <LinkTabs label="Postventa" tabs={aftersalesTabs('surveys', user.permissions)} />
      <RecordTable
        rows={surveys}
        rowKey={(survey) => survey.id}
        empty="No hay encuestas."
        columns={[
          {
            header: 'Encuesta',
            cell: (survey) => (
              <div className="grid">
                <Link
                  href={`/tienda/encuestas/${survey.code}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {survey.name}
                </Link>
                <span className="text-xs text-muted-foreground">{survey.question}</span>
              </div>
            ),
          },
          {
            header: 'Tipo',
            cell: (survey) => (
              <span className="grid">
                <StatusBadge map={SURVEY_TYPE} value={survey.type} />
                <span className="text-xs text-muted-foreground">{scaleOf(survey.type)}</span>
              </span>
            ),
          },
          {
            header: 'Envío',
            cell: (survey) =>
              `${survey.delayDays} días tras la entrega${survey.frequencyDays === null ? '' : `; cada ${survey.frequencyDays} días como máximo`}`,
          },
          {
            header: 'Estado',
            cell: (survey) => <StatusBadge map={ACTIVE} value={String(survey.isActive)} />,
          },
          {
            header: '',
            cell: (survey) => (
              <ActionButton
                label="Editar"
                variant="outline"
                size="sm"
                title={`Editar ${survey.name}`}
                request={{
                  api: 'store',
                  method: 'PUT',
                  path: `/backoffice/feedback/surveys/${survey.code}`,
                  body: { version: survey.version },
                }}
                fields={surveyFields(survey)}
                success="Encuesta guardada"
              />
            ),
          },
        ]}
      />
    </div>
  );
}
