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
  /** Dirección de respuesta (`Reply-To`): los tickets de soporte reciben así las respuestas. */
  readonly replyTo?: string;
  /**
   * Cabeceras extra. En marketing: `List-Unsubscribe` y `List-Unsubscribe-Post` (baja en un
   * clic, RFC 8058; Gmail y Yahoo la exigen para envíos masivos).
   */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface EmailReceipt {
  /** Id del mensaje en el proveedor (Resend `id`): enlaza los webhooks de entrega y rebote. */
  readonly messageId: string | null;
}

/**
 * Envío de correo (adaptadores: Mailpit en local, Resend en Vercel). Lanza si el proveedor
 * rechaza el envío; quien llama decide si eso hace fallar la operación. Los módulos de negocio
 * no lo usan directamente: envían por el puerto `Notifier` (plantillas, registro e idempotencia).
 */
export interface EmailSender {
  /** Nombre del proveedor que queda en el registro de envíos. */
  readonly provider: string;
  send(message: EmailMessage): Promise<EmailReceipt>;
}

export const EMAIL_SENDER = Symbol('EmailSender');
