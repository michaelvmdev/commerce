'use client';

import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { type ConsentResponseDto } from '@/generated/store/model';
import { savePreferences, setConsent } from '../account-actions';

export const CONSENT_LABELS: Readonly<Record<string, { title: string; description: string }>> = {
  marketing_email: {
    title: 'Ofertas por correo',
    description: 'Promociones, cupones y novedades de la tienda.',
  },
  marketing_whatsapp: { title: 'Ofertas por WhatsApp', description: 'Mensajes promocionales a tu celular.' },
  marketing_sms: { title: 'Ofertas por SMS', description: 'Mensajes de texto promocionales.' },
  profiling: {
    title: 'Recomendaciones personalizadas',
    description: 'Usar tus compras para ofrecerte productos y promociones a tu medida (perfilamiento).',
  },
  third_party_sharing: {
    title: 'Compartir con aliados',
    description: 'Compartir tus datos de contacto con empresas aliadas para sus ofertas.',
  },
};

export const TOPIC_LABELS: Readonly<Record<string, string>> = {
  offers: 'Ofertas y cupones',
  news: 'Novedades y lanzamientos',
  recommendations: 'Recomendaciones para ti',
  surveys: 'Encuestas de satisfacción',
};

function Toggle({
  id,
  checked,
  disabled,
  onChange,
  title,
  description,
}: {
  readonly id: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: boolean) => void;
  readonly title: string;
  readonly description?: string;
}) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm">
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="mt-0.5 size-4"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <span className="block font-medium">{title}</span>
        {description && <span className="block text-muted-foreground">{description}</span>}
      </span>
    </label>
  );
}

/**
 * Consentimientos opcionales (Ley 29733: separados y revocables) y temas de los correos. Los
 * correos de marketing solo salen con `marketing_email` dado y el tema activo.
 */
export function PreferencesForm({
  consents,
  topics,
}: {
  readonly consents: readonly ConsentResponseDto[];
  readonly topics: Readonly<Record<string, boolean>>;
}) {
  const [pending, startTransition] = useTransition();
  const [granted, setGranted] = useState<Record<string, boolean>>(
    Object.fromEntries(
      Object.keys(CONSENT_LABELS).map((purpose) => [
        purpose,
        consents.find((consent) => consent.purpose === purpose)?.granted ?? false,
      ]),
    ),
  );
  const [chosen, setChosen] = useState<Record<string, boolean>>(
    Object.fromEntries(Object.keys(TOPIC_LABELS).map((topic) => [topic, topics[topic] ?? true])),
  );

  function changeConsent(purpose: string, value: boolean) {
    startTransition(async () => {
      const result = await setConsent(purpose, value);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setGranted((current) => ({ ...current, [purpose]: value }));
      toast.success(value ? 'Consentimiento otorgado' : 'Consentimiento retirado');
    });
  }

  function changeTopic(topic: string, value: boolean) {
    startTransition(async () => {
      const result = await savePreferences({ [topic]: value });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setChosen((current) => ({ ...current, [topic]: value }));
      toast.success('Preferencias guardadas');
    });
  }

  return (
    <div className="space-y-8">
      <section aria-labelledby="consentimientos" className="space-y-3">
        <h2 id="consentimientos" className="font-semibold">
          Consentimientos
        </h2>
        <p className="text-sm text-muted-foreground">
          Son opcionales y puedes cambiarlos cuando quieras. Los correos de tus pedidos te llegan siempre.
        </p>
        {Object.entries(CONSENT_LABELS).map(([purpose, label]) => (
          <Toggle
            key={purpose}
            id={`consentimiento-${purpose}`}
            checked={granted[purpose] ?? false}
            disabled={pending}
            onChange={(value) => changeConsent(purpose, value)}
            title={label.title}
            description={label.description}
          />
        ))}
      </section>
      <section aria-labelledby="temas" className="space-y-3">
        <h2 id="temas" className="font-semibold">
          ¿Sobre qué te escribimos?
        </h2>
        {!granted.marketing_email && (
          <p className="text-sm text-muted-foreground">
            Activa «Ofertas por correo» para recibir estos temas (salvo encuestas).
          </p>
        )}
        {Object.entries(TOPIC_LABELS).map(([topic, label]) => (
          <Toggle
            key={topic}
            id={`tema-${topic}`}
            checked={chosen[topic] ?? true}
            disabled={pending}
            onChange={(value) => changeTopic(topic, value)}
            title={label}
          />
        ))}
      </section>
    </div>
  );
}
