/**
 * Políticas de la tienda que vienen del ERP (`SettingsChanged`, copia en `synced_parameters`;
 * doc 17 §3.6). Si la copia no tiene la clave, rige el valor por defecto.
 */
export interface StorePolicies {
  /** Días para devolver desde la entrega, según lo vigente en la fecha de compra (lo que el cliente aceptó). */
  returnWindowDays(purchasedAt: Date): Promise<number>;
  /** Minutos para pagar un pedido antes de que venza, según lo vigente al crearlo. */
  paymentWindowMinutes(at: Date): Promise<number>;
}

export const DEFAULT_STORE_POLICIES = { returnWindowDays: 30, paymentWindowMinutes: 30 } as const;

export const STORE_POLICIES = Symbol('StorePolicies');

/** Fila de `synced_parameters` con la última foto de la empresa (`CompanyProfileChanged`). */
export const SYNCED_COMPANY_PROFILE_KEY = 'company_profile';
