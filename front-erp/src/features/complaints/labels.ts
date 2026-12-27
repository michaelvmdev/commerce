import type { LabelMap } from '@/lib/labels';

export const STORE_STATUS: LabelMap = {
  filed: ['Registrada', 'warning'],
  in_review: ['En revisión', 'default'],
  answered: ['Respondida', 'success'],
  closed: ['Cerrada', 'outline'],
};

export const CASE_STATUS: LabelMap = {
  open: ['Abierta', 'warning'],
  in_progress: ['En revisión', 'default'],
  answered: ['Respondida', 'success'],
  closed: ['Cerrada', 'outline'],
};

export const COMPLAINT_KIND: LabelMap = {
  claim: ['Reclamo'],
  grievance: ['Queja'],
};

export const DEADLINE_FILTER: LabelMap = {
  overdue: ['Vencidas'],
  due_soon: ['Por vencer'],
};

export const ACTION_KIND: LabelMap = {
  note: ['Nota interna'],
  contact: ['Contacto con el consumidor'],
  remedy: ['Solución ofrecida'],
  assignment: ['Asignación'],
  status: ['Cambio en la tienda'],
};

export const MANUAL_ACTIONS = [
  { value: 'note', label: 'Nota interna' },
  { value: 'contact', label: 'Contacto con el consumidor' },
  { value: 'remedy', label: 'Solución ofrecida' },
];

export const DOCUMENT_TYPE: LabelMap = {
  dni: ['DNI'],
  ce: ['Carné de extranjería'],
  ruc: ['RUC'],
  passport: ['Pasaporte'],
};

export const RESPONSE_CHANNEL: LabelMap = {
  email: ['Correo electrónico'],
  address: ['Domicilio'],
};

export const GOOD_TYPE: LabelMap = {
  product: ['Producto'],
  service: ['Servicio'],
};

export type DeadlineState = 'on_time' | 'due_soon' | 'overdue' | 'answered_on_time' | 'answered_late';

/** Semáforo del plazo legal (15 días hábiles): texto y tono. */
export function deadlineLabel(
  state: DeadlineState,
  daysLeft: number | null | undefined,
): { label: string; tone: 'success' | 'warning' | 'destructive' | 'secondary' } {
  const days = daysLeft ?? 0;
  const plural = (n: number) => (Math.abs(n) === 1 ? 'día' : 'días');
  switch (state) {
    case 'overdue':
      return { label: `Vencida hace ${-days} ${plural(days)}`, tone: 'destructive' };
    case 'due_soon':
      return { label: days === 0 ? 'Vence hoy' : `Vence en ${days} ${plural(days)}`, tone: 'warning' };
    case 'on_time':
      return { label: `Faltan ${days} ${plural(days)}`, tone: 'secondary' };
    case 'answered_on_time':
      return { label: 'Respondida a tiempo', tone: 'success' };
    case 'answered_late':
      return { label: 'Respondida fuera de plazo', tone: 'destructive' };
  }
}
