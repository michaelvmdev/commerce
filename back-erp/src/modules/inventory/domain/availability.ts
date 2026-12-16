/**
 * Disponible para vender online (doc 13 §2 y §7.2): Σ por almacén activo que vende online de
 * (físico − bloqueado − reservado asignado − colchón), sin bajar de cero; menos las reservas de
 * red (pagos en curso o pagados aún sin almacén asignado).
 */
export interface WarehouseStockLine {
  readonly onHand: number;
  readonly blocked: number;
  /** Reservas ya asignadas a este almacén. */
  readonly reserved: number;
  readonly sellsOnline: boolean;
  readonly isActive: boolean;
  readonly onlineBufferUnits: number;
}

/** Por debajo (o igual) se informa `low_stock` a la tienda. */
export const LOW_STOCK_THRESHOLD = 5;

export type OnlineStockStatus = 'in_stock' | 'low_stock' | 'out_of_stock';

export function onlineAvailable(lines: readonly WarehouseStockLine[]): number {
  return lines
    .filter((line) => line.isActive && line.sellsOnline)
    .reduce(
      (sum, line) => sum + Math.max(0, line.onHand - line.blocked - line.reserved - line.onlineBufferUnits),
      0,
    );
}

/** Lo que la tienda puede ofrecer: disponible online menos las reservas de red. */
export function sellableOnline(available: number, networkReserved: number): number {
  return Math.max(0, available - networkReserved);
}

export function onlineStockStatus(sellable: number): OnlineStockStatus {
  if (sellable <= 0) return 'out_of_stock';
  return sellable <= LOW_STOCK_THRESHOLD ? 'low_stock' : 'in_stock';
}
