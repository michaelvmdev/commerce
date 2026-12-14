import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { slugify } from './erp-catalog-sync';
import { SLUG_PATTERN } from './product-listing';

/**
 * Categorías de navegación (árbol con ruta materializada `ropa/hombre/polos`, doc 01 §3)
 * y marcas de la tienda.
 */

/** Profundidad máxima: 0 = raíz … 3 = cuarto nivel (Ropa › Hombre › Polos › Manga corta). */
export const MAX_CATEGORY_DEPTH = 3;
const MAX_NAME = 120;
const MAX_CATEGORY_SLUG = 140;

export type CategoryStatus = 'published' | 'hidden';

export interface CategoryProps {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly slug: string;
  readonly path: string;
  readonly depth: number;
  readonly sortOrder: number;
  readonly description: string | null;
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
  readonly status: CategoryStatus;
}

export interface ParentCategory {
  readonly id: string;
  readonly path: string;
  readonly depth: number;
}

export interface NewCategoryInput {
  readonly id: string;
  readonly name: string;
  readonly slug?: string;
  readonly parent: ParentCategory | null;
  readonly sortOrder?: number;
  readonly description?: string | null;
  readonly seoTitle?: string | null;
  readonly seoDescription?: string | null;
}

export interface CategoryPatch {
  readonly name?: string;
  readonly sortOrder?: number;
  readonly description?: string | null;
  readonly seoTitle?: string | null;
  readonly seoDescription?: string | null;
  readonly status?: CategoryStatus;
}

export function newCategory(input: NewCategoryInput): Result<CategoryProps, DomainError> {
  const name = validName(input.name, 'catalog.invalid_category_name');
  if (!name.ok) return name;
  const slug = validSlug(input.slug ?? slugify(name.value), MAX_CATEGORY_SLUG);
  if (!slug.ok) return slug;
  const depth = input.parent === null ? 0 : input.parent.depth + 1;
  if (depth > MAX_CATEGORY_DEPTH) {
    return err(
      DomainError.validation(
        'catalog.category_too_deep',
        `Las categorías admiten hasta ${MAX_CATEGORY_DEPTH + 1} niveles`,
      ),
    );
  }
  const texts = validTexts(input);
  if (!texts.ok) return texts;
  return ok({
    id: input.id,
    parentId: input.parent?.id ?? null,
    name: name.value,
    slug: slug.value,
    path: input.parent === null ? slug.value : `${input.parent.path}/${slug.value}`,
    depth,
    sortOrder: input.sortOrder ?? 0,
    description: texts.value.description ?? null,
    seoTitle: texts.value.seoTitle ?? null,
    seoDescription: texts.value.seoDescription ?? null,
    status: 'published',
  });
}

/** Slug y padre no cambian aquí (moverlos reescribe rutas y URLs: pendiente). */
export function updateCategory(
  current: CategoryProps,
  patch: CategoryPatch,
): Result<CategoryProps, DomainError> {
  let next = current;
  if (patch.name !== undefined) {
    const name = validName(patch.name, 'catalog.invalid_category_name');
    if (!name.ok) return name;
    next = { ...next, name: name.value };
  }
  const texts = validTexts(patch);
  if (!texts.ok) return texts;
  return ok({
    ...next,
    ...texts.value,
    ...(patch.sortOrder === undefined ? {} : { sortOrder: patch.sortOrder }),
    ...(patch.status === undefined ? {} : { status: patch.status }),
  });
}

export interface BrandProps {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export function newBrand(input: {
  id: string;
  name: string;
  slug?: string;
}): Result<BrandProps, DomainError> {
  const name = validName(input.name, 'catalog.invalid_brand_name');
  if (!name.ok) return name;
  const slug = validSlug(input.slug ?? slugify(name.value), MAX_CATEGORY_SLUG);
  if (!slug.ok) return slug;
  return ok({ id: input.id, name: name.value, slug: slug.value });
}

function validName(value: string, code: string): Result<string, DomainError> {
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_NAME) {
    return err(DomainError.validation(code, `El nombre es obligatorio (hasta ${MAX_NAME} caracteres)`));
  }
  return ok(name);
}

function validSlug(value: string, max: number): Result<string, DomainError> {
  const slug = value.trim();
  if (slug.length > max || !SLUG_PATTERN.test(slug)) {
    return err(
      DomainError.validation(
        'catalog.invalid_slug',
        'El slug solo admite minúsculas, números y guiones simples',
        {
          slug,
        },
      ),
    );
  }
  return ok(slug);
}

type SeoTexts = Pick<CategoryPatch, 'description' | 'seoTitle' | 'seoDescription'>;

function validTexts(input: SeoTexts): Result<SeoTexts, DomainError> {
  const limits = { description: 5_000, seoTitle: 200, seoDescription: 320 } as const;
  const out: { -readonly [K in keyof SeoTexts]: string | null } = {};
  for (const field of ['description', 'seoTitle', 'seoDescription'] as const) {
    const value = input[field];
    if (value === undefined) continue;
    const normalized = value === null ? null : value.trim() || null;
    if (normalized !== null && normalized.length > limits[field]) {
      return err(
        DomainError.validation(
          'catalog.text_too_long',
          `El campo ${field} admite hasta ${limits[field]} caracteres`,
          {
            field,
            max: limits[field],
          },
        ),
      );
    }
    out[field] = normalized;
  }
  return ok(out);
}
