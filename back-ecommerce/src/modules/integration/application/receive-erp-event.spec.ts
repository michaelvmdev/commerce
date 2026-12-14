import { type IntegrationEvent } from '@commerce/contracts';
import { DomainError, err, ok } from '@commerce/kernel';
import { priceChanged, productCreated, settingsChanged } from '../../../../test/support/erp-events';
import { type ErpEventHandler } from '../../../shared/application/erp-events';
import { ReceiveErpEvent } from './receive-erp-event';

class FakeHandler implements ErpEventHandler {
  readonly handled: IntegrationEvent[] = [];
  constructor(readonly eventTypes: IntegrationEvent['eventType'][]) {}

  async handle(event: IntegrationEvent) {
    this.handled.push(event);
    return event.eventType === 'PriceChanged'
      ? err(DomainError.conflict('catalog.variant_not_synced', 'Aún no'))
      : ok('applied' as const);
  }
}

describe('ReceiveErpEvent', () => {
  const catalog = new FakeHandler(['ProductCreated', 'PriceChanged']);
  const receive = new ReceiveErpEvent([catalog]);

  it('valida el contrato y entrega el evento a su consumidor', async () => {
    const event = productCreated();
    // Lo recibido por HTTP es JSON: fechas como texto, sin tipos.
    const result = await receive.execute(JSON.parse(JSON.stringify(event)));
    expect(result).toEqual({
      ok: true,
      value: { eventId: event.eventId, eventType: 'ProductCreated', outcome: 'applied' },
    });
    expect(catalog.handled.at(-1)).toEqual(event);
  });

  it('propaga el error del consumidor (el ERP reintentará)', async () => {
    await expect(receive.execute(priceChanged())).resolves.toMatchObject({
      ok: false,
      error: { kind: 'conflict', code: 'catalog.variant_not_synced' },
    });
  });

  it('rechaza eventos inválidos o desconocidos con el detalle', async () => {
    const invalid = await receive.execute({ ...productCreated(), payload: { productId: 'x' } });
    expect(invalid).toMatchObject({
      ok: false,
      error: { kind: 'validation', code: 'integration.invalid_event', details: { reason: 'invalid' } },
    });
    const unknown = await receive.execute({ eventType: 'Inventado', eventVersion: 1 });
    expect(unknown).toMatchObject({ ok: false, error: { details: { reason: 'unknown_event' } } });
  });

  it('rechaza eventos válidos sin consumidor (quedan en el outbox del ERP)', async () => {
    await expect(receive.execute(settingsChanged())).resolves.toMatchObject({
      ok: false,
      error: {
        kind: 'business_rule',
        code: 'integration.unsupported_event',
        details: { eventType: 'SettingsChanged' },
      },
    });
  });
});
