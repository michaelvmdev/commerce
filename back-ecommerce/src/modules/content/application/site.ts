import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { UploadFile } from '@commerce/files';
import { DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { ID_GENERATOR } from '../../../shared/application/tokens';
import {
  BANNER_REPOSITORY,
  type BannerRepository,
  MENU_REPOSITORY,
  type MenuRepository,
  STORE_SETTINGS_REPOSITORY,
  type StoreSettingsRepository,
} from '../domain/repositories';
import {
  type BannerInput,
  type BannerProps,
  flattenMenu,
  type MenuItemInput,
  type StoreSettingKey,
  validBanner,
  validStoreSetting,
} from '../domain/site';

const bannerNotFound = () => DomainError.notFound('content.banner_not_found', 'El banner no existe');

// ─── Banners ──────────────────────────────────────────────────────────────────

export class SaveBannerCommand {
  /** Sin `bannerId` crea uno nuevo en borrador. */
  constructor(
    readonly bannerId: string | null,
    readonly input: BannerInput,
  ) {}
}

@CommandHandler(SaveBannerCommand)
export class SaveBannerHandler implements ICommandHandler<
  SaveBannerCommand,
  Result<BannerProps, DomainError>
> {
  constructor(
    @Inject(BANNER_REPOSITORY) private readonly banners: BannerRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: SaveBannerCommand): Promise<Result<BannerProps, DomainError>> {
    const current = cmd.bannerId === null ? null : await this.banners.findById(cmd.bannerId);
    if (cmd.bannerId !== null && current === null) return err(bannerNotFound());
    const banner = validBanner(current?.id ?? this.ids.next(), cmd.input, current?.status ?? 'draft');
    if (!banner.ok) return banner;
    await this.banners.save(banner.value);
    return banner;
  }
}

export class SetBannerStatusCommand {
  constructor(
    readonly bannerId: string,
    readonly status: 'published' | 'hidden',
  ) {}
}

@CommandHandler(SetBannerStatusCommand)
export class SetBannerStatusHandler implements ICommandHandler<
  SetBannerStatusCommand,
  Result<BannerProps, DomainError>
> {
  constructor(@Inject(BANNER_REPOSITORY) private readonly banners: BannerRepository) {}

  async execute(cmd: SetBannerStatusCommand): Promise<Result<BannerProps, DomainError>> {
    const banner = await this.banners.findById(cmd.bannerId);
    if (banner === null) return err(bannerNotFound());
    const next = { ...banner, status: cmd.status };
    await this.banners.save(next);
    return ok(next);
  }
}

export class DeleteBannerCommand {
  constructor(readonly bannerId: string) {}
}

/** Borra el banner (la imagen queda en `files`: puede usarse en otro lado). */
@CommandHandler(DeleteBannerCommand)
export class DeleteBannerHandler implements ICommandHandler<DeleteBannerCommand, Result<void, DomainError>> {
  constructor(@Inject(BANNER_REPOSITORY) private readonly banners: BannerRepository) {}

  async execute(cmd: DeleteBannerCommand): Promise<Result<void, DomainError>> {
    if ((await this.banners.findById(cmd.bannerId)) === null) return err(bannerNotFound());
    await this.banners.delete(cmd.bannerId);
    return ok(undefined);
  }
}

// ─── Menús ────────────────────────────────────────────────────────────────────

export class ReplaceMenuItemsCommand {
  constructor(
    readonly menuCode: string,
    readonly items: readonly MenuItemInput[],
  ) {}
}

/** Reemplaza el árbol completo del menú (los menús son chicos: se editan enteros). */
@CommandHandler(ReplaceMenuItemsCommand)
export class ReplaceMenuItemsHandler implements ICommandHandler<
  ReplaceMenuItemsCommand,
  Result<void, DomainError>
> {
  constructor(
    @Inject(MENU_REPOSITORY) private readonly menus: MenuRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: ReplaceMenuItemsCommand): Promise<Result<void, DomainError>> {
    if (!(await this.menus.exists(cmd.menuCode))) {
      return err(DomainError.notFound('content.menu_not_found', `No existe el menú "${cmd.menuCode}"`));
    }
    const rows = flattenMenu(cmd.items, () => this.ids.next());
    if (!rows.ok) return rows;
    const categoryIds = rows.value.flatMap((r) =>
      r.target?.type === 'category' ? [r.target.categoryId] : [],
    );
    const pageIds = rows.value.flatMap((r) => (r.target?.type === 'page' ? [r.target.pageId] : []));
    const missing = await this.menus.missingTargets(categoryIds, pageIds);
    if (missing.length > 0) {
      return err(
        DomainError.validation('content.menu_target_not_found', 'Hay categorías o páginas que no existen', {
          missing,
        }),
      );
    }
    await this.menus.replaceItems(cmd.menuCode, rows.value);
    return ok(undefined);
  }
}

// ─── Datos de la tienda ───────────────────────────────────────────────────────

export class SaveStoreSettingCommand {
  constructor(
    readonly key: StoreSettingKey,
    readonly value: unknown,
    readonly staffId: string,
  ) {}
}

@CommandHandler(SaveStoreSettingCommand)
export class SaveStoreSettingHandler implements ICommandHandler<
  SaveStoreSettingCommand,
  Result<unknown, DomainError>
> {
  constructor(@Inject(STORE_SETTINGS_REPOSITORY) private readonly settings: StoreSettingsRepository) {}

  async execute(cmd: SaveStoreSettingCommand): Promise<Result<unknown, DomainError>> {
    const value = validStoreSetting(cmd.key, cmd.value);
    if (!value.ok) return value;
    if (cmd.key === 'legal_identity' && (await this.settings.legalIdentitySyncedFromErp())) {
      return err(
        DomainError.conflict(
          'content.legal_identity_synced',
          'La razón social, el RUC y el domicilio fiscal vienen del ERP: cámbialos en sus datos de la empresa',
        ),
      );
    }
    await this.settings.save(cmd.key, value.value, cmd.staffId);
    return value;
  }
}

// ─── Imágenes ─────────────────────────────────────────────────────────────────

export class UploadContentImageCommand {
  constructor(
    readonly upload: {
      readonly originalName: string;
      readonly contentType: string;
      readonly content: Uint8Array;
    },
    readonly staffId: string,
  ) {}
}

/**
 * Sube una imagen pública para banners y páginas; devuelve la URL para usar en ellos. Sin
 * dueño: puede reutilizarse en varios contenidos (no se borra al quitar el banner).
 */
@CommandHandler(UploadContentImageCommand)
export class UploadContentImageHandler implements ICommandHandler<
  UploadContentImageCommand,
  Result<{ fileId: string; url: string }, DomainError>
> {
  constructor(private readonly uploadFile: UploadFile) {}

  async execute(
    cmd: UploadContentImageCommand,
  ): Promise<Result<{ fileId: string; url: string }, DomainError>> {
    if (!cmd.upload.contentType.startsWith('image/')) {
      return err(DomainError.validation('content.not_an_image', 'Solo se aceptan imágenes'));
    }
    const uploaded = await this.uploadFile.execute({
      ...cmd.upload,
      classification: 'public',
      uploadedBy: { type: 'user', id: cmd.staffId },
    });
    if (!uploaded.ok) return uploaded;
    const file = uploaded.value;
    return ok({ fileId: file.id, url: file.url ?? `/api/v1/files/${file.id}` });
  }
}
