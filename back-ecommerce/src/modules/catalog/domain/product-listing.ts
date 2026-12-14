import { AggregateRoot, type DomainEvent, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ErpItemStatus, type PublicationStatus } from './erp-catalog-sync';

/**
 * Ficha comercial de un producto en la tienda (doc 01 §1, doc 17 §3.5). La crea la proyección
 * del ERP en `draft`; merchandising completa la presentación y la publica. El ERP sigue siendo
 * dueño de SKU, variantes, precio y estado: aquí solo se leen para decidir si se puede publicar.
 */

export const LISTING_LIMITS = {
  title: 200,
  subtitle: 200,
  description: 20_000,
  seoTitle: 200,
  seoDescription: 320,
  warrantyTerms: 2_000,
  maxWarrantyMonths: 120,
  slug: 220,
  tag: 40,
  maxTags: 30,
  maxSecondaryCategories: 10,
  maxMedia: 30,
  altText: 200,
} as const;

/** Slug de URL: minúsculas, números y guiones simples ("polo-nino-algodon"). */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface ListingVariant {
  readonly id: string;
  readonly erpStatus: ErpItemStatus;
  readonly isSellable: boolean;
  /** Tiene precio en la lista por defecto. */
  readonly hasPrice: boolean;
}

export interface ListingMedia {
  readonly id: string;
  readonly fileId: string | null;
  readonly url: string;
  readonly altText: string;
  /** Imagen específica de una variante (p. ej. el color rojo); null = de todo el producto. */
  readonly variantId: string | null;
  readonly position: number;
}

export interface ProductListingProps {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly subtitle: string | null;
  readonly description: string | null;
  readonly brandId: string | null;
  readonly primaryCategoryId: string | null;
  readonly secondaryCategoryIds: readonly string[];
  readonly tags: readonly string[];
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
  readonly warrantyMonths: number | null;
  readonly warrantyTerms: string | null;
  readonly publicationStatus: PublicationStatus;
  readonly publishedAt: Date | null;
  readonly erpStatus: ErpItemStatus;
  readonly isSellable: boolean;
  readonly variants: readonly ListingVariant[];
  readonly media: readonly ListingMedia[];
  readonly version: number;
}

export interface ListingDetailsPatch {
  readonly title?: string;
  readonly slug?: string;
  readonly subtitle?: string | null;
  readonly description?: string | null;
  readonly brandId?: string | null;
  readonly tags?: readonly string[];
  readonly seoTitle?: string | null;
  readonly seoDescription?: string | null;
  readonly warrantyMonths?: number | null;
  readonly warrantyTerms?: string | null;
}

export interface NewListingMedia {
  readonly id: string;
  readonly fileId: string | null;
  readonly url: string;
  readonly altText: string;
  readonly variantId: string | null;
}

/** Condiciones mínimas para publicar (doc 17 §3.5). */
export type PublishRequirement = 'sellable_in_erp' | 'price' | 'image' | 'description' | 'primary_category';

export interface ListingEvent extends DomainEvent {
  readonly eventType: 'ListingChanged' | 'ListingPublished' | 'ListingHidden';
}

export class ProductListing extends AggregateRoot {
  private readonly redirects: string[] = [];

  private constructor(private props: ProductListingProps) {
    super(props.id);
  }

  static restore(props: ProductListingProps): ProductListing {
    return new ProductListing(props);
  }

  get version(): number {
    return this.props.version;
  }

  get slug(): string {
    return this.props.slug;
  }

  get publicationStatus(): PublicationStatus {
    return this.props.publicationStatus;
  }

  get primaryCategoryId(): string | null {
    return this.props.primaryCategoryId;
  }

  /** Slugs anteriores a conservar como redirección 301 (solo si la ficha llegó a publicarse). */
  get slugRedirects(): readonly string[] {
    return this.redirects;
  }

  findMedia(mediaId: string): ListingMedia | undefined {
    return this.props.media.find((media) => media.id === mediaId);
  }

  snapshot(): ProductListingProps {
    return this.props;
  }

  /**
   * Qué falta para publicar. `primaryCategoryPublished` lo informa la aplicación (la categoría
   * es otro agregado): una categoría oculta no sirve de categoría principal.
   */
  missingRequirements(primaryCategoryPublished: boolean): PublishRequirement[] {
    const { erpStatus, isSellable, variants } = this.props;
    const missing: PublishRequirement[] = [];
    if (erpStatus !== 'active' || !isSellable) missing.push('sellable_in_erp');
    const sellable = variants.filter((variant) => variant.erpStatus === 'active' && variant.isSellable);
    if (!sellable.some((variant) => variant.hasPrice)) missing.push('price');
    missing.push(...this.listingGaps(this.props));
    if (this.props.primaryCategoryId !== null && !primaryCategoryPublished) missing.push('primary_category');
    return missing;
  }

  updateDetails(patch: ListingDetailsPatch, now: Date): Result<void, DomainError> {
    const next = { ...this.props };
    const text = (
      field: 'subtitle' | 'description' | 'seoTitle' | 'seoDescription' | 'warrantyTerms',
      max: number,
    ): Result<void, DomainError> => {
      const value = patch[field];
      if (value === undefined) return ok(undefined);
      const normalized = value === null ? null : value.trim() || null;
      if (normalized !== null && normalized.length > max) {
        return err(
          DomainError.validation(
            'catalog.text_too_long',
            `El campo ${field} admite hasta ${max} caracteres`,
            {
              field,
              max,
            },
          ),
        );
      }
      (next as { -readonly [K in typeof field]: string | null })[field] = normalized;
      return ok(undefined);
    };

    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if (title.length === 0 || title.length > LISTING_LIMITS.title) {
        return err(
          DomainError.validation(
            'catalog.invalid_title',
            `El título es obligatorio (hasta ${LISTING_LIMITS.title})`,
          ),
        );
      }
      next.title = title;
    }
    for (const [field, max] of [
      ['subtitle', LISTING_LIMITS.subtitle],
      ['description', LISTING_LIMITS.description],
      ['seoTitle', LISTING_LIMITS.seoTitle],
      ['seoDescription', LISTING_LIMITS.seoDescription],
      ['warrantyTerms', LISTING_LIMITS.warrantyTerms],
    ] as const) {
      const result = text(field, max);
      if (!result.ok) return result;
    }
    if (patch.slug !== undefined) {
      const slug = patch.slug.trim();
      if (slug.length > LISTING_LIMITS.slug || !SLUG_PATTERN.test(slug)) {
        return err(
          DomainError.validation(
            'catalog.invalid_slug',
            'El slug solo admite minúsculas, números y guiones simples (ej. "polo-nino-algodon")',
            { slug },
          ),
        );
      }
      next.slug = slug;
    }
    if (patch.brandId !== undefined) next.brandId = patch.brandId;
    if (patch.tags !== undefined) {
      const tags = [...new Set(patch.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))];
      if (tags.length > LISTING_LIMITS.maxTags || tags.some((tag) => tag.length > LISTING_LIMITS.tag)) {
        return err(
          DomainError.validation(
            'catalog.invalid_tags',
            `Hasta ${LISTING_LIMITS.maxTags} etiquetas de ${LISTING_LIMITS.tag} caracteres como máximo`,
          ),
        );
      }
      next.tags = tags;
    }
    if (patch.warrantyMonths !== undefined) {
      const months = patch.warrantyMonths;
      if (
        months !== null &&
        (!Number.isInteger(months) || months < 0 || months > LISTING_LIMITS.maxWarrantyMonths)
      ) {
        return err(
          DomainError.validation(
            'catalog.invalid_warranty',
            `La garantía va de 0 a ${LISTING_LIMITS.maxWarrantyMonths} meses`,
          ),
        );
      }
      next.warrantyMonths = months;
    }

    const previousSlug = this.props.slug;
    const applied = this.apply(next, now);
    // Si la ficha llegó a publicarse, el slug anterior queda como redirección 301 (SEO).
    if (applied.ok && previousSlug !== next.slug && this.props.publishedAt !== null) {
      this.redirects.push(previousSlug);
    }
    return applied;
  }

  setCategories(
    primaryId: string | null,
    secondaryIds: readonly string[],
    now: Date,
  ): Result<void, DomainError> {
    const secondary = [...new Set(secondaryIds)].filter((id) => id !== primaryId);
    if (secondary.length > LISTING_LIMITS.maxSecondaryCategories) {
      return err(
        DomainError.validation(
          'catalog.too_many_categories',
          `Hasta ${LISTING_LIMITS.maxSecondaryCategories} categorías secundarias`,
        ),
      );
    }
    if (primaryId === null && secondary.length > 0) {
      return err(
        DomainError.validation(
          'catalog.primary_category_required',
          'Elige la categoría principal antes de agregar secundarias',
        ),
      );
    }
    return this.apply({ ...this.props, primaryCategoryId: primaryId, secondaryCategoryIds: secondary }, now);
  }

  addMedia(input: NewListingMedia, now: Date): Result<void, DomainError> {
    if (this.props.media.length >= LISTING_LIMITS.maxMedia) {
      return err(
        DomainError.businessRule(
          'catalog.too_many_media',
          `Una ficha admite hasta ${LISTING_LIMITS.maxMedia} imágenes`,
        ),
      );
    }
    const altText = this.validAltText(input.altText);
    if (!altText.ok) return altText;
    const variant = this.validVariant(input.variantId);
    if (!variant.ok) return variant;
    const media: ListingMedia = { ...input, altText: altText.value, position: this.props.media.length };
    return this.apply({ ...this.props, media: [...this.props.media, media] }, now);
  }

  updateMedia(
    mediaId: string,
    patch: { readonly altText?: string; readonly variantId?: string | null },
    now: Date,
  ): Result<void, DomainError> {
    const current = this.findMedia(mediaId);
    if (current === undefined) return err(this.mediaNotFound(mediaId));
    let updated = current;
    if (patch.altText !== undefined) {
      const altText = this.validAltText(patch.altText);
      if (!altText.ok) return altText;
      updated = { ...updated, altText: altText.value };
    }
    if (patch.variantId !== undefined) {
      const variant = this.validVariant(patch.variantId);
      if (!variant.ok) return variant;
      updated = { ...updated, variantId: patch.variantId };
    }
    const media = this.props.media.map((item) => (item.id === mediaId ? updated : item));
    return this.apply({ ...this.props, media }, now);
  }

  /** Devuelve la imagen quitada (la aplicación borra su archivo). */
  removeMedia(mediaId: string, now: Date): Result<ListingMedia, DomainError> {
    const removed = this.findMedia(mediaId);
    if (removed === undefined) return err(this.mediaNotFound(mediaId));
    const media = this.props.media
      .filter((item) => item.id !== mediaId)
      .map((item, position) => ({ ...item, position }));
    const applied = this.apply({ ...this.props, media }, now);
    return applied.ok ? ok(removed) : applied;
  }

  /** Nuevo orden: la primera es la imagen principal. Debe incluir todas, sin repetir. */
  reorderMedia(mediaIds: readonly string[], now: Date): Result<void, DomainError> {
    const current = new Set(this.props.media.map((media) => media.id));
    if (
      mediaIds.length !== current.size ||
      new Set(mediaIds).size !== current.size ||
      !mediaIds.every((id) => current.has(id))
    ) {
      return err(
        DomainError.validation(
          'catalog.invalid_media_order',
          'El orden debe incluir todas las imágenes una sola vez',
        ),
      );
    }
    const byId = new Map(this.props.media.map((media) => [media.id, media]));
    const media = mediaIds.map((id, position) => ({ ...byId.get(id)!, position }));
    return this.apply({ ...this.props, media }, now);
  }

  publish(now: Date, primaryCategoryPublished: boolean): Result<void, DomainError> {
    if (this.props.publicationStatus === 'published') return ok(undefined);
    if (this.props.publicationStatus === 'archived') {
      return err(DomainError.businessRule('catalog.listing_archived', 'La ficha está archivada'));
    }
    const missing = this.missingRequirements(primaryCategoryPublished);
    if (missing.length > 0) {
      return err(
        DomainError.businessRule(
          'catalog.publish_requirements',
          'La ficha no cumple las condiciones para publicarse',
          {
            missing,
          },
        ),
      );
    }
    this.props = {
      ...this.props,
      publicationStatus: 'published',
      publishedAt: this.props.publishedAt ?? now,
    };
    this.record({
      eventType: 'ListingPublished',
      aggregateId: this.id,
      occurredAt: now,
    } satisfies ListingEvent);
    return ok(undefined);
  }

  hide(now: Date): Result<void, DomainError> {
    if (this.props.publicationStatus === 'hidden') return ok(undefined);
    if (this.props.publicationStatus !== 'published') {
      return err(
        DomainError.businessRule('catalog.not_published', 'Solo se puede ocultar una ficha publicada'),
      );
    }
    this.props = { ...this.props, publicationStatus: 'hidden' };
    this.record({ eventType: 'ListingHidden', aggregateId: this.id, occurredAt: now } satisfies ListingEvent);
    return ok(undefined);
  }

  /**
   * Aplica un cambio de la ficha. Una ficha publicada no puede quedar incompleta (sin imagen,
   * descripción o categoría): primero hay que ocultarla.
   */
  private apply(next: ProductListingProps, now: Date): Result<void, DomainError> {
    // Sin cambios reales no hay evento (ni versión nueva al guardar).
    if (JSON.stringify(next) === JSON.stringify(this.props)) return ok(undefined);
    if (this.props.publicationStatus === 'published') {
      const gaps = this.listingGaps(next);
      if (gaps.length > 0) {
        return err(
          DomainError.businessRule(
            'catalog.published_listing_incomplete',
            'Una ficha publicada no puede quedar incompleta; ocúltala antes de quitar esto',
            { missing: gaps },
          ),
        );
      }
    }
    this.props = next;
    this.record({
      eventType: 'ListingChanged',
      aggregateId: this.id,
      occurredAt: now,
    } satisfies ListingEvent);
    return ok(undefined);
  }

  private listingGaps(props: ProductListingProps): PublishRequirement[] {
    const gaps: PublishRequirement[] = [];
    if (props.media.length === 0) gaps.push('image');
    if ((props.description ?? '').trim().length === 0) gaps.push('description');
    if (props.primaryCategoryId === null) gaps.push('primary_category');
    return gaps;
  }

  private validAltText(value: string): Result<string, DomainError> {
    const altText = value.trim();
    if (altText.length === 0 || altText.length > LISTING_LIMITS.altText) {
      return err(
        DomainError.validation(
          'catalog.invalid_alt_text',
          `Describe la imagen (texto alternativo obligatorio, hasta ${LISTING_LIMITS.altText} caracteres)`,
        ),
      );
    }
    return ok(altText);
  }

  private validVariant(variantId: string | null): Result<void, DomainError> {
    if (variantId !== null && !this.props.variants.some((variant) => variant.id === variantId)) {
      return err(
        DomainError.validation('catalog.variant_not_in_product', 'La variante no pertenece a este producto', {
          variantId,
        }),
      );
    }
    return ok(undefined);
  }

  private mediaNotFound(mediaId: string): DomainError {
    return DomainError.notFound('catalog.media_not_found', 'La imagen no existe en esta ficha', { mediaId });
  }
}
