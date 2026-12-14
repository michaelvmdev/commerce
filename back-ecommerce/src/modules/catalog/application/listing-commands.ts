import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { DeleteFile, type StoredFileProps, UploadFile } from '@commerce/files';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { type ListingDetailsPatch, type ProductListing } from '../domain/product-listing';
import {
  PRODUCT_LISTING_REPOSITORY,
  type ProductListingRepository,
  TAXONOMY_REPOSITORY,
  type TaxonomyRepository,
} from '../domain/repositories';

/** Resultado de toda edición: la versión nueva para el siguiente cambio del front. */
export interface ListingRef {
  readonly id: string;
  readonly version: number;
}

/** URL de una imagen: la del almacenamiento (Vercel Blob) o el endpoint público de archivos. */
export function publicFileUrl(file: Pick<StoredFileProps, 'id' | 'url'>): string {
  return file.url ?? `/api/v1/files/${file.id}`;
}

/** Cargar con la versión esperada, validar referencias y guardar. */
abstract class ListingCommandSupport {
  constructor(
    protected readonly listings: ProductListingRepository,
    protected readonly taxonomy: TaxonomyRepository,
    protected readonly clock: Clock,
  ) {}

  protected async load(
    productId: string,
    expectedVersion: number,
  ): Promise<Result<ProductListing, DomainError>> {
    const listing = await this.listings.findById(productId);
    if (listing === null) {
      return err(
        DomainError.notFound('catalog.product_not_found', 'El producto no existe en la tienda', {
          productId,
        }),
      );
    }
    if (listing.version !== expectedVersion) {
      return err(
        DomainError.conflict('catalog.version_mismatch', 'La ficha cambió desde que la abriste; recárgala', {
          expectedVersion,
          currentVersion: listing.version,
        }),
      );
    }
    return ok(listing);
  }

  /** Guarda solo si hubo cambios. */
  protected async persist(listing: ProductListing): Promise<ListingRef> {
    const changed = listing.pullDomainEvents().length > 0;
    if (!changed) return { id: listing.id, version: listing.version };
    await this.listings.save(listing);
    return { id: listing.id, version: listing.version + 1 };
  }

  protected async primaryCategoryPublished(listing: ProductListing): Promise<boolean> {
    const id = listing.primaryCategoryId;
    if (id === null) return false;
    return (await this.taxonomy.findCategory(id))?.status === 'published';
  }
}

// ─── Datos de la ficha ───────────────────────────────────────────────────────

export class UpdateListingCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
    readonly patch: ListingDetailsPatch,
  ) {}
}

@CommandHandler(UpdateListingCommand)
export class UpdateListingHandler
  extends ListingCommandSupport
  implements ICommandHandler<UpdateListingCommand, Result<ListingRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute({
    productId,
    expectedVersion,
    patch,
  }: UpdateListingCommand): Promise<Result<ListingRef, DomainError>> {
    const loaded = await this.load(productId, expectedVersion);
    if (!loaded.ok) return loaded;
    const listing = loaded.value;
    if (patch.brandId && !(await this.taxonomy.brandExists(patch.brandId))) {
      return err(
        DomainError.validation('catalog.unknown_brand', 'La marca no existe', { brandId: patch.brandId }),
      );
    }
    const updated = listing.updateDetails(patch, this.clock.now());
    if (!updated.ok) return updated;
    if (patch.slug !== undefined && (await this.listings.slugTaken(listing.slug, listing.id))) {
      return err(
        DomainError.conflict('catalog.slug_taken', 'Otro producto ya usa ese slug', { slug: listing.slug }),
      );
    }
    return ok(await this.persist(listing));
  }
}

export class SetListingCategoriesCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
    readonly primaryCategoryId: string | null,
    readonly secondaryCategoryIds: readonly string[],
  ) {}
}

@CommandHandler(SetListingCategoriesCommand)
export class SetListingCategoriesHandler
  extends ListingCommandSupport
  implements ICommandHandler<SetListingCategoriesCommand, Result<ListingRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute(command: SetListingCategoriesCommand): Promise<Result<ListingRef, DomainError>> {
    const loaded = await this.load(command.productId, command.expectedVersion);
    if (!loaded.ok) return loaded;
    const ids = [
      ...(command.primaryCategoryId === null ? [] : [command.primaryCategoryId]),
      ...command.secondaryCategoryIds,
    ];
    const missing = await this.taxonomy.missingCategories([...new Set(ids)]);
    if (missing.length > 0) {
      return err(
        DomainError.validation('catalog.unknown_category', 'Hay categorías que no existen', {
          categoryIds: missing,
        }),
      );
    }
    const updated = loaded.value.setCategories(
      command.primaryCategoryId,
      command.secondaryCategoryIds,
      this.clock.now(),
    );
    if (!updated.ok) return updated;
    return ok(await this.persist(loaded.value));
  }
}

// ─── Publicación ─────────────────────────────────────────────────────────────

export class PublishListingCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
  ) {}
}

@CommandHandler(PublishListingCommand)
export class PublishListingHandler
  extends ListingCommandSupport
  implements ICommandHandler<PublishListingCommand, Result<ListingRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute({
    productId,
    expectedVersion,
  }: PublishListingCommand): Promise<Result<ListingRef, DomainError>> {
    const loaded = await this.load(productId, expectedVersion);
    if (!loaded.ok) return loaded;
    const published = loaded.value.publish(
      this.clock.now(),
      await this.primaryCategoryPublished(loaded.value),
    );
    if (!published.ok) return published;
    return ok(await this.persist(loaded.value));
  }
}

export class HideListingCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
  ) {}
}

@CommandHandler(HideListingCommand)
export class HideListingHandler
  extends ListingCommandSupport
  implements ICommandHandler<HideListingCommand, Result<ListingRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute({
    productId,
    expectedVersion,
  }: HideListingCommand): Promise<Result<ListingRef, DomainError>> {
    const loaded = await this.load(productId, expectedVersion);
    if (!loaded.ok) return loaded;
    const hidden = loaded.value.hide(this.clock.now());
    if (!hidden.ok) return hidden;
    return ok(await this.persist(loaded.value));
  }
}

// ─── Imágenes ────────────────────────────────────────────────────────────────

export interface MediaUpload {
  readonly originalName: string;
  readonly contentType: string;
  readonly content: Uint8Array;
}

export interface MediaRef extends ListingRef {
  readonly mediaId: string;
  readonly url: string;
}

export class AddListingMediaCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
    readonly upload: MediaUpload,
    readonly altText: string,
    readonly variantId: string | null,
    readonly actorId: string,
  ) {}
}

@CommandHandler(AddListingMediaCommand)
export class AddListingMediaHandler
  extends ListingCommandSupport
  implements ICommandHandler<AddListingMediaCommand, Result<MediaRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly uploadFile: UploadFile,
    private readonly deleteFile: DeleteFile,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute(command: AddListingMediaCommand): Promise<Result<MediaRef, DomainError>> {
    const loaded = await this.load(command.productId, command.expectedVersion);
    if (!loaded.ok) return loaded;
    const listing = loaded.value;

    const uploaded = await this.uploadFile.execute({
      ...command.upload,
      classification: 'public',
      owner: { type: 'product', id: listing.id },
      uploadedBy: { type: 'user', id: command.actorId },
    });
    if (!uploaded.ok) return uploaded;
    const file = uploaded.value;

    const media = {
      id: this.ids.next(),
      fileId: file.id,
      url: publicFileUrl(file),
      altText: command.altText,
    };
    // Compensación: si la ficha no acepta la imagen o no se puede guardar, no dejar el archivo huérfano.
    const added = listing.addMedia({ ...media, variantId: command.variantId }, this.clock.now());
    if (!added.ok) {
      await this.deleteFile.execute(file.id);
      return added;
    }
    try {
      const ref = await this.persist(listing);
      return ok({ ...ref, mediaId: media.id, url: media.url });
    } catch (error) {
      await this.deleteFile.execute(file.id);
      throw error;
    }
  }
}

export class UpdateListingMediaCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
    readonly mediaId: string,
    readonly patch: { readonly altText?: string; readonly variantId?: string | null },
  ) {}
}

@CommandHandler(UpdateListingMediaCommand)
export class UpdateListingMediaHandler
  extends ListingCommandSupport
  implements ICommandHandler<UpdateListingMediaCommand, Result<ListingRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute(command: UpdateListingMediaCommand): Promise<Result<ListingRef, DomainError>> {
    const loaded = await this.load(command.productId, command.expectedVersion);
    if (!loaded.ok) return loaded;
    const updated = loaded.value.updateMedia(command.mediaId, command.patch, this.clock.now());
    if (!updated.ok) return updated;
    return ok(await this.persist(loaded.value));
  }
}

export class ReorderListingMediaCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
    readonly mediaIds: readonly string[],
  ) {}
}

@CommandHandler(ReorderListingMediaCommand)
export class ReorderListingMediaHandler
  extends ListingCommandSupport
  implements ICommandHandler<ReorderListingMediaCommand, Result<ListingRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute(command: ReorderListingMediaCommand): Promise<Result<ListingRef, DomainError>> {
    const loaded = await this.load(command.productId, command.expectedVersion);
    if (!loaded.ok) return loaded;
    const reordered = loaded.value.reorderMedia(command.mediaIds, this.clock.now());
    if (!reordered.ok) return reordered;
    return ok(await this.persist(loaded.value));
  }
}

export class RemoveListingMediaCommand {
  constructor(
    readonly productId: string,
    readonly expectedVersion: number,
    readonly mediaId: string,
  ) {}
}

@CommandHandler(RemoveListingMediaCommand)
export class RemoveListingMediaHandler
  extends ListingCommandSupport
  implements ICommandHandler<RemoveListingMediaCommand, Result<ListingRef, DomainError>>
{
  constructor(
    @Inject(PRODUCT_LISTING_REPOSITORY) listings: ProductListingRepository,
    @Inject(TAXONOMY_REPOSITORY) taxonomy: TaxonomyRepository,
    @Inject(CLOCK) clock: Clock,
    private readonly deleteFile: DeleteFile,
  ) {
    super(listings, taxonomy, clock);
  }

  async execute(command: RemoveListingMediaCommand): Promise<Result<ListingRef, DomainError>> {
    const loaded = await this.load(command.productId, command.expectedVersion);
    if (!loaded.ok) return loaded;
    const removed = loaded.value.removeMedia(command.mediaId, this.clock.now());
    if (!removed.ok) return removed;
    const ref = await this.persist(loaded.value);
    // El archivo se borra (soft delete) después de guardar la ficha: nunca queda una imagen rota.
    if (removed.value.fileId !== null) await this.deleteFile.execute(removed.value.fileId);
    return ok(ref);
  }
}
