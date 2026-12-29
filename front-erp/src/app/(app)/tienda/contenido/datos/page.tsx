import type { Metadata } from 'next';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { LinkTabs } from '@/components/filters';
import { PageHeader, Section } from '@/components/page-header';
import {
  type StoreSettings,
  contactFields,
  contentTabs,
  socialFields,
  storeProfileFields,
} from '@/features/store/content/content';
import type { FieldSpec } from '@/components/action/fields';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';

export const metadata: Metadata = { title: 'Datos de la tienda' };

const show = (value: string | null | undefined) => value || '—';

function EditButton({
  settingKey,
  title,
  fields,
}: {
  settingKey: string;
  title: string;
  fields: FieldSpec[];
}) {
  return (
    <ActionButton
      label="Editar"
      variant="outline"
      size="sm"
      title={title}
      request={{ api: 'store', method: 'PUT', path: `/backoffice/content/settings/${settingKey}` }}
      fields={fields}
      success="Datos guardados"
    />
  );
}

export default async function StoreSettingsPage() {
  await requirePermission('ecommerce:content.write');
  const settings = await apiFetch<StoreSettings>('store', '/backoffice/content/settings');
  const { store_profile: profile, contact, social, legal_identity: legal } = settings;

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contenido de la tienda"
        description="Lo que la tienda muestra de sí misma en la cabecera y el pie."
      />
      <LinkTabs label="Contenido" tabs={contentTabs('settings')} />
      <Section
        title="Tienda"
        actions={
          <EditButton
            settingKey="store_profile"
            title="Nombre y lema"
            fields={storeProfileFields(settings)}
          />
        }
      >
        <DetailList
          columns={2}
          items={[
            ['Nombre', show(profile?.name)],
            ['Lema', show(profile?.tagline)],
          ]}
        />
      </Section>
      <Section
        title="Contacto"
        actions={
          <EditButton settingKey="contact" title="Datos de contacto" fields={contactFields(settings)} />
        }
      >
        <DetailList
          columns={2}
          items={[
            ['Correo', show(contact?.email)],
            ['Teléfono', show(contact?.phone)],
            ['WhatsApp', show(contact?.whatsapp)],
            ['Horario', show(contact?.hours)],
          ]}
        />
      </Section>
      <Section
        title="Redes sociales"
        actions={<EditButton settingKey="social" title="Redes sociales" fields={socialFields(settings)} />}
      >
        <DetailList
          columns={2}
          items={[
            ['Facebook', show(social?.facebook)],
            ['Instagram', show(social?.instagram)],
            ['TikTok', show(social?.tiktok)],
            ['YouTube', show(social?.youtube)],
          ]}
        />
      </Section>
      <Section
        title="Identidad legal"
        description="Llega del ERP con los datos de la empresa (Configuración → Empresa): no se edita aquí."
      >
        <DetailList
          columns={3}
          items={[
            ['Razón social', show(legal?.legalName)],
            ['RUC', show(legal?.ruc)],
            ['Domicilio fiscal', show(legal?.fiscalAddress)],
          ]}
        />
      </Section>
    </div>
  );
}
