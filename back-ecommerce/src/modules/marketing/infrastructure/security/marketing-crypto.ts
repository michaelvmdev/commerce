import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { AppConfig } from '../../../../config/app-config';
import { type MarketingCrypto } from '../../application/ports';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Enlace de baja en un clic: `<id del cliente en base64url>.<HMAC-SHA256>` con una clave derivada
 * de `CUSTOMER_TOKEN_SECRET` (propósito `marketing-unsubscribe`), así no hace falta guardar tokens
 * y el enlace no lleva el correo. No vence: la baja debe funcionar siempre (Ley 29733).
 */
@Injectable()
export class HmacMarketingCrypto implements MarketingCrypto {
  private readonly key: Buffer | null;

  constructor(config: AppConfig) {
    const secret = config.customerAuth.tokenSecret;
    this.key = secret === null ? null : createHmac('sha256', secret).update('marketing-unsubscribe').digest();
  }

  digest(seed: string): Uint8Array {
    return createHash('sha256').update(seed).digest();
  }

  unsubscribeToken(customerId: string): string | null {
    if (this.key === null) return null;
    const id = Buffer.from(customerId.replace(/-/g, ''), 'hex').toString('base64url');
    return `${id}.${this.sign(customerId)}`;
  }

  verifyUnsubscribe(token: string): string | null {
    if (this.key === null) return null;
    const [encoded, signature, extra] = token.split('.');
    if (encoded === undefined || signature === undefined || extra !== undefined) return null;
    const hex = Buffer.from(encoded, 'base64url').toString('hex');
    if (hex.length !== 32) return null;
    const customerId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    if (!UUID.test(customerId)) return null;
    const expected = Buffer.from(this.sign(customerId));
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, expected) ? customerId : null;
  }

  private sign(customerId: string): string {
    return createHmac('sha256', this.key!).update(`unsubscribe:${customerId}`).digest('base64url');
  }
}
