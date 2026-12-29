// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authenticate3DS, type CulqiInstance, deviceFingerprint, loadScript, requestToken } from './culqi';

const SETTINGS = {
  publicKey: 'pk_test_1',
  title: 'Tienda',
  amountCents: 5990,
  orderNumber: 1,
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Prueba',
};

function fakeCheckout(behaviour: (instance: CulqiInstance) => void) {
  const configs: unknown[] = [];
  window.CulqiCheckout = class {
    culqi = () => undefined;
    token?: CulqiInstance['token'];
    error?: CulqiInstance['error'];
    close = vi.fn();
    constructor(_key: string, config: unknown) {
      configs.push(config);
    }
    open() {
      behaviour(this as unknown as CulqiInstance);
      this.culqi();
    }
  };
  return configs;
}

function fake3DS(device: string | null = 'device-1') {
  const api = {
    publicKey: '',
    settings: null as unknown,
    options: null as unknown,
    generateDevice: vi.fn(async () => device),
    initAuthentication: vi.fn(),
    reset: vi.fn(),
  };
  window.Culqi3DS = api;
  return api;
}

afterEach(() => {
  delete window.CulqiCheckout;
  delete window.Culqi3DS;
  document.head.innerHTML = '';
});

describe('scripts de Culqi', () => {
  it('carga cada script una vez y reintenta si falla', async () => {
    const first = loadScript('https://culqi.test/a.js');
    expect(loadScript('https://culqi.test/a.js')).toBe(first);
    const script = document.head.querySelector('script');
    script?.dispatchEvent(new Event('load'));
    await first;
    const failing = loadScript('https://culqi.test/b.js');
    document.head.querySelectorAll('script')[1]?.dispatchEvent(new Event('error'));
    await expect(failing).rejects.toThrow('No se pudo cargar');
    expect(loadScript('https://culqi.test/b.js')).not.toBe(failing);
  });
});

describe('Culqi Checkout', () => {
  it('devuelve el token y cierra el formulario', async () => {
    const configs = fakeCheckout((instance) => {
      instance.token = { id: 'tkn_test_1' };
    });
    await expect(requestToken(SETTINGS)).resolves.toEqual({ id: 'tkn_test_1' });
    expect(configs[0]).toMatchObject({
      settings: { currency: 'PEN', amount: 5990 },
      options: { paymentMethods: { tarjeta: true, yape: true } },
    });
  });

  it('propaga el mensaje de Culqi o falla si el script no cargó', async () => {
    fakeCheckout((instance) => {
      instance.error = { user_message: 'Tarjeta inválida' };
    });
    await expect(requestToken(SETTINGS)).rejects.toThrow('Tarjeta inválida');
    fakeCheckout(() => undefined);
    await expect(requestToken(SETTINGS)).rejects.toThrow('No pudimos procesar');
    delete window.CulqiCheckout;
    await expect(requestToken(SETTINGS)).rejects.toThrow('Culqi no cargó');
  });
});

describe('Culqi 3DS', () => {
  it('huella del dispositivo opcional', async () => {
    const src = 'https://culqi.test/3ds.js';
    const pending = deviceFingerprint(src, 'pk_test_1');
    document.head.querySelector(`script[src="${src}"]`)?.dispatchEvent(new Event('load'));
    fake3DS();
    await expect(pending).resolves.toBe('device-1');
    fake3DS(null);
    await expect(deviceFingerprint(src, 'pk')).resolves.toBeUndefined();
    delete window.Culqi3DS;
    await expect(deviceFingerprint(src, 'pk')).resolves.toBeUndefined();
    const broken = deviceFingerprint('https://culqi.test/roto.js', 'pk');
    document.head
      .querySelector('script[src="https://culqi.test/roto.js"]')
      ?.dispatchEvent(new Event('error'));
    await expect(broken).resolves.toBeUndefined();
  });

  it('resuelve con los parámetros del mensaje de la misma página', async () => {
    const api = fake3DS();
    const parameters = {
      eci: '05',
      xid: 'x',
      cavv: 'c',
      protocolVersion: '2.1.0',
      directoryServerTransactionId: 'd',
    };
    const pending = authenticate3DS('pk_test_1', 'tkn_test_1', {
      amountCents: 5990,
      email: 'ana@example.com',
    });
    expect(api.reset).toHaveBeenCalled();
    expect(api.initAuthentication).toHaveBeenCalledWith('tkn_test_1');
    expect(api.settings).toMatchObject({
      charge: { totalAmount: 5990, currency: 'PEN' },
      card: { email: 'ana@example.com' },
    });
    window.dispatchEvent(
      new MessageEvent('message', { origin: 'https://otro.test', data: { parameters3DS: { eci: 'falso' } } }),
    );
    window.dispatchEvent(
      new MessageEvent('message', { origin: window.location.origin, data: { otro: true } }),
    );
    window.dispatchEvent(
      new MessageEvent('message', { origin: window.location.origin, data: { parameters3DS: parameters } }),
    );
    await expect(pending).resolves.toEqual(parameters);
  });

  it('rechaza si la autenticación falla o el script no cargó', async () => {
    fake3DS();
    const failed = authenticate3DS('pk', 'tkn', { amountCents: 1, email: 'a@b.pe' });
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        data: { error: 'Rechazado por el banco' },
      }),
    );
    await expect(failed).rejects.toThrow('Rechazado por el banco');
    const other = authenticate3DS('pk', 'tkn', { amountCents: 1, email: 'a@b.pe' });
    window.dispatchEvent(
      new MessageEvent('message', { origin: window.location.origin, data: { error: { code: 1 } } }),
    );
    await expect(other).rejects.toThrow('No se completó');
    delete window.Culqi3DS;
    await expect(authenticate3DS('pk', 'tkn', { amountCents: 1, email: 'a@b.pe' })).rejects.toThrow(
      '3DS no cargó',
    );
  });
});
