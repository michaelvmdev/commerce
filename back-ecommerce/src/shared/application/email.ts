/** Correo transaccional ya armado (texto plano + HTML). */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/**
 * Envío de correo (adaptadores: Mailpit en local, Resend en Vercel). Lanza si el proveedor
 * rechaza el envío; quien llama decide si eso hace fallar la operación.
 */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export const EMAIL_SENDER = Symbol('EmailSender');
