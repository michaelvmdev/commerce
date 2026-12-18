import { type IsoDate, limaDate } from '@commerce/peru';

const addDays = (date: IsoDate, days: number): IsoDate =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Último día para pedir una devolución (doc 06 §3.1): la fecha de Lima de la última entrega más
 * el plazo vigente en la fecha de compra. Es la misma cuenta que hace `returns` por línea.
 */
export function returnDeadline(lastDeliveredAt: Date, windowDays: number): IsoDate {
  return addDays(limaDate(lastDeliveredAt), windowDays);
}

/** El plazo de devolución ya venció (hoy, en Lima, es posterior al último día). */
export function returnWindowClosed(lastDeliveredAt: Date, windowDays: number, now: Date): boolean {
  return limaDate(now) > returnDeadline(lastDeliveredAt, windowDays);
}
