import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

/**
 * Expediente de importación (doc 20 §2): las OC de bienes de un proveedor del exterior hacia un
 * almacén, con su transporte. Junta la DAM y los gastos que se reparten en la liquidación.
 */
export const INCOTERMS = [
  'EXW',
  'FCA',
  'FAS',
  'FOB',
  'CFR',
  'CIF',
  'CPT',
  'CIP',
  'DAP',
  'DPU',
  'DDP',
] as const;
export type Incoterm = (typeof INCOTERMS)[number];

export const TRANSPORT_MODES = ['sea', 'air', 'land', 'courier'] as const;
export type TransportMode = (typeof TRANSPORT_MODES)[number];

export const IMPORT_FILE_STATUSES = ['open', 'liquidated', 'cancelled'] as const;
export type ImportFileStatus = (typeof IMPORT_FILE_STATUSES)[number];

export const IMPORT_FILE_LIMITS = {
  orders: 20,
  transportDocument: 40,
  notes: 500,
  reason: 500,
} as const;

/** Estados de la OC que entran en un expediente (aprobada en adelante, sin anular). */
export const ORDER_STATUSES_FOR_FILE = new Set([
  'approved',
  'sent',
  'partially_received',
  'received',
  'closed_short',
]);
/** Estados de la OC en que lo recibido ya no cambia (requisito para liquidar). */
export const ORDER_STATUSES_CLOSED = new Set(['received', 'closed_short']);

export interface FileOrderRef {
  readonly id: string;
  readonly number: string;
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly status: string;
  readonly incoterm: string | null;
  /** Expediente en que ya está (otro que este), si alguno. */
  readonly importFileId: string | null;
}

export interface ImportFileDetails {
  readonly incoterm: string | null;
  readonly transportMode: string;
  readonly transportDocument: string | null;
  readonly originCountry: string | null;
  readonly expectedArrival: string | null;
  readonly notes: string | null;
}

export interface ImportFileProps {
  readonly id: string;
  readonly number: string;
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly incoterm: Incoterm | null;
  readonly transportMode: TransportMode;
  readonly transportDocument: string | null;
  readonly originCountry: string | null;
  readonly expectedArrival: IsoDate | null;
  readonly status: ImportFileStatus;
  readonly notes: string | null;
  readonly orderIds: readonly string[];
  readonly cancelledAt: Date | null;
  readonly cancelReason: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly version: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const COUNTRY = /^[A-Z]{2}$/;
const TRANSPORT_DOCUMENT = /^[A-Za-z0-9][A-Za-z0-9 ./-]*$/;

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));
const rule = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.businessRule(code, message, details));
const wrongStatus = (action: string, status: ImportFileStatus) =>
  err(
    DomainError.conflict('customs.invalid_file_status', `No se puede ${action} un expediente ${status}`, {
      status,
    }),
  );

const isIncoterm = (value: string): value is Incoterm => (INCOTERMS as readonly string[]).includes(value);
const isTransport = (value: string): value is TransportMode =>
  (TRANSPORT_MODES as readonly string[]).includes(value);

const realDate = (value: string): value is IsoDate =>
  ISO_DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

function optionalText(value: string | null, max: number): string | null | false {
  const text = value?.trim() ?? '';
  if (text.length === 0) return null;
  return text.length > max ? false : text;
}

/** Normaliza y valida los datos editables (el incoterm por defecto es el de las OC si coinciden). */
export function readDetails(
  input: ImportFileDetails,
  orders: readonly FileOrderRef[],
): Result<
  Pick<
    ImportFileProps,
    'incoterm' | 'transportMode' | 'transportDocument' | 'originCountry' | 'expectedArrival' | 'notes'
  >,
  DomainError
> {
  let incoterm = input.incoterm?.trim().toUpperCase() || null;
  if (incoterm === null) {
    const fromOrders = new Set(orders.map((order) => order.incoterm));
    const only = fromOrders.size === 1 ? [...fromOrders][0] : null;
    incoterm = only ?? null;
  }
  if (incoterm !== null && !isIncoterm(incoterm)) {
    return invalid('customs.invalid_incoterm', `El incoterm debe ser uno de ${INCOTERMS.join(', ')}`);
  }
  if (!isTransport(input.transportMode)) {
    return invalid('customs.invalid_transport', `El transporte debe ser ${TRANSPORT_MODES.join(', ')}`);
  }
  const transportDocument = optionalText(input.transportDocument, IMPORT_FILE_LIMITS.transportDocument);
  if (
    transportDocument === false ||
    (transportDocument !== null && !TRANSPORT_DOCUMENT.test(transportDocument))
  ) {
    return invalid(
      'customs.invalid_transport_document',
      'El documento de transporte (BL, AWB o guía) no es válido',
    );
  }
  const country = input.originCountry?.trim().toUpperCase() || null;
  if (country !== null && !COUNTRY.test(country)) {
    return invalid('customs.invalid_country', 'El país de origen es un código ISO de 2 letras');
  }
  const arrival = input.expectedArrival?.trim() || null;
  if (arrival !== null && !realDate(arrival)) {
    return invalid('customs.invalid_date', 'La fecha estimada de llegada no es válida');
  }
  const notes = optionalText(input.notes, IMPORT_FILE_LIMITS.notes);
  if (notes === false) return invalid('customs.invalid_text', 'Las notas admiten hasta 500 caracteres');
  return ok({
    incoterm: incoterm as Incoterm | null,
    transportMode: input.transportMode,
    transportDocument,
    originCountry: country,
    expectedArrival: arrival as IsoDate | null,
    notes,
  });
}

/** Las OC del expediente: del proveedor, al mismo almacén, vigentes y en ningún otro expediente. */
export function checkOrders(
  fileId: string,
  supplierId: string,
  requestedIds: readonly string[],
  orders: readonly FileOrderRef[],
): Result<{ readonly warehouseId: string; readonly orderIds: readonly string[] }, DomainError> {
  const ids = [...new Set(requestedIds)];
  if (ids.length === 0 || ids.length > IMPORT_FILE_LIMITS.orders) {
    return invalid(
      'customs.invalid_orders',
      `Indica entre 1 y ${IMPORT_FILE_LIMITS.orders} órdenes de compra`,
    );
  }
  const byId = new Map(orders.map((order) => [order.id, order]));
  let warehouseId: string | null = null;
  for (const id of ids) {
    const order = byId.get(id);
    if (order === undefined || order.supplierId !== supplierId) {
      return rule('customs.order_mismatch', 'La orden de compra no es de este proveedor', { orderId: id });
    }
    if (!ORDER_STATUSES_FOR_FILE.has(order.status)) {
      return rule('customs.order_not_eligible', `La ${order.number} está en estado ${order.status}`, {
        orderId: id,
        status: order.status,
      });
    }
    if (order.importFileId !== null && order.importFileId !== fileId) {
      return rule('customs.order_in_other_file', `La ${order.number} ya está en otro expediente`, {
        orderId: id,
      });
    }
    if (warehouseId !== null && order.warehouseId !== warehouseId) {
      return rule('customs.orders_other_warehouse', 'Las órdenes del expediente van a un mismo almacén');
    }
    warehouseId = order.warehouseId;
  }
  return ok({ warehouseId: warehouseId as string, orderIds: ids });
}

export class ImportFile {
  private constructor(private state: ImportFileProps) {}

  static rehydrate(props: ImportFileProps): ImportFile {
    return new ImportFile(props);
  }

  /** `supplierCountry` = país del proveedor (debe ser del exterior). */
  static open(input: {
    readonly id: string;
    readonly number: string;
    readonly supplier: { readonly id: string; readonly country: string; readonly status: string };
    readonly orderIds: readonly string[];
    readonly orders: readonly FileOrderRef[];
    readonly details: ImportFileDetails;
    readonly createdBy: string;
    readonly now: Date;
  }): Result<ImportFile, DomainError> {
    if (input.supplier.country === 'PE') {
      return rule('customs.supplier_not_foreign', 'El proveedor es domiciliado: no es una importación');
    }
    if (input.supplier.status !== 'active') {
      return rule('customs.supplier_not_active', 'El proveedor no está activo', {
        status: input.supplier.status,
      });
    }
    const checked = checkOrders(input.id, input.supplier.id, input.orderIds, input.orders);
    if (!checked.ok) return checked;
    const details = readDetails(input.details, input.orders);
    if (!details.ok) return details;
    return ok(
      new ImportFile({
        id: input.id,
        number: input.number,
        supplierId: input.supplier.id,
        warehouseId: checked.value.warehouseId,
        ...details.value,
        status: 'open',
        orderIds: checked.value.orderIds,
        cancelledAt: null,
        cancelReason: null,
        createdBy: input.createdBy,
        createdAt: input.now,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.state.id;
  }

  get version(): number {
    return this.state.version;
  }

  get status(): ImportFileStatus {
    return this.state.status;
  }

  toProps(): ImportFileProps {
    return this.state;
  }

  /** Datos del transporte y, solo antes de liquidar, las órdenes de compra. */
  update(input: {
    readonly details: ImportFileDetails;
    readonly orderIds: readonly string[] | null;
    readonly orders: readonly FileOrderRef[];
  }): Result<void, DomainError> {
    if (this.state.status === 'cancelled') return wrongStatus('editar', this.state.status);
    let orderIds = this.state.orderIds;
    let warehouseId = this.state.warehouseId;
    if (input.orderIds !== null) {
      const same =
        input.orderIds.length === orderIds.length && input.orderIds.every((id) => orderIds.includes(id));
      if (!same) {
        if (this.state.status !== 'open') {
          return rule('customs.file_liquidated', 'Un expediente liquidado no cambia sus órdenes de compra');
        }
        const checked = checkOrders(this.state.id, this.state.supplierId, input.orderIds, input.orders);
        if (!checked.ok) return checked;
        orderIds = checked.value.orderIds;
        warehouseId = checked.value.warehouseId;
      }
    }
    const details = readDetails(input.details, input.orders);
    if (!details.ok) return details;
    this.state = {
      ...this.state,
      ...details.value,
      orderIds,
      warehouseId,
      version: this.state.version + 1,
    };
    return ok(undefined);
  }

  /** Solo sin liquidaciones ni DAM pagada; libera sus OC (las filas de `import_file_orders`). */
  cancel(input: {
    readonly reason: string;
    readonly hasPaidDeclaration: boolean;
    readonly now: Date;
  }): Result<void, DomainError> {
    if (this.state.status !== 'open') return wrongStatus('anular', this.state.status);
    if (input.hasPaidDeclaration) {
      return rule('customs.declaration_paid', 'El expediente tiene una DAM pagada: no se anula');
    }
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > IMPORT_FILE_LIMITS.reason) {
      return invalid('customs.reason_required', 'Indica el motivo (de 3 a 500 caracteres)');
    }
    this.state = {
      ...this.state,
      status: 'cancelled',
      orderIds: [],
      cancelledAt: input.now,
      cancelReason: reason,
      version: this.state.version + 1,
    };
    return ok(undefined);
  }

  /** Tras una liquidación (la primera o una complementaria). */
  markLiquidated(): Result<void, DomainError> {
    if (this.state.status === 'cancelled') return wrongStatus('liquidar', this.state.status);
    this.state = { ...this.state, status: 'liquidated', version: this.state.version + 1 };
    return ok(undefined);
  }

  /** Acepta gastos: abierto o ya liquidado (complementaria). */
  ensureAcceptsCosts(): Result<void, DomainError> {
    return this.state.status === 'cancelled'
      ? wrongStatus('agregar gastos a', this.state.status)
      : ok(undefined);
  }
}
