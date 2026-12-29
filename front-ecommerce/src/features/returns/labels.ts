export const RETURN_STATUS_LABELS: Readonly<Record<string, string>> = {
  requested: 'En revisión',
  approved: 'Aprobada: envía el producto',
  rejected: 'Rechazada',
  cancelled: 'Cancelada',
  inspected: 'Revisado: reembolso en curso',
  rejected_after_inspection: 'Rechazada tras la revisión',
  resolved: 'Reembolsada',
};

export const NOT_RETURNABLE_LABELS: Readonly<Record<string, string>> = {
  gift: 'Regalo de una promoción',
  not_delivered: 'Aún no se entrega',
  window_expired: 'Venció el plazo',
  already_returned: 'Ya está en otra devolución',
};
