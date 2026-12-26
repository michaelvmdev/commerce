import { DomainError, err, ok, type Result } from '@commerce/kernel';

/** Caja de una tienda física (doc 19 §2): pertenece a un almacén y guarda el efectivo que quedó. */
export interface PosRegisterProps {
  readonly id: string;
  /** Mayúsculas y dígitos, inmutable (`MIR01`). */
  readonly code: string;
  readonly name: string;
  readonly warehouseId: string;
  /** Lista de precios propia; null = la `DEFAULT`. */
  readonly priceListId: string | null;
  readonly isActive: boolean;
  /** Efectivo que quedó en el cajón al cerrar el último turno. */
  readonly cashOnHandCents: number;
  readonly version: number;
}

export interface RegisterSettings {
  readonly name: string;
  readonly warehouseId: string;
  readonly priceListId: string | null;
  readonly isActive: boolean;
}

const CODE = /^[A-Z0-9]{2,10}$/;

const invalid = (message: string, field: string) =>
  err(DomainError.validation('pos.invalid_register', message, { field }));

function checkSettings(settings: RegisterSettings): Result<RegisterSettings, DomainError> {
  const name = settings.name.trim();
  if (name.length < 2 || name.length > 120) return invalid('El nombre tiene de 2 a 120 caracteres', 'name');
  return ok({
    name,
    warehouseId: settings.warehouseId,
    priceListId: settings.priceListId,
    isActive: settings.isActive,
  });
}

export class PosRegister {
  private constructor(private props: PosRegisterProps) {}

  static create(input: { id: string; code: string } & RegisterSettings): Result<PosRegister, DomainError> {
    const code = input.code.trim().toUpperCase();
    if (!CODE.test(code)) return invalid('El código tiene de 2 a 10 letras mayúsculas o dígitos', 'code');
    const settings = checkSettings(input);
    if (!settings.ok) return settings;
    return ok(new PosRegister({ id: input.id, code, ...settings.value, cashOnHandCents: 0, version: 0 }));
  }

  static restore(props: PosRegisterProps): PosRegister {
    return new PosRegister(props);
  }

  get id(): string {
    return this.props.id;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): PosRegisterProps {
    return this.props;
  }

  update(settings: RegisterSettings): Result<void, DomainError> {
    const checked = checkSettings(settings);
    if (!checked.ok) return checked;
    this.props = { ...this.props, ...checked.value, version: this.props.version + 1 };
    return ok(undefined);
  }
}
