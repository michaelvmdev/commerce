import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Courier o transportista (doc 05 §6.5). Hoy solo **manual**: código, nombre y la plantilla del
 * enlace de seguimiento (`https://…{tracking}…`), con la que el despacho arma la URL que ve el
 * cliente. La integración por API llegará con el puerto `ShippingProvider`.
 */

export const TRACKING_PLACEHOLDER = '{tracking}';
const CODE = /^[A-Z0-9][A-Z0-9_-]{1,39}$/;
const LIMITS = { name: 120, template: 500 } as const;

export interface CarrierProps {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly trackingUrlTemplate: string | null;
  readonly isActive: boolean;
}

export interface CarrierChanges {
  readonly name: string;
  readonly trackingUrlTemplate: string | null;
  readonly isActive: boolean;
}

export class Carrier {
  private constructor(private props: CarrierProps) {}

  static restore(props: CarrierProps): Carrier {
    return new Carrier(props);
  }

  static create(input: {
    id: string;
    code: string;
    name: string;
    trackingUrlTemplate: string | null;
  }): Result<Carrier, DomainError> {
    const code = input.code.trim().toUpperCase();
    if (!CODE.test(code)) {
      return err(
        DomainError.validation(
          'sales.invalid_carrier_code',
          'El código del courier va en mayúsculas: letras, números, guion o guion bajo (2 a 40)',
        ),
      );
    }
    const fields = validate({
      name: input.name,
      trackingUrlTemplate: input.trackingUrlTemplate,
      isActive: true,
    });
    if (!fields.ok) return fields;
    return ok(new Carrier({ id: input.id, code, ...fields.value }));
  }

  get id(): string {
    return this.props.id;
  }

  get isActive(): boolean {
    return this.props.isActive;
  }

  snapshot(): CarrierProps {
    return this.props;
  }

  /** true si cambió algo. El código no se cambia (lo usan los despachos y el e-commerce). */
  update(changes: CarrierChanges): Result<boolean, DomainError> {
    const fields = validate(changes);
    if (!fields.ok) return fields;
    const next = { ...this.props, ...fields.value };
    const changed =
      next.name !== this.props.name ||
      next.trackingUrlTemplate !== this.props.trackingUrlTemplate ||
      next.isActive !== this.props.isActive;
    this.props = next;
    return ok(changed);
  }

  /** Enlace de seguimiento para una guía; null sin guía o sin plantilla. */
  trackingUrl(trackingNumber: string | null): string | null {
    const template = this.props.trackingUrlTemplate;
    if (template === null || trackingNumber === null) return null;
    return template.replaceAll(TRACKING_PLACEHOLDER, encodeURIComponent(trackingNumber));
  }
}

function validate(changes: CarrierChanges): Result<CarrierChanges, DomainError> {
  const name = changes.name.trim();
  if (name.length === 0 || name.length > LIMITS.name) {
    return err(
      DomainError.validation('sales.invalid_carrier_name', 'Indica el nombre del courier (máx. 120)'),
    );
  }
  const template = changes.trackingUrlTemplate?.trim() ?? '';
  if (template.length > 0 && !isTrackingTemplate(template)) {
    return err(
      DomainError.validation(
        'sales.invalid_tracking_template',
        `El enlace de seguimiento debe ser https e incluir ${TRACKING_PLACEHOLDER}`,
      ),
    );
  }
  return ok({ name, trackingUrlTemplate: template.length > 0 ? template : null, isActive: changes.isActive });
}

function isTrackingTemplate(template: string): boolean {
  if (template.length > LIMITS.template || !template.includes(TRACKING_PLACEHOLDER)) return false;
  try {
    return new URL(template.replaceAll(TRACKING_PLACEHOLDER, 'X')).protocol === 'https:';
  } catch {
    return false;
  }
}
