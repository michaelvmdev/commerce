import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { AppConfig } from '../../../config/app-config';
import { type OrderAccessLinks } from '../application/ports';

const TOKEN = /^[0-9a-f]{40}$/;

/**
 * Enlace firmado del pedido de un invitado: HMAC-SHA256 del id del pedido con una clave derivada
 * de `CUSTOMER_TOKEN_SECRET` (igual que los enlaces de soporte), truncado a 160 bits. No vence:
 * deja de servir cuando el pedido pasa a una cuenta (salvo para esa cuenta) o si cambia el secreto.
 */
@Injectable()
export class HmacOrderAccessLinks implements OrderAccessLinks {
  private readonly key: Buffer | null;

  constructor(config: AppConfig) {
    const secret = config.customerAuth.tokenSecret;
    this.key = secret === null ? null : createHmac('sha256', secret).update('order-access-links').digest();
  }

  get enabled(): boolean {
    return this.key !== null;
  }

  token(orderId: string): string | null {
    return this.key === null ? null : this.sign(orderId);
  }

  verify(orderId: string, token: string): boolean {
    if (this.key === null || !TOKEN.test(token)) return false;
    const expected = Buffer.from(this.sign(orderId));
    const given = Buffer.from(token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private sign(orderId: string): string {
    return createHmac('sha256', this.key!).update(`access:${orderId}`).digest('hex').slice(0, 40);
  }
}
