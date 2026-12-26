import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/** Estados del stock (doc 13 §2): solo `available` se vende; el resto está bloqueado. */
export const STOCK_STATUSES = ['available', 'quarantine', 'damaged', 'expired'] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

/**
 * Documentos que mueven stock implementados hoy (doc 13 §4.2). Transferencias y conteos llegan con
 * sus módulos y usan el mismo motor.
 */
export const DOCUMENT_TYPES = [
  'initial_balance',
  'count_adjustment',
  'shrinkage',
  'damage',
  'theft',
  'internal_consumption',
  'status_change',
  'sale_shipment',
  'customer_return',
  'purchase_receipt',
  'cost_revaluation',
] as const;
export type InventoryDocumentType = (typeof DOCUMENT_TYPES)[number];

/**
 * Los que el personal crea a mano en `/inventory/documents`; la salida por venta la crea el
 * despacho, la entrada por devolución la inspección de `returns`, la de compra la recepción de
 * `purchasing` y la revaloración de costo la liquidación de importación de `customs`.
 */
const MODULE_DOCUMENT_TYPES = [
  'sale_shipment',
  'customer_return',
  'purchase_receipt',
  'cost_revaluation',
] as const;
export const MANUAL_DOCUMENT_TYPES = DOCUMENT_TYPES.filter(
  (type): type is Exclude<InventoryDocumentType, (typeof MODULE_DOCUMENT_TYPES)[number]> =>
    !(MODULE_DOCUMENT_TYPES as readonly string[]).includes(type),
);

export type InventoryDocumentStatus = 'pending_approval' | 'posted' | 'cancelled';
export type MovementDirection = 'in' | 'out' | 'none';

/** Ajustes que pasan por el motor de aprobaciones (política `inventory_adjustment`, doc 13 §12.2). */
export const ADJUSTMENT_TYPES: readonly InventoryDocumentType[] = [
  'count_adjustment',
  'shrinkage',
  'damage',
  'theft',
  'internal_consumption',
];
export const APPROVAL_DOCUMENT_TYPE = 'inventory_adjustment';

/** Salidas que solo bajan stock (venta, merma, desmedro, robo, consumo interno). */
const OUTBOUND_TYPES: readonly InventoryDocumentType[] = [
  'sale_shipment',
  'shrinkage',
  'damage',
  'theft',
  'internal_consumption',
];

export const DOCUMENT_LIMITS = {
  lines: 500,
  quantity: 1_000_000,
  unitCostCents: 100_000_000,
  /** Valor agregado por línea en una revaloración: hasta S/ 100 millones. */
  valueCents: 10_000_000_000,
  reason: 500,
  reference: 120,
} as const;

export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

export interface InventoryDocumentLine {
  readonly id: string;
  readonly variantId: string;
  readonly locationId: string;
  readonly direction: MovementDirection;
  /** Unidades base (enteras por ahora; las fraccionarias llegan con unidades de medida). */
  readonly quantity: number;
  /** Estado del que sale (salidas y cambios de estado). */
  readonly fromStatus: StockStatus | null;
  /** Estado al que entra (entradas y cambios de estado). */
  readonly toStatus: StockStatus | null;
  /** Costo unitario sin IGV en céntimos (saldo inicial o entrada sin costo promedio). */
  readonly unitCostCents: number | null;
  /**
   * Revaloración de costo (doc 13 §10.2): valor sin IGV que se agrega a las `quantity` unidades de
   * la importación; la parte de las que ya se vendieron va al costo de ventas.
   */
  readonly valueCents: number | null;
}

export interface InventoryDocumentProps {
  readonly id: string;
  readonly number: string;
  readonly type: InventoryDocumentType;
  readonly status: InventoryDocumentStatus;
  readonly warehouseId: string;
  readonly reasonCode: string | null;
  /** Motivo o sustento (obligatorio en los ajustes). */
  readonly notes: string | null;
  readonly reference: string | null;
  readonly occurredAt: Date;
  readonly createdBy: StaffRef;
  readonly createdAt: Date;
  readonly approvalRequestId: string | null;
  readonly postedAt: Date | null;
  readonly postedBy: StaffRef | null;
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
  readonly lines: readonly InventoryDocumentLine[];
  readonly version: number;
}

export interface LineInput {
  readonly variantId: string;
  readonly locationId: string;
  readonly quantity: number;
  readonly direction?: 'in' | 'out' | null;
  readonly fromStatus?: StockStatus | null;
  readonly toStatus?: StockStatus | null;
  readonly unitCostCents?: number | null;
  readonly valueCents?: number | null;
}

export interface CreateDocumentInput {
  readonly id: string;
  readonly number: string;
  readonly type: InventoryDocumentType;
  readonly warehouseId: string;
  readonly reason: string | null;
  readonly reference: string | null;
  readonly occurredAt: Date;
  readonly createdBy: StaffRef;
  readonly now: Date;
  /** Ids para las líneas, en el mismo orden. */
  readonly lineIds: readonly string[];
  readonly lines: readonly LineInput[];
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

/** Código SUNAT de «tipo de operación» (tabla 12) para el kardex; ⚠️ validar con el contador. */
export function sunatOperationType(type: InventoryDocumentType): string | null {
  switch (type) {
    case 'sale_shipment':
      return '01';
    case 'initial_balance':
      return '16';
    case 'customer_return':
      return '05';
    case 'purchase_receipt':
      return '02';
    case 'shrinkage':
      return '13';
    case 'damage':
      return '14';
    case 'internal_consumption':
      return '12';
    case 'count_adjustment':
    case 'theft':
      return '99';
    case 'status_change':
    case 'cost_revaluation':
      return null;
  }
}

/**
 * Documento de inventario (doc 13 §1.2: «sin documento no hay movimiento»). Nace contabilizable
 * (`pending_approval` mientras espera aprobación si es un ajuste) y, al contabilizarse, el motor
 * de `posting.ts` genera los movimientos. Una vez contabilizado no cambia: se corrige con otro.
 */
export class InventoryDocument extends AggregateRoot {
  private constructor(private props: InventoryDocumentProps) {
    super(props.id);
  }

  static rehydrate(props: InventoryDocumentProps): InventoryDocument {
    return new InventoryDocument(props);
  }

  static create(input: CreateDocumentInput): Result<InventoryDocument, DomainError> {
    if (input.lines.length === 0 || input.lines.length > DOCUMENT_LIMITS.lines) {
      return invalid('inventory.invalid_lines', `Indica entre 1 y ${DOCUMENT_LIMITS.lines} líneas`);
    }
    if (input.occurredAt > input.now) {
      return invalid('inventory.future_date', 'La fecha del movimiento no puede ser futura');
    }
    const isAdjustment = ADJUSTMENT_TYPES.includes(input.type) || input.type === 'status_change';
    const reason = input.reason?.trim() ?? '';
    if (isAdjustment && reason.length < 3) {
      return invalid('inventory.reason_required', 'Indica el motivo o sustento del ajuste');
    }
    if (reason.length > DOCUMENT_LIMITS.reason) {
      return invalid(
        'inventory.invalid_reason',
        `El motivo admite hasta ${DOCUMENT_LIMITS.reason} caracteres`,
      );
    }
    const reference = input.reference?.trim() ?? '';
    if (reference.length > DOCUMENT_LIMITS.reference) {
      return invalid(
        'inventory.invalid_reference',
        `La referencia admite hasta ${DOCUMENT_LIMITS.reference} caracteres`,
      );
    }
    const lines: InventoryDocumentLine[] = [];
    const seen = new Set<string>();
    for (const [index, line] of input.lines.entries()) {
      const id = input.lineIds[index];
      if (id === undefined) throw new Error('Falta el id de una línea');
      const built = buildLine(input.type, line, id, index);
      if (!built.ok) return built;
      const key = [
        built.value.variantId,
        built.value.locationId,
        built.value.direction,
        built.value.fromStatus,
        built.value.toStatus,
      ].join('|');
      if (seen.has(key)) {
        return invalid('inventory.duplicate_line', 'Hay líneas repetidas: júntalas en una', {
          line: index + 1,
        });
      }
      seen.add(key);
      lines.push(built.value);
    }
    return ok(
      new InventoryDocument({
        id: input.id,
        number: input.number,
        type: input.type,
        status: ADJUSTMENT_TYPES.includes(input.type) ? 'pending_approval' : 'posted',
        warehouseId: input.warehouseId,
        reasonCode: input.type === 'initial_balance' ? null : input.type,
        notes: reason.length > 0 ? reason : null,
        reference: reference.length > 0 ? reference : null,
        occurredAt: input.occurredAt,
        createdBy: input.createdBy,
        createdAt: input.now,
        approvalRequestId: null,
        postedAt: null,
        postedBy: null,
        cancelledAt: null,
        cancelReason: null,
        lines,
        version: 0,
      }),
    );
  }

  get status(): InventoryDocumentStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  /** ¿Pasa por el motor de aprobaciones? (los ajustes; el saldo inicial y los cambios de estado, no). */
  get needsApproval(): boolean {
    return ADJUSTMENT_TYPES.includes(this.props.type);
  }

  /** ¿Ya tiene sus movimientos? (los documentos nuevos sin aprobación se contabilizan al crearse). */
  get isPosted(): boolean {
    return this.props.postedAt !== null;
  }

  snapshot(): InventoryDocumentProps {
    return this.props;
  }

  /** Quedó esperando la solicitud de aprobación indicada. */
  awaitApproval(requestId: string): void {
    this.props = {
      ...this.props,
      status: 'pending_approval',
      approvalRequestId: requestId,
      version: this.props.version + 1,
    };
  }

  /** Movimientos generados (lo invoca el libro de stock en la misma transacción). */
  markPosted(by: StaffRef, now: Date): Result<void, DomainError> {
    if (this.isPosted || this.props.status === 'cancelled') {
      return err(
        DomainError.conflict(
          'inventory.document_not_postable',
          'El documento ya fue contabilizado o anulado',
          {
            status: this.props.status,
          },
        ),
      );
    }
    this.props = {
      ...this.props,
      status: 'posted',
      postedAt: now,
      postedBy: by,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Anula un ajuste que no se contabilizó (rechazado, retirado o sin stock al aprobarse). */
  cancel(reason: string, now: Date): Result<void, DomainError> {
    if (this.props.status !== 'pending_approval') {
      return err(
        DomainError.conflict(
          'inventory.document_not_pending',
          'Solo se anula un ajuste pendiente de aprobación',
          {
            status: this.props.status,
          },
        ),
      );
    }
    const trimmed = reason.trim().slice(0, DOCUMENT_LIMITS.reason);
    this.props = {
      ...this.props,
      status: 'cancelled',
      cancelledAt: now,
      cancelReason: trimmed.length > 0 ? trimmed : 'Anulado',
      version: this.props.version + 1,
    };
    return ok(undefined);
  }
}

function buildLine(
  type: InventoryDocumentType,
  line: LineInput,
  id: string,
  index: number,
): Result<InventoryDocumentLine, DomainError> {
  const at = { line: index + 1 };
  if (!Number.isInteger(line.quantity) || line.quantity <= 0 || line.quantity > DOCUMENT_LIMITS.quantity) {
    return invalid('inventory.invalid_quantity', 'La cantidad debe ser un entero positivo', at);
  }
  const cost = line.unitCostCents ?? null;
  if (cost !== null && (!Number.isInteger(cost) || cost < 0 || cost > DOCUMENT_LIMITS.unitCostCents)) {
    return invalid('inventory.invalid_cost', 'El costo unitario debe ser un monto en céntimos sin IGV', at);
  }
  const base = {
    id,
    variantId: line.variantId,
    locationId: line.locationId,
    quantity: line.quantity,
    valueCents: null,
  };
  if (type === 'cost_revaluation') {
    const value = line.valueCents ?? null;
    if (value === null || !Number.isInteger(value) || value <= 0 || value > DOCUMENT_LIMITS.valueCents) {
      return invalid('inventory.invalid_value', 'La revaloración exige el valor agregado en céntimos', at);
    }
    return ok({
      ...base,
      direction: 'none',
      fromStatus: null,
      toStatus: null,
      unitCostCents: null,
      valueCents: value,
    });
  }
  if (type === 'initial_balance') {
    if (cost === null) {
      return invalid('inventory.cost_required', 'El saldo inicial exige el costo unitario sin IGV', at);
    }
    return ok({
      ...base,
      direction: 'in',
      fromStatus: null,
      toStatus: line.toStatus ?? 'available',
      unitCostCents: cost,
    });
  }
  if (type === 'customer_return' || type === 'purchase_receipt') {
    // La devolución vuelve al costo con el que salió (no al promedio de hoy) y la compra entra al
    // costo de la orden de compra; ambas al estado que decidió quien recibe.
    if (cost === null) {
      return invalid(
        'inventory.cost_required',
        type === 'customer_return'
          ? 'La devolución exige el costo con el que salió'
          : 'La recepción exige el costo de la compra',
        at,
      );
    }
    return ok({
      ...base,
      direction: 'in',
      fromStatus: null,
      toStatus: line.toStatus ?? 'available',
      unitCostCents: cost,
    });
  }
  if (type === 'status_change') {
    const from = line.fromStatus ?? null;
    const to = line.toStatus ?? null;
    if (from === null || to === null || from === to) {
      return invalid(
        'inventory.invalid_status_change',
        'Indica el estado de origen y uno de destino distinto',
        at,
      );
    }
    return ok({ ...base, direction: 'none', fromStatus: from, toStatus: to, unitCostCents: null });
  }
  if (OUTBOUND_TYPES.includes(type)) {
    if (line.direction === 'in') {
      return invalid('inventory.invalid_direction', 'Este documento solo admite salidas', at);
    }
    return ok({
      ...base,
      direction: 'out',
      fromStatus: line.fromStatus ?? 'available',
      toStatus: null,
      unitCostCents: null,
    });
  }
  // Ajuste por conteo: entrada o salida, según la diferencia encontrada.
  if (line.direction !== 'in' && line.direction !== 'out') {
    return invalid('inventory.direction_required', 'Indica si el ajuste es una entrada o una salida', at);
  }
  return line.direction === 'in'
    ? ok({
        ...base,
        direction: 'in',
        fromStatus: null,
        toStatus: line.toStatus ?? 'available',
        unitCostCents: cost,
      })
    : ok({
        ...base,
        direction: 'out',
        fromStatus: line.fromStatus ?? 'available',
        toStatus: null,
        unitCostCents: null,
      });
}
