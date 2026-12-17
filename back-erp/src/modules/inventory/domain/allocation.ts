/**
 * Abastecimiento de pedidos (doc 13 §7.1 y decisión §18 #5): de qué almacén sale cada línea de un
 * pedido pagado. Reglas en orden:
 *
 * 1. Elegibles: almacenes activos que venden online (los filtra quien llama).
 * 2. **Todo el pedido desde un solo almacén** si alguno lo cubre.
 * 3. **Cercanía** al destino por Ubigeo: mismo distrito > provincia > departamento > otro.
 * 4. **Prioridad** del almacén (mayor primero) y, a igualdad, su código.
 * 5. Si ninguno cubre todo, cada línea sale del mejor almacén que la cubra entera (envíos
 *    parciales); la que no cabe en ninguno queda pendiente hasta que llegue stock.
 *
 * Una línea no se parte entre almacenes (una reserva = un almacén).
 */

export interface AllocationCandidate {
  readonly warehouseId: string;
  readonly code: string;
  readonly priority: number;
  readonly ubigeoCode: string | null;
  /** Unidades libres por SKU: físico disponible − bloqueado − ya reservado en ese almacén. */
  readonly available: ReadonlyMap<string, number>;
}

export interface AllocationRequest {
  /** Identificador de la línea (la reserva o la línea del pedido). */
  readonly key: string;
  readonly variantId: string;
  readonly quantity: number;
}

export interface AllocationPlan {
  /** Línea → almacén. */
  readonly assignments: ReadonlyMap<string, string>;
  /** Líneas sin almacén con stock suficiente. */
  readonly pending: readonly string[];
}

/** 3 = mismo distrito, 2 = provincia, 1 = departamento, 0 = otro o sin Ubigeo. */
export function closeness(warehouseUbigeo: string | null, destination: string | null): number {
  if (warehouseUbigeo === null || destination === null) return 0;
  if (warehouseUbigeo === destination) return 3;
  if (warehouseUbigeo.slice(0, 4) === destination.slice(0, 4)) return 2;
  if (warehouseUbigeo.slice(0, 2) === destination.slice(0, 2)) return 1;
  return 0;
}

export function rankCandidates(
  candidates: readonly AllocationCandidate[],
  destination: string | null,
): AllocationCandidate[] {
  return [...candidates].sort(
    (a, b) =>
      closeness(b.ubigeoCode, destination) - closeness(a.ubigeoCode, destination) ||
      b.priority - a.priority ||
      a.code.localeCompare(b.code),
  );
}

const demandOf = (lines: readonly AllocationRequest[]): Map<string, number> => {
  const demand = new Map<string, number>();
  for (const line of lines) demand.set(line.variantId, (demand.get(line.variantId) ?? 0) + line.quantity);
  return demand;
};

export function planAllocation(
  lines: readonly AllocationRequest[],
  candidates: readonly AllocationCandidate[],
  destination: string | null,
): AllocationPlan {
  const ranked = rankCandidates(candidates, destination);
  const demand = demandOf(lines);
  const single = ranked.find((candidate) =>
    [...demand].every(([variantId, quantity]) => (candidate.available.get(variantId) ?? 0) >= quantity),
  );
  if (single !== undefined) {
    return { assignments: new Map(lines.map((line) => [line.key, single.warehouseId])), pending: [] };
  }
  const left = new Map(ranked.map((candidate) => [candidate.warehouseId, new Map(candidate.available)]));
  const assignments = new Map<string, string>();
  const pending: string[] = [];
  for (const line of lines) {
    const chosen = ranked.find(
      (candidate) => (left.get(candidate.warehouseId)?.get(line.variantId) ?? 0) >= line.quantity,
    );
    if (chosen === undefined) {
      pending.push(line.key);
      continue;
    }
    const stock = left.get(chosen.warehouseId) as Map<string, number>;
    stock.set(line.variantId, (stock.get(line.variantId) as number) - line.quantity);
    assignments.set(line.key, chosen.warehouseId);
  }
  return { assignments, pending };
}
