/** Correo transaccional ya armado (texto plano + HTML). */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  /**
   * Clave para que el proveedor no envíe dos veces el mismo correo si se reintenta
   * (Resend: cabecera `Idempotency-Key`, 24 h).
   */
  readonly idempotencyKey?: string;
}

export interface EmailReceipt {
  /** Id del mensaje en el proveedor (Resend `id`): enlaza los webhooks de entrega y rebote. */
  readonly messageId: string | null;
}

/**
 * Envío de correo al personal (adaptadores: Mailpit en local, Resend en Vercel; los mismos que la
 * tienda). Lanza si el proveedor rechaza el envío; quien llama registra el fallo y reintenta.
 */
export interface EmailSender {
  /** Nombre del proveedor que queda en el registro de envíos. */
  readonly provider: string;
  send(message: EmailMessage): Promise<EmailReceipt>;
}

export const EMAIL_SENDER = Symbol('EmailSender');
