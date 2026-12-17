import { unwrap } from '@commerce/kernel';
import { Carrier } from './carrier';
import { Shipment, type ShipmentProps } from './shipment';

const DISPATCHED = new Date('2026-12-18T15:00:00.000Z');
const NOW = new Date('2026-12-19T20:00:00.000Z');

const dispatched = () =>
  Shipment.dispatched({
    id: 's1',
    number: 'WEB-10004-1',
    salesOrderId: 'so1',
    warehouseId: 'w1',
    carrier: { id: 'c1', code: 'OLVA', name: 'Olva Courier' },
    trackingNumber: 'OLV123',
    trackingUrl: 'https://tracking.example/OLV123',
    estimatedFrom: '2026-12-20',
    estimatedTo: '2026-12-22',
    items: [{ salesOrderLineId: 'l1', externalLineId: 'e1', sku: 'POLO-M', quantity: 2 }],
    now: DISPATCHED,
  });

describe('Shipment', () => {
  it('nace despachado en la versión 0 y exige ítems', () => {
    const shipment = dispatched();
    expect(shipment.snapshot()).toMatchObject({
      id: 's1',
      status: 'dispatched',
      dispatchedAt: DISPATCHED,
      deliveredAt: null,
      version: 0,
    });
    expect(shipment.id).toBe('s1');
    expect(() =>
      Shipment.dispatched({ ...dispatched().snapshot(), carrier: null, items: [], now: DISPATCHED }),
    ).toThrow('al menos un ítem');
  });

  it('registra la entrega con quien recibe y sube la versión', () => {
    const shipment = dispatched();
    unwrap(shipment.markDelivered({ deliveredAt: NOW, receivedBy: '  Ana Quispe ', now: NOW }));
    expect(shipment.snapshot()).toMatchObject({
      status: 'delivered',
      deliveredAt: NOW,
      receivedBy: 'Ana Quispe',
    });
    expect(shipment.version).toBe(1);
    const again = shipment.markDelivered({ deliveredAt: NOW, receivedBy: null, now: NOW });
    expect(!again.ok && again.error.code).toBe('sales.shipment_already_delivered');

    const anonymous = dispatched();
    unwrap(anonymous.markDelivered({ deliveredAt: DISPATCHED, receivedBy: '   ', now: NOW }));
    expect(anonymous.snapshot().receivedBy).toBeNull();
  });

  it('rechaza fechas fuera del rango, nombres largos y despachos que no están en camino', () => {
    const shipment = dispatched();
    const future = shipment.markDelivered({
      deliveredAt: new Date(NOW.getTime() + 1),
      receivedBy: null,
      now: NOW,
    });
    expect(!future.ok && future.error.code).toBe('sales.invalid_delivery_date');
    const before = shipment.markDelivered({
      deliveredAt: new Date(DISPATCHED.getTime() - 1),
      receivedBy: null,
      now: NOW,
    });
    expect(!before.ok && before.error.code).toBe('sales.invalid_delivery_date');
    const long = shipment.markDelivered({ deliveredAt: NOW, receivedBy: 'x'.repeat(121), now: NOW });
    expect(!long.ok && long.error.code).toBe('sales.invalid_received_by');

    const props: ShipmentProps = { ...dispatched().snapshot(), status: 'packed', dispatchedAt: null };
    const packed = Shipment.restore(props).markDelivered({ deliveredAt: NOW, receivedBy: null, now: NOW });
    expect(!packed.ok && packed.error.code).toBe('sales.shipment_not_on_the_way');
  });
});

describe('Carrier', () => {
  it('normaliza el código y arma el enlace de seguimiento con la guía', () => {
    const carrier = unwrap(
      Carrier.create({
        id: 'c1',
        code: ' olva ',
        name: ' Olva Courier ',
        trackingUrlTemplate: ' https://tracking.example/?guia={tracking} ',
      }),
    );
    expect(carrier.snapshot()).toEqual({
      id: 'c1',
      code: 'OLVA',
      name: 'Olva Courier',
      trackingUrlTemplate: 'https://tracking.example/?guia={tracking}',
      isActive: true,
    });
    expect(carrier.id).toBe('c1');
    expect(carrier.isActive).toBe(true);
    expect(carrier.trackingUrl('A B/1')).toBe('https://tracking.example/?guia=A%20B%2F1');
    expect(carrier.trackingUrl(null)).toBeNull();
    const plain = unwrap(
      Carrier.create({ id: 'c2', code: 'PROPIO', name: 'Reparto propio', trackingUrlTemplate: '' }),
    );
    expect(plain.snapshot().trackingUrlTemplate).toBeNull();
    expect(plain.trackingUrl('X')).toBeNull();
  });

  it('valida código, nombre y plantilla', () => {
    const code = Carrier.create({ id: 'c', code: 'o', name: 'Olva', trackingUrlTemplate: null });
    expect(!code.ok && code.error.code).toBe('sales.invalid_carrier_code');
    const name = Carrier.create({ id: 'c', code: 'OLVA', name: '  ', trackingUrlTemplate: null });
    expect(!name.ok && name.error.code).toBe('sales.invalid_carrier_name');
    for (const template of ['http://t.example/{tracking}', 'https://t.example/', 'nota {tracking}']) {
      const bad = Carrier.create({ id: 'c', code: 'OLVA', name: 'Olva', trackingUrlTemplate: template });
      expect(!bad.ok && bad.error.code).toBe('sales.invalid_tracking_template');
    }
  });

  it('se edita (sin cambiar el código) e informa si cambió algo', () => {
    const carrier = unwrap(
      Carrier.create({ id: 'c1', code: 'OLVA', name: 'Olva', trackingUrlTemplate: null }),
    );
    expect(unwrap(carrier.update({ name: 'Olva', trackingUrlTemplate: null, isActive: true }))).toBe(false);
    expect(unwrap(carrier.update({ name: 'Olva Courier', trackingUrlTemplate: null, isActive: false }))).toBe(
      true,
    );
    expect(Carrier.restore(carrier.snapshot()).snapshot()).toMatchObject({
      code: 'OLVA',
      name: 'Olva Courier',
      isActive: false,
    });
    const bad = carrier.update({ name: '', trackingUrlTemplate: null, isActive: true });
    expect(!bad.ok && bad.error.code).toBe('sales.invalid_carrier_name');
  });
});
