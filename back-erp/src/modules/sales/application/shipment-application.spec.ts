import { DomainError, err, FixedClock, type IdGenerator, ok, unwrap } from '@commerce/kernel';
import { shipmentDeliveredV1, shipmentDispatchedV1 } from '@commerce/contracts';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type Carrier } from '../domain/carrier';
import { type CarrierRepository } from '../domain/repositories';
import { Shipment } from '../domain/shipment';
import { type DeliveredShipment, type ShipmentTracking } from './ports';
import {
  CreateCarrierCommand,
  CreateCarrierHandler,
  ListCarriersHandler,
  MarkShipmentDeliveredCommand,
  MarkShipmentDeliveredHandler,
  UpdateCarrierCommand,
  UpdateCarrierHandler,
} from './shipment-commands';
import { shipmentMessage } from './shipment-events';

const NOW = new Date('2026-12-19T20:00:00.000Z');
const EVENT = '0193a1b2-c3d4-7e5f-8a6b-0000000000e1';
const SHIPMENT = '0193a1b2-c3d4-7e5f-8a6b-0000000000a1';
const ORDER = '0193a1b2-c3d4-7e5f-8a6b-0000000000a2';
const LINE = '0193a1b2-c3d4-7e5f-8a6b-0000000000a3';
const STAFF: AuthenticatedStaff = {
  userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000f1',
  email: 'almacen@example.com',
  name: 'Ana Almacén',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:shipping.write'],
};

const ids: IdGenerator = { next: () => 'c-new' };

class MemoryCarriers implements CarrierRepository {
  readonly items = new Map<string, Carrier>();
  updates = 0;

  async list(): Promise<Carrier[]> {
    return [...this.items.values()];
  }
  async findById(id: string): Promise<Carrier | null> {
    return this.items.get(id) ?? null;
  }
  async create(carrier: Carrier): Promise<boolean> {
    const code = carrier.snapshot().code;
    if ([...this.items.values()].some((item) => item.snapshot().code === code)) return false;
    this.items.set(carrier.id, carrier);
    return true;
  }
  async update(): Promise<void> {
    this.updates += 1;
  }
}

const shipment = () =>
  Shipment.dispatched({
    id: SHIPMENT,
    number: 'WEB-10004-1',
    salesOrderId: 'so1',
    warehouseId: 'w1',
    carrier: { id: 'c1', code: 'OLVA', name: 'Olva Courier' },
    trackingNumber: 'OLV123',
    trackingUrl: 'https://tracking.example/OLV123',
    estimatedFrom: '2026-12-20',
    estimatedTo: null,
    items: [{ salesOrderLineId: 'l1', externalLineId: LINE, sku: 'POLO-M', quantity: 2 }],
    now: new Date('2026-12-18T15:00:00.000Z'),
  });

describe('shipmentMessage', () => {
  const origin = { channel: 'ecommerce' as const, externalOrderId: ORDER };

  it('arma ShipmentDispatched y ShipmentDelivered válidos para el contrato', () => {
    const s = shipment();
    const dispatched = shipmentMessage(s, origin, EVENT, NOW);
    expect(dispatched).toMatchObject({ eventType: 'ShipmentDispatched', aggregateId: SHIPMENT });
    const envelope = (message: NonNullable<typeof dispatched>) => ({
      eventId: message.eventId,
      eventType: message.eventType,
      eventVersion: 1,
      producer: 'erp',
      occurredAt: message.occurredAt.toISOString(),
      payload: message.payload,
    });
    expect(shipmentDispatchedV1.safeParse(envelope(dispatched!)).success).toBe(true);
    expect(dispatched?.payload).toMatchObject({
      orderId: ORDER,
      carrier: { code: 'OLVA', name: 'Olva Courier' },
      items: [{ orderLineId: LINE, sku: 'POLO-M', quantity: 2 }],
      version: 0,
    });

    unwrap(s.markDelivered({ deliveredAt: NOW, receivedBy: 'Ana', now: NOW }));
    const delivered = shipmentMessage(s, origin, EVENT, NOW);
    expect(delivered?.eventType).toBe('ShipmentDelivered');
    expect(shipmentDeliveredV1.safeParse(envelope(delivered!)).success).toBe(true);
    expect(delivered?.payload).toMatchObject({ receivedBy: 'Ana', version: 1 });
  });

  it('no publica pedidos de otro canal, sin referencia o despachos que no salieron', () => {
    expect(
      shipmentMessage(shipment(), { channel: 'ecommerce', externalOrderId: null }, EVENT, NOW),
    ).toBeNull();
    expect(
      shipmentMessage(shipment(), { channel: 'b2b' as 'ecommerce', externalOrderId: ORDER }, EVENT, NOW),
    ).toBeNull();
    const packed = Shipment.restore({ ...shipment().snapshot(), status: 'packed' });
    expect(shipmentMessage(packed, origin, EVENT, NOW)).toBeNull();
    const noCarrier = Shipment.restore({ ...shipment().snapshot(), carrier: null });
    expect(shipmentMessage(noCarrier, origin, EVENT, NOW)?.payload).toMatchObject({ carrier: null });
    const undated = Shipment.restore({ ...shipment().snapshot(), dispatchedAt: null });
    expect(shipmentMessage(undated, origin, EVENT, NOW)).toBeNull();
  });
});

describe('MarkShipmentDeliveredHandler', () => {
  it('registra la entrega con el personal y por defecto la hora actual', async () => {
    const calls: Parameters<ShipmentTracking['markDelivered']>[0][] = [];
    const result: DeliveredShipment = {
      shipmentId: SHIPMENT,
      number: 'WEB-10004-1',
      status: 'delivered',
      deliveredAt: NOW,
      receivedBy: null,
      version: 1,
    };
    const tracking: ShipmentTracking = {
      markDelivered: async (input) => {
        calls.push(input);
        return input.expectedVersion === 9
          ? err(DomainError.conflict('sales.version_mismatch', 'x'))
          : ok(result);
      },
    };
    const handler = new MarkShipmentDeliveredHandler(tracking, new FixedClock(NOW));
    expect(
      unwrap(await handler.execute(new MarkShipmentDeliveredCommand(SHIPMENT, 0, null, null, STAFF))),
    ).toBe(result);
    const earlier = new Date('2026-12-19T10:00:00.000Z');
    const conflict = await handler.execute(
      new MarkShipmentDeliveredCommand(SHIPMENT, 9, earlier, 'Ana', STAFF),
    );
    expect(!conflict.ok && conflict.error.code).toBe('sales.version_mismatch');
    expect(calls).toEqual([
      {
        shipmentId: SHIPMENT,
        expectedVersion: 0,
        deliveredAt: NOW,
        receivedBy: null,
        staff: { userId: STAFF.userId, name: 'Ana Almacén' },
        now: NOW,
      },
      expect.objectContaining({ deliveredAt: earlier, receivedBy: 'Ana', expectedVersion: 9 }),
    ]);
  });
});

describe('couriers', () => {
  it('crea, lista y edita couriers; código repetido o inexistente da error', async () => {
    const carriers = new MemoryCarriers();
    const create = new CreateCarrierHandler(carriers, ids);
    const created = unwrap(
      await create.execute(new CreateCarrierCommand('olva', 'Olva Courier', 'https://t.example/{tracking}')),
    );
    expect(created).toMatchObject({ id: 'c-new', code: 'OLVA', isActive: true });
    const taken = await create.execute(new CreateCarrierCommand('OLVA', 'Otro', null));
    expect(!taken.ok && taken.error.code).toBe('sales.carrier_code_taken');
    const invalid = await create.execute(new CreateCarrierCommand('x', 'Otro', null));
    expect(!invalid.ok && invalid.error.code).toBe('sales.invalid_carrier_code');

    expect(await new ListCarriersHandler(carriers).execute()).toEqual([created]);

    const update = new UpdateCarrierHandler(carriers);
    const same = unwrap(
      await update.execute(
        new UpdateCarrierCommand('c-new', 'Olva Courier', 'https://t.example/{tracking}', true),
      ),
    );
    expect(same.name).toBe('Olva Courier');
    expect(carriers.updates).toBe(0);
    const off = unwrap(await update.execute(new UpdateCarrierCommand('c-new', 'Olva', null, false)));
    expect(off).toMatchObject({ name: 'Olva', trackingUrlTemplate: null, isActive: false });
    expect(carriers.updates).toBe(1);
    const bad = await update.execute(new UpdateCarrierCommand('c-new', '', null, true));
    expect(!bad.ok && bad.error.code).toBe('sales.invalid_carrier_name');
    const missing = await update.execute(new UpdateCarrierCommand('nope', 'Olva', null, true));
    expect(!missing.ok && missing.error.code).toBe('sales.carrier_not_found');
  });
});
