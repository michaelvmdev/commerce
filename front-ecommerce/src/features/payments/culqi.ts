'use client';

/**
 * Culqi Checkout (tokeniza la tarjeta o Yape en el navegador: los datos nunca pasan por nuestros
 * servidores) y Culqi 3DS (autenticación del titular cuando el cargo la pide).
 */
export interface CulqiToken {
  readonly id: string;
  readonly email?: string;
}

export interface CulqiInstance {
  culqi: () => void;
  open(): void;
  close(): void;
  token?: CulqiToken;
  error?: { readonly user_message?: string; readonly merchant_message?: string };
}

export interface Culqi3DSApi {
  publicKey: string;
  settings: unknown;
  options: unknown;
  generateDevice(): Promise<string | null>;
  initAuthentication(tokenId: string): void;
  reset(): void;
}

export interface ThreeDsParameters {
  readonly eci: string;
  readonly xid: string;
  readonly cavv: string;
  readonly protocolVersion: string;
  readonly directoryServerTransactionId: string;
}

declare global {
  interface Window {
    CulqiCheckout?: new (publicKey: string, config: unknown) => CulqiInstance;
    Culqi3DS?: Culqi3DSApi;
  }
}

const loading = new Map<string, Promise<void>>();

export function loadScript(src: string): Promise<void> {
  let promise = loading.get(src);
  if (promise === undefined) {
    promise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        loading.delete(src);
        reject(new Error(`No se pudo cargar ${src}`));
      };
      document.head.appendChild(script);
    });
    loading.set(src, promise);
  }
  return promise;
}

export interface CheckoutSettings {
  readonly publicKey: string;
  readonly title: string;
  readonly amountCents: number;
  readonly orderNumber: number;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
}

/** Abre Culqi Checkout y resuelve con el token (o null si el cliente lo cierra). */
export function requestToken(settings: CheckoutSettings): Promise<CulqiToken> {
  const Checkout = window.CulqiCheckout;
  if (Checkout === undefined) return Promise.reject(new Error('Culqi no cargó'));
  const culqi = new Checkout(settings.publicKey, {
    settings: { title: settings.title, currency: 'PEN', amount: settings.amountCents },
    client: { email: settings.email, firstName: settings.firstName, lastName: settings.lastName },
    options: {
      lang: 'auto',
      installments: true,
      modal: true,
      paymentMethods: { tarjeta: true, yape: true },
      paymentMethodsSort: ['tarjeta', 'yape'],
    },
    appearance: { menuType: 'sidebar' },
  });
  return new Promise((resolve, reject) => {
    culqi.culqi = () => {
      if (culqi.token?.id) {
        const token = culqi.token;
        culqi.close();
        resolve(token);
      } else {
        reject(new Error(culqi.error?.user_message ?? 'No pudimos procesar los datos de pago.'));
      }
    };
    culqi.open();
  });
}

/** Huella del dispositivo para el antifraude de Culqi (opcional: si falla, se paga sin ella). */
export async function deviceFingerprint(src: string, publicKey: string): Promise<string | undefined> {
  try {
    await loadScript(src);
    const api = window.Culqi3DS;
    if (api === undefined) return undefined;
    api.publicKey = publicKey;
    return (await api.generateDevice()) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Corre el reto 3DS y resuelve con los parámetros para reintentar el cargo. */
export function authenticate3DS(
  publicKey: string,
  tokenId: string,
  charge: { amountCents: number; email: string },
): Promise<ThreeDsParameters> {
  const api = window.Culqi3DS;
  if (api === undefined) return Promise.reject(new Error('Culqi 3DS no cargó'));
  api.reset();
  api.publicKey = publicKey;
  api.settings = {
    charge: { totalAmount: charge.amountCents, returnUrl: window.location.href, currency: 'PEN' },
    card: { email: charge.email },
  };
  api.options = { showModal: true, showLoading: true, showIcon: true, closeModalAction: () => undefined };
  return new Promise((resolve, reject) => {
    const listener = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { parameters3DS?: ThreeDsParameters; error?: unknown } | null;
      if (data?.parameters3DS) {
        window.removeEventListener('message', listener);
        resolve(data.parameters3DS);
      } else if (data?.error) {
        window.removeEventListener('message', listener);
        reject(
          new Error(
            typeof data.error === 'string' ? data.error : 'No se completó la verificación de la tarjeta.',
          ),
        );
      }
    };
    window.addEventListener('message', listener);
    api.initAuthentication(tokenId);
  });
}
