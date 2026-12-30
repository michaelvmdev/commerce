import { Inject, Injectable } from '@nestjs/common';

import { formatSoles } from '../../../shared/application/formatting';
import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { type ReturnItemProps, type ReturnRequest, type ReturnRequestProps } from '../domain/return-request';

const itemTitle = (item: ReturnItemProps) =>
  item.variantTitle === null ? item.productTitle : `${item.productTitle} (${item.variantTitle})`;

/**
 * Correos de la devolución (doc 09): constancia al pedirla (`return_requested`, dice si ya quedó
 * aprobada), aprobación por el personal (`return_approved`), resultado de la inspección con el
 * monto a reembolsar (`return_inspected`) y rechazo, antes o después de la inspección
 * (`return_rejected`). El reembolso lo avisa `payments` (`refund_completed`).
 */
export interface ReturnNotificationSettings {
  readonly storefrontUrl: string;
  /** Enlace firmado del pedido de un invitado (ver `OrderAccessLinks` en `orders`). */
  readonly guestOrderToken?: (orderId: string) => string | null;
}

export const RETURN_NOTIFICATION_SETTINGS = Symbol('ReturnNotificationSettings');

@Injectable()
export class ReturnNotifications {
  constructor(
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(RETURN_NOTIFICATION_SETTINGS) private readonly settings: ReturnNotificationSettings,
  ) {}

  async requested(request: ReturnRequest): Promise<void> {
    const s = request.snapshot();
    await this.send(s, 'return_requested', {
      approved: s.status === 'approved',
      reasonName: s.reason.name,
      items: s.items.map((item) => ({
        title: itemTitle(item),
        quantity: item.quantity,
      })),
      estimatedRefund: formatSoles(s.estimatedRefundCents),
    });
  }

  async approved(request: ReturnRequest): Promise<void> {
    const s = request.snapshot();
    await this.send(s, 'return_approved', { estimatedRefund: formatSoles(s.estimatedRefundCents) });
  }

  /**
   * El ERP revisó los productos y se aceptó algo: cuánto se reembolsará y, si no se aceptó todo,
   * qué quedó fuera y por qué.
   */
  async inspected(request: ReturnRequest): Promise<void> {
    const s = request.snapshot();
    const rejected = s.items.filter((item) => item.accepted === false);
    await this.send(s, 'return_inspected', {
      approvedRefund: formatSoles(s.approvedRefundCents ?? 0),
      partial: rejected.length > 0,
      rejectedItems: rejected.map((item) => ({
        title: itemTitle(item),
        quantity: item.quantity,
        notes: item.inspectionNotes,
      })),
    });
  }

  async rejected(request: ReturnRequest): Promise<void> {
    const s = request.snapshot();
    const afterInspection = s.status === 'rejected_after_inspection';
    await this.send(s, 'return_rejected', {
      afterInspection,
      reason: afterInspection
        ? s.items
            .map((item) => item.inspectionNotes)
            .filter((note): note is string => note !== null)
            .join(' ') || null
        : s.rejectionReason,
    });
  }

  private async send(
    s: ReturnRequestProps,
    template: string,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.notifier.notify({
      template,
      to: s.email,
      customerId: s.customerId,
      idempotencyKey: `${template}:${s.id}`,
      source: { type: template.replace('_', '.'), id: s.id },
      variables: {
        customerName: s.customerName,
        returnNumber: `#${s.number}`,
        orderNumber: `#${s.orderNumber}`,
        returnsUrl: this.orderUrl(s),
        ...variables,
      },
    });
  }

  /** Enlace al pedido: en la cuenta del cliente o, para un invitado, con su enlace firmado. */
  private orderUrl(s: ReturnRequestProps): string | null {
    const base = this.settings.storefrontUrl.endsWith('/')
      ? this.settings.storefrontUrl
      : `${this.settings.storefrontUrl}/`;
    if (s.customerId !== null) return new URL(`cuenta/pedidos/${s.orderId}`, base).toString();
    const token = this.settings.guestOrderToken?.(s.orderId) ?? null;
    if (token === null) return null;
    const url = new URL(`pedido/${s.orderId}`, base);
    url.searchParams.set('acceso', token);
    return url.toString();
  }
}
