import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Clock } from '@commerce/kernel';
import { CLOCK } from '../../../shared/application/tokens';
import { type Customer } from '../domain/customer';
import { GUEST_ORDER_LINKER, type GuestOrderLinker } from './ports';

/**
 * Vincula a la cuenta los pedidos de invitado con su correo **verificado** (doc 08 §1): al
 * verificar el correo, al restablecer la contraseña (que lo da por verificado) y en cada login,
 * así también entran los pedidos que el cliente hizo después sin iniciar sesión. Nunca lanza: si
 * falla, el login o la verificación siguen y se vuelve a intentar en el próximo login.
 */
@Injectable()
export class GuestOrderLinking {
  private readonly logger = new Logger(GuestOrderLinking.name);

  constructor(
    @Inject(GUEST_ORDER_LINKER) private readonly linker: GuestOrderLinker,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async link(customer: Customer): Promise<void> {
    if (!customer.isEmailVerified) return;
    try {
      const linked = await this.linker.link(customer.id, customer.email, this.clock.now());
      if (linked > 0) {
        this.logger.log({ customerId: customer.id, linked }, 'Pedidos de invitado vinculados a la cuenta');
      }
    } catch (error) {
      this.logger.warn(
        { err: error, customerId: customer.id },
        'No se vincularon los pedidos de invitado: se reintenta en el próximo login',
      );
    }
  }
}
