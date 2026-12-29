import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { LinkTabs } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import { type Company, companyFields, settingsTabs } from '@/features/settings/settings';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Empresa' };

export default async function CompanyPage() {
  await requirePermission('erp:settings.manage');
  const company = await loadOrNotFound(() => apiFetch<Company>('erp', '/settings/company'));

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Configuración"
        description="Datos de la empresa emisora (comprobantes, PLE, facturas de proveedor) y parámetros con vigencia."
        actions={
          <div className="flex flex-wrap gap-2">
            <ActionButton
              label={company === null ? 'Registrar la empresa' : 'Editar'}
              title="Datos de la empresa"
              description="Cada cambio queda en la auditoría y se envía a la tienda."
              request={{ api: 'erp', method: 'PUT', path: '/settings/company' }}
              fields={companyFields(company)}
              success="Datos de la empresa guardados"
            />
            <ActionButton
              label="Reenviar a la tienda"
              variant="outline"
              confirm={{
                title: 'Reenviar la configuración a la tienda',
                description:
                  'Manda otra vez a la tienda los parámetros que usa y los datos de la empresa. Sirve para un entorno nuevo o una tienda desfasada.',
              }}
              request={{ api: 'erp', path: '/settings/ecommerce-sync', noBody: true }}
              success="Configuración enviada a la tienda"
            />
          </div>
        }
      />
      <LinkTabs label="Configuración" tabs={settingsTabs('company')} />
      <Section title="Empresa emisora">
        {company === null ? (
          <p className="text-sm text-muted-foreground">
            Faltan los datos de la empresa: sin ellos no se envían comprobantes al PSE ni se registran
            facturas de proveedor.
          </p>
        ) : (
          <DetailList
            columns={2}
            items={[
              ['RUC', company.ruc],
              ['Razón social', company.legalName],
              ['Nombre comercial', company.tradeName ?? '—'],
              ['Domicilio fiscal', company.fiscalAddress],
              ['Correo', company.email ?? '—'],
              ['Teléfono', company.phone ?? '—'],
              ['Sitio web', company.website ?? '—'],
            ]}
          />
        )}
      </Section>
    </div>
  );
}
