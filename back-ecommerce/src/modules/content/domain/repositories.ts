import { type LegalDocument } from './legal-document';
import { type Page } from './page';
import { type BannerProps, type MenuItemProps, type StoreSettingKey, type StoreSettings } from './site';

export interface LegalDocumentRepository {
  findByCode(code: string): Promise<LegalDocument | null>;
  /** Inserta el documento nuevo; `false` si el código ya existe. */
  create(document: LegalDocument): Promise<boolean>;
  /**
   * Aplica los cambios pendientes (`pullChanges`). Si otro usuario creó o publicó una versión
   * al mismo tiempo, lanza `ConcurrencyConflictError` (las publicadas son inmutables en la BD).
   */
  save(document: LegalDocument): Promise<void>;
}

export interface PageRepository {
  findById(id: string): Promise<Page | null>;
  slugTaken(slug: string, exceptId?: string): Promise<boolean>;
  /** Alta o edición con concurrencia optimista (`version`); guarda la redirección del slug. */
  save(page: Page): Promise<void>;
}

export interface BannerRepository {
  findById(id: string): Promise<BannerProps | null>;
  save(banner: BannerProps): Promise<void>;
  delete(id: string): Promise<void>;
}

export interface MenuRepository {
  exists(code: string): Promise<boolean>;
  /** Ids que no existen entre los dados (destinos de los ítems). */
  missingTargets(categoryIds: readonly string[], pageIds: readonly string[]): Promise<string[]>;
  /** Reemplaza todos los ítems del menú en una transacción. */
  replaceItems(code: string, items: readonly MenuItemProps[]): Promise<void>;
}

export interface StoreSettingsRepository {
  save<K extends StoreSettingKey>(key: K, value: StoreSettings[K], staffId: string): Promise<void>;
  /** true si la identidad legal ya llegó del ERP (`CompanyProfileChanged`): deja de editarse aquí. */
  legalIdentitySyncedFromErp(): Promise<boolean>;
}

export const LEGAL_DOCUMENT_REPOSITORY = Symbol('LegalDocumentRepository');
export const PAGE_REPOSITORY = Symbol('PageRepository');
export const BANNER_REPOSITORY = Symbol('BannerRepository');
export const MENU_REPOSITORY = Symbol('MenuRepository');
export const STORE_SETTINGS_REPOSITORY = Symbol('StoreSettingsRepository');
