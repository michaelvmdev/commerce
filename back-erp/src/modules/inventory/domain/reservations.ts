import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Reservas de stock (doc 13 §6). La de **red** nace al iniciar el pago (llamada síncrona del
 * e-commerce, doc 17 §3.4) sin almacén, vence a los 15 min (doc 12 §6.4) y se confirma con
 * `OrderPaid` o se libera con `OrderCancelled`. Con el pedido de venta (`sales`) se **asigna** a
 * un almacén (pasa a ocupar el stock de ese almacén) y el despacho la **consume**.
 */
export type ReservationStatus = 'soft' | 'confirmed' | 'allocated' | 'consumed' | 'released' | 'expired';

export const RESERVATION_TTL_MS = 15 * 60_000;

export interface ReservationLine {
  readonly id: string;
  readonly orderLineId: string;
  readonly variantId: string;
  readonly quantity: number;
  readonly status: ReservationStatus;
  readonly expiresAt: Date | null;
  /** Almacén asignado (null mientras es de red). */
  readonly warehouseId: string | null;
}

export interface RequestedLine {
  readonly orderLineId: string;
  readonly variantId: string;
  readonly quantity: number;
}

/** ¿La reserva ocupa stock de red? (las asignadas ocupan el de su almacén). */
export const holdsNetworkStock = (status: ReservationStatus): boolean =>
  status === 'soft' || status === 'confirmed';

/** ¿Ocupa stock (de red o de un almacén)? Lo que se libera al cancelar el pedido. */
export const holdsStock = (status: ReservationStatus): boolean =>
  holdsNetworkStock(status) || status === 'allocated';

export interface ReservationPlan {
  /** Líneas nuevas o vencidas/liberadas que necesitan volver a tomar stock. */
  readonly toHold: readonly RequestedLine[];
  /** Unidades de red que hay que tomar por SKU (suma de `toHold`). */
  readonly demand: ReadonlyMap<string, number>;
  /** Reservas `soft` que siguen ocupando stock: se renueva su vencimiento. */
  readonly toRefresh: readonly ReservationLine[];
}

const sumByVariant = (lines: readonly RequestedLine[]): Map<string, number> => {
  const demand = new Map<string, number>();
  for (const line of lines) demand.set(line.variantId, (demand.get(line.variantId) ?? 0) + line.quantity);
  return demand;
};

/**
 * Reserva idempotente por pedido: repetir la misma llamada no toma stock dos veces. Una línea
 * `soft` (aunque haya pasado su hora y el barrido no llegó) aún ocupa stock: solo se renueva; una
 * vencida o liberada vuelve a pedirlo. Otra cantidad o SKU para la misma línea es un error.
 */
export function planReservation(
  existing: readonly ReservationLine[],
  requested: readonly RequestedLine[],
): Result<ReservationPlan, DomainError> {
  const byLine = new Map(existing.map((line) => [line.orderLineId, line]));
  const ids = new Set<string>();
  const toHold: RequestedLine[] = [];
  const toRefresh: ReservationLine[] = [];
  for (const line of requested) {
    if (ids.has(line.orderLineId)) {
      return err(
        DomainError.validation('inventory.duplicate_order_line', 'Hay líneas de pedido repetidas', {
          orderLineId: line.orderLineId,
        }),
      );
    }
    ids.add(line.orderLineId);
    const current = byLine.get(line.orderLineId);
    if (current === undefined) {
      toHold.push(line);
      continue;
    }
    if (current.variantId !== line.variantId || current.quantity !== line.quantity) {
      return err(
        DomainError.conflict(
          'inventory.reservation_mismatch',
          'Esa línea del pedido ya tiene una reserva con otro SKU o cantidad',
          { orderLineId: line.orderLineId },
        ),
      );
    }
    if (current.status === 'soft') toRefresh.push(current);
    else if (current.status === 'expired' || current.status === 'released') toHold.push(line);
  }
  return ok({ toHold, demand: sumByVariant(toHold), toRefresh });
}

export interface ConfirmationPlan {
  /** `soft` → `confirmed` (ya ocupan stock). */
  readonly toConfirm: readonly ReservationLine[];
  /** Vencidas o liberadas: hay que volver a tomar stock para confirmarlas (el pago llegó tarde). */
  readonly toRehold: readonly ReservationLine[];
  readonly demand: ReadonlyMap<string, number>;
}

/** Al pagarse el pedido. Si no queda nada por hacer, el evento era repetido. */
export function planConfirmation(existing: readonly ReservationLine[]): ConfirmationPlan {
  const toConfirm = existing.filter((line) => line.status === 'soft');
  const toRehold = existing.filter((line) => line.status === 'expired' || line.status === 'released');
  return { toConfirm, toRehold, demand: sumByVariant(toRehold) };
}

/** Al cancelarse el pedido: se libera lo que ocupa stock, de red o ya asignado a un almacén. */
export function planRelease(existing: readonly ReservationLine[]): readonly ReservationLine[] {
  return existing.filter((line) => holdsStock(line.status));
}

/** Reservas `soft` vencidas que el barrido debe liberar. */
export function isExpired(line: ReservationLine, now: Date): boolean {
  return line.status === 'soft' && line.expiresAt !== null && line.expiresAt <= now;
}
