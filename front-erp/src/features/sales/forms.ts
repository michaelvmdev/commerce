import type { FieldSpec } from '@/components/action/fields';
import type { Carrier } from './types';

/** Campos del despacho: courier, guía y enlace de seguimiento (si el courier no tiene plantilla). */
export function dispatchFields(carriers: readonly Carrier[]): FieldSpec[] {
  return [
    {
      name: 'carrierId',
      label: 'Courier',
      kind: 'select',
      options: carriers
        .filter((carrier) => carrier.isActive)
        .map((carrier) => ({ value: carrier.id, label: carrier.name })),
      help: 'Vacío: reparto propio.',
    },
    { name: 'trackingNumber', label: 'Número de guía', maxLength: 64 },
    {
      name: 'trackingUrl',
      label: 'Enlace de seguimiento',
      maxLength: 500,
      help: 'Solo si el courier no arma el enlace con la guía.',
    },
  ];
}

export const DELIVERY_FIELDS: FieldSpec[] = [
  { name: 'deliveredAt', label: 'Entregado el', kind: 'datetime', help: 'Vacío: ahora.' },
  { name: 'receivedBy', label: 'Recibió', maxLength: 120 },
];

export function carrierFields(carrier?: Carrier): FieldSpec[] {
  return [
    ...(carrier
      ? []
      : [
          {
            name: 'code',
            label: 'Código',
            required: true,
            maxLength: 20,
            placeholder: 'OLVA',
          } satisfies FieldSpec,
        ]),
    { name: 'name', label: 'Nombre', required: true, maxLength: 80, defaultValue: carrier?.name ?? null },
    {
      name: 'trackingUrlTemplate',
      label: 'Plantilla del enlace de seguimiento',
      maxLength: 500,
      emptyAs: 'null',
      placeholder: 'https://courier.pe/seguimiento?guia={tracking}',
      help: '{tracking} se reemplaza por el número de guía.',
      defaultValue: carrier?.trackingUrlTemplate ?? null,
    },
    ...(carrier
      ? [
          {
            name: 'isActive',
            label: 'Activo',
            kind: 'checkbox',
            defaultValue: carrier.isActive,
          } satisfies FieldSpec,
        ]
      : []),
  ];
}
