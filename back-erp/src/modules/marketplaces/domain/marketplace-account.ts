import { DomainError, err, ok, type Result } from '@commerce/kernel';

/** Adaptadores previstos (doc 18 §2). Solo `fake` tiene adaptador por ahora. */
export const MARKETPLACE_PROVIDERS = ['fake', 'mercadolibre', 'falabella', 'ripley'] as const;
export type MarketplaceProvider = (typeof MARKETPLACE_PROVIDERS)[number];

/** Códigos que ya usan otras referencias o proveedores de cobro. */
export const RESERVED_ACCOUNT_CODES = [
  'WEB',
  'VD',
  'MKT',
  'POS',
  'CULQI',
  'NIUBIZ',
  'IZIPAY',
  'YAPE',
  'PLIN',
] as const;

export const ACCOUNT_LIMITS = { maxBuffer: 1_000_000, maxSettlementDays: 120 } as const;

export interface AccountSettings {
  readonly name: string;
  readonly isActive: boolean;
  /** Unidades por SKU que no se publican. */
  readonly stockBufferUnits: number;
  /** Lista de precios propia (null: la `DEFAULT`). */
  readonly priceListId: string | null;
  readonly settlementDays: number;
}

export interface MarketplaceAccountProps extends AccountSettings {
  readonly id: string;
  readonly code: string;
  readonly provider: MarketplaceProvider;
  readonly orderCursor: string | null;
  readonly lastOrderSyncAt: Date | null;
  readonly lastOfferSyncAt: Date | null;
  readonly version: number;
}

const invalid = (field: string, message: string) =>
  err(DomainError.validation('marketplaces.invalid_account', message, { field }));

export const isMarketplaceProvider = (value: string): value is MarketplaceProvider =>
  (MARKETPLACE_PROVIDERS as readonly string[]).includes(value);

function checkSettings(input: AccountSettings): Result<AccountSettings, DomainError> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120)
    return invalid('name', 'El nombre debe tener de 2 a 120 caracteres');
  if (
    !Number.isInteger(input.stockBufferUnits) ||
    input.stockBufferUnits < 0 ||
    input.stockBufferUnits > ACCOUNT_LIMITS.maxBuffer
  ) {
    return invalid('stockBufferUnits', 'El colchón de stock debe ser un entero de 0 a 1 000 000');
  }
  if (
    !Number.isInteger(input.settlementDays) ||
    input.settlementDays < 0 ||
    input.settlementDays > ACCOUNT_LIMITS.maxSettlementDays
  ) {
    return invalid('settlementDays', 'El plazo de liquidación debe ser un entero de 0 a 120 días');
  }
  return ok({ ...input, name });
}

/**
 * Cuenta de vendedor en un marketplace (doc 18 §3). El código es corto, en mayúsculas e inmutable:
 * arma la referencia de sus pedidos (`FAL:<id>`) y, en minúsculas, el proveedor de su cuenta por
 * cobrar. Las credenciales nunca se guardan aquí (variables `MARKETPLACE_<CÓDIGO>_…`).
 */
export class MarketplaceAccount {
  private constructor(private props: MarketplaceAccountProps) {}

  static restore(props: MarketplaceAccountProps): MarketplaceAccount {
    return new MarketplaceAccount(props);
  }

  static create(
    input: AccountSettings & { id: string; code: string; provider: string },
  ): Result<MarketplaceAccount, DomainError> {
    const code = input.code.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(code)) {
      return invalid('code', 'El código debe tener de 2 a 6 letras o dígitos y empezar con una letra');
    }
    if ((RESERVED_ACCOUNT_CODES as readonly string[]).includes(code)) {
      return invalid('code', `El código ${code} está reservado`);
    }
    if (!isMarketplaceProvider(input.provider)) {
      return invalid('provider', `Proveedor desconocido; usa ${MARKETPLACE_PROVIDERS.join(', ')}`);
    }
    const settings = checkSettings(input);
    if (!settings.ok) return settings;
    return ok(
      new MarketplaceAccount({
        ...settings.value,
        id: input.id,
        code,
        provider: input.provider,
        orderCursor: null,
        lastOrderSyncAt: null,
        lastOfferSyncAt: null,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }

  get code(): string {
    return this.props.code;
  }

  get version(): number {
    return this.props.version;
  }

  /** Proveedor de su cuenta por cobrar y de sus liquidaciones (`receivables`). */
  get receivableProvider(): string {
    return this.props.code.toLowerCase();
  }

  snapshot(): MarketplaceAccountProps {
    return this.props;
  }

  update(input: AccountSettings): Result<void, DomainError> {
    const settings = checkSettings(input);
    if (!settings.ok) return settings;
    this.props = { ...this.props, ...settings.value, version: this.props.version + 1 };
    return ok(undefined);
  }
}
