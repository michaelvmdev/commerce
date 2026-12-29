import { ApiError } from '@/lib/api/problem';
import { culqiScripts } from '@/lib/server/env';
import { publicGet } from '@/lib/server/shop';
import { type PaymentSettingsResponseDto } from '@/generated/store/model';

export interface PaymentSetup {
  readonly enabled: boolean;
  readonly publicKey: string | null;
  readonly checkoutScript: string;
  readonly threeDsScript: string;
}

/** Llave pública de Culqi y URLs de sus scripts; sin llaves la tienda muestra que no puede cobrar. */
export async function paymentSetup(): Promise<PaymentSetup> {
  const scripts = culqiScripts();
  try {
    const config = await publicGet<PaymentSettingsResponseDto>('/store/payments/config', {
      revalidate: 300,
      tags: ['content'],
    });
    return {
      enabled: config.enabled && config.publicKey !== null,
      publicKey: config.publicKey,
      checkoutScript: scripts.checkout,
      threeDsScript: scripts.threeDs,
    };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      enabled: false,
      publicKey: null,
      checkoutScript: scripts.checkout,
      threeDsScript: scripts.threeDs,
    };
  }
}
