/**
 * Comando (CommandBus) para un correo recibido por el buzón de la tienda: `notifications` lo
 * despacha desde el webhook de Resend (`email.received`) y lo atiende `support` (doc 21 §4).
 * El webhook solo trae metadatos; quien lo atiende pide el cuerpo al proveedor.
 */
export class ReceiveInboundEmailCommand {
  constructor(
    readonly provider: 'resend',
    readonly providerEmailId: string,
  ) {}
}

export type InboundEmailOutcome =
  'attached' | 'created' | 'ignored' | 'rejected' | 'duplicate' | 'not_found' | 'disabled';
