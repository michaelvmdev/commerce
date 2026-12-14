import { AggregateRoot, DomainError, err, ok, type DomainEvent, type Result } from '@commerce/kernel';
import { Barcode, Sku } from './identifiers';

/** Tipos soportados por ahora (doc 01 §4). Kits, digitales y gift cards llegan con su lógica. */
export const SUPPORTED_PRODUCT_KINDS = ['simple', 'variant'] as const;
export type ProductKind = (typeof SUPPORTED_PRODUCT_KINDS)[number];
export type ItemStatus = 'active' | 'inactive' | 'archived';
export type TaxCategory = 'gravado' | 'exonerado' | 'inafecto';

/** Código de afectación del IGV (catálogo SUNAT 07) para operaciones onerosas. */
export const IGV_AFFECTATION_CODE: Readonly<Record<TaxCategory, string>> = {
  gravado: '10',
  exonerado: '20',
  inafecto: '30',
};

export const DEFAULT_UOM_CODE = 'NIU';
const MAX_OPTIONS = 3;
const MAX_VARIANTS = 100;

export interface VariantData {
  readonly id: string;
  readonly sku: string;
  name: string;
  /** Un valor por opción del producto: `{ "Color": "Rojo", "Talla": "M" }`. Vacío en simples. */
  readonly optionValues: Readonly<Record<string, string>>;
  barcode: string | null;
  readonly baseUomCode: string;
  taxCategory: TaxCategory;
  isSellable: boolean;
  weightGrams: number | null;
  status: ItemStatus;
}

export interface NewVariantInput {
  id: string;
  sku: string;
  name?: string | null;
  optionValues?: Record<string, string>;
  barcode?: string | null;
  baseUomCode?: string;
  taxCategory?: TaxCategory;
  isSellable?: boolean;
  weightGrams?: number | null;
}

export interface VariantPatch {
  name?: string;
  barcode?: string | null;
  taxCategory?: TaxCategory;
  isSellable?: boolean;
  weightGrams?: number | null;
}

export interface ProductDetailsPatch {
  name?: string;
  description?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
}

export interface ProductProps {
  name: string;
  kind: ProductKind;
  description: string | null;
  categoryId: string | null;
  brandId: string | null;
  status: ItemStatus;
  variants: VariantData[];
  createdAt: Date;
  updatedAt: Date;
  /** Concurrencia optimista: versión guardada en BD (el repositorio la incrementa). */
  version: number;
}

export class ProductCreated implements DomainEvent {
  readonly eventType = 'ProductCreated';
  constructor(
    readonly aggregateId: string,
    readonly occurredAt: Date,
  ) {}
}

export class ProductChanged implements DomainEvent {
  readonly eventType = 'ProductChanged';
  constructor(
    readonly aggregateId: string,
    readonly occurredAt: Date,
  ) {}
}

/**
 * Maestro de producto (doc 01 §1): la ficha con sus variantes (SKU). El ERP es la fuente de
 * verdad; cada cambio se publica al e-commerce (`ProductCreated` / `ProductUpdated`).
 *
 * Invariantes: SKU válido, único en el producto e inmutable; un producto simple tiene una sola
 * variante sin opciones; en uno con variantes todas usan las mismas opciones y ninguna
 * combinación se repite; siempre queda al menos una variante no archivada; archivado es final.
 */
export class Product extends AggregateRoot {
  /** Un solo `ProductChanged` por operación guardada, aunque cambien varios campos. */
  private hasPendingChange = false;

  private constructor(
    id: string,
    private props: ProductProps,
    private readonly isNewAggregate: boolean,
  ) {
    super(id);
  }

  static create(input: {
    id: string;
    name: string;
    kind: string;
    description?: string | null;
    categoryId?: string | null;
    brandId?: string | null;
    variants: readonly NewVariantInput[];
    now: Date;
  }): Result<Product, DomainError> {
    if (!(SUPPORTED_PRODUCT_KINDS as readonly string[]).includes(input.kind)) {
      return err(
        DomainError.businessRule(
          'products.unsupported_kind',
          'Por ahora solo se admiten productos simples o con variantes',
          {
            kind: input.kind,
            supported: [...SUPPORTED_PRODUCT_KINDS],
          },
        ),
      );
    }
    const kind = input.kind as ProductKind;
    const name = normalizeName(input.name);
    if (!name.ok) return name;
    if (input.variants.length === 0) {
      return err(
        DomainError.validation('products.no_variants', 'El producto necesita al menos una variante (SKU)'),
      );
    }
    if (kind === 'simple' && input.variants.length > 1) {
      return err(
        DomainError.validation(
          'products.simple_single_variant',
          'Un producto simple tiene exactamente una variante',
        ),
      );
    }

    const product = new Product(
      input.id,
      {
        name: name.value,
        kind,
        description: normalizeDescription(input.description),
        categoryId: input.categoryId ?? null,
        brandId: input.brandId ?? null,
        status: 'active',
        variants: [],
        createdAt: input.now,
        updatedAt: input.now,
        version: 0,
      },
      true,
    );
    for (const variant of input.variants) {
      const added = product.appendVariant(variant);
      if (!added.ok) return added;
    }
    product.record(new ProductCreated(product.id, input.now));
    return ok(product);
  }

  static restore(id: string, props: ProductProps): Product {
    return new Product(id, { ...props, variants: props.variants.map((variant) => ({ ...variant })) }, false);
  }

  get name(): string {
    return this.props.name;
  }

  get kind(): ProductKind {
    return this.props.kind;
  }

  get status(): ItemStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  /** Versión que tendrá tras guardarse: 0 al crearse, +1 en cada actualización. */
  get nextVersion(): number {
    return this.isNewAggregate ? 0 : this.props.version + 1;
  }

  get isNew(): boolean {
    return this.isNewAggregate;
  }

  get variants(): readonly Readonly<VariantData>[] {
    return this.props.variants;
  }

  /** Opciones (ejes de variación) del producto, tomadas de sus variantes. */
  get optionNames(): string[] {
    return Object.keys(this.props.variants[0]?.optionValues ?? {});
  }

  findVariant(variantId: string): Readonly<VariantData> | undefined {
    return this.props.variants.find((variant) => variant.id === variantId);
  }

  snapshot(): Readonly<ProductProps> {
    return { ...this.props, variants: this.props.variants.map((variant) => ({ ...variant })) };
  }

  updateDetails(patch: ProductDetailsPatch, now: Date): Result<void, DomainError> {
    const editable = this.ensureEditable();
    if (!editable.ok) return editable;
    let name = this.props.name;
    if (patch.name !== undefined) {
      const normalized = normalizeName(patch.name);
      if (!normalized.ok) return normalized;
      name = normalized.value;
    }
    const next = {
      name,
      description:
        patch.description === undefined ? this.props.description : normalizeDescription(patch.description),
      categoryId: patch.categoryId === undefined ? this.props.categoryId : patch.categoryId,
      brandId: patch.brandId === undefined ? this.props.brandId : patch.brandId,
    };
    const changed =
      next.name !== this.props.name ||
      next.description !== this.props.description ||
      next.categoryId !== this.props.categoryId ||
      next.brandId !== this.props.brandId;
    if (changed) {
      Object.assign(this.props, next);
      this.touch(now);
    }
    return ok(undefined);
  }

  addVariant(input: NewVariantInput, now: Date): Result<Readonly<VariantData>, DomainError> {
    const editable = this.ensureEditable();
    if (!editable.ok) return editable;
    if (this.props.kind === 'simple') {
      return err(
        DomainError.businessRule(
          'products.simple_single_variant',
          'Un producto simple tiene exactamente una variante; créalo como producto con variantes',
        ),
      );
    }
    const added = this.appendVariant(input);
    if (!added.ok) return added;
    this.touch(now);
    return added;
  }

  updateVariant(variantId: string, patch: VariantPatch, now: Date): Result<void, DomainError> {
    const editable = this.ensureEditable();
    if (!editable.ok) return editable;
    const variant = this.props.variants.find((candidate) => candidate.id === variantId);
    if (!variant) return err(variantNotFound(variantId));

    const next = { ...variant };
    if (patch.name !== undefined) {
      const name = normalizeName(patch.name);
      if (!name.ok) return name;
      next.name = name.value;
    }
    if (patch.barcode !== undefined) {
      const barcode = parseBarcode(patch.barcode);
      if (!barcode.ok) return barcode;
      next.barcode = barcode.value;
    }
    if (patch.weightGrams !== undefined) {
      const weight = validateWeight(patch.weightGrams);
      if (!weight.ok) return weight;
      next.weightGrams = weight.value;
    }
    if (patch.taxCategory !== undefined) next.taxCategory = patch.taxCategory;
    if (patch.isSellable !== undefined) next.isSellable = patch.isSellable;

    const changed = (Object.keys(next) as (keyof VariantData)[]).some((key) => next[key] !== variant[key]);
    if (changed) {
      Object.assign(variant, next);
      this.touch(now);
    }
    return ok(undefined);
  }

  /** `archived` es final: los pedidos históricos siguen referenciando el producto (doc 01 §1). */
  changeStatus(status: ItemStatus, now: Date): Result<void, DomainError> {
    const editable = this.ensureEditable();
    if (!editable.ok) return editable;
    if (status === this.props.status) return ok(undefined);
    this.props.status = status;
    if (status === 'archived') {
      for (const variant of this.props.variants) variant.status = 'archived';
    }
    this.touch(now);
    return ok(undefined);
  }

  changeVariantStatus(variantId: string, status: ItemStatus, now: Date): Result<void, DomainError> {
    const editable = this.ensureEditable();
    if (!editable.ok) return editable;
    const variant = this.props.variants.find((candidate) => candidate.id === variantId);
    if (!variant) return err(variantNotFound(variantId));
    if (variant.status === status) return ok(undefined);
    if (variant.status === 'archived') {
      return err(
        DomainError.businessRule(
          'products.variant_archived',
          'Una variante archivada no se puede reactivar; crea otro SKU',
          {
            variantId,
          },
        ),
      );
    }
    if (status === 'archived') {
      const remaining = this.props.variants.filter((candidate) => candidate.status !== 'archived');
      if (remaining.length === 1) {
        return err(
          DomainError.businessRule(
            'products.last_variant',
            'No se puede archivar la última variante; archiva el producto completo',
            { variantId },
          ),
        );
      }
    }
    variant.status = status;
    this.touch(now);
    return ok(undefined);
  }

  private appendVariant(input: NewVariantInput): Result<Readonly<VariantData>, DomainError> {
    if (this.props.variants.length >= MAX_VARIANTS) {
      return err(
        DomainError.businessRule(
          'products.too_many_variants',
          `Un producto admite hasta ${MAX_VARIANTS} variantes`,
        ),
      );
    }
    const sku = Sku.of(input.sku);
    if (!sku.ok) return sku;
    if (this.props.variants.some((variant) => variant.sku === sku.value.value)) {
      return err(
        DomainError.conflict('products.duplicate_sku', 'El SKU está repetido en el producto', {
          sku: sku.value.value,
        }),
      );
    }
    const options = this.validateOptions(input.optionValues ?? {});
    if (!options.ok) return options;
    const barcode = parseBarcode(input.barcode ?? null);
    if (!barcode.ok) return barcode;
    const weight = validateWeight(input.weightGrams ?? null);
    if (!weight.ok) return weight;
    const name = normalizeName(input.name ?? defaultVariantName(this.props.name, options.value));
    if (!name.ok) return name;

    const variant: VariantData = {
      id: input.id,
      sku: sku.value.value,
      name: name.value,
      optionValues: options.value,
      barcode: barcode.value,
      baseUomCode: input.baseUomCode ?? DEFAULT_UOM_CODE,
      taxCategory: input.taxCategory ?? 'gravado',
      isSellable: input.isSellable ?? true,
      weightGrams: weight.value,
      status: 'active',
    };
    this.props.variants.push(variant);
    return ok(variant);
  }

  private validateOptions(raw: Record<string, string>): Result<Record<string, string>, DomainError> {
    // Llega de la API como JSON: se valida el tipo aunque TypeScript diga que son textos.
    if (Object.values(raw).some((value: unknown) => typeof value !== 'string')) {
      return err(
        DomainError.validation('products.invalid_options', 'Los valores de las opciones deben ser textos'),
      );
    }
    const entries = Object.entries(raw).map(([key, value]) => [key.trim(), value.trim()] as const);
    if (this.props.kind === 'simple') {
      if (entries.length > 0) {
        return err(
          DomainError.validation('products.simple_without_options', 'Un producto simple no tiene opciones'),
        );
      }
      return ok({});
    }
    if (entries.length === 0 || entries.length > MAX_OPTIONS) {
      return err(
        DomainError.validation(
          'products.invalid_options',
          `Cada variante necesita entre 1 y ${MAX_OPTIONS} opciones (por ejemplo Color y Talla)`,
        ),
      );
    }
    if (
      entries.some(
        ([key, value]) => key.length === 0 || key.length > 40 || value.length === 0 || value.length > 60,
      )
    ) {
      return err(
        DomainError.validation(
          'products.invalid_options',
          'Nombres de opción de 1 a 40 caracteres y valores de 1 a 60',
        ),
      );
    }
    const expected = this.optionNames;
    if (
      expected.length > 0 &&
      !sameKeys(
        expected,
        entries.map(([key]) => key),
      )
    ) {
      return err(
        DomainError.validation(
          'products.option_mismatch',
          'Todas las variantes deben usar las mismas opciones',
          {
            expected,
          },
        ),
      );
    }
    // Conserva el nombre de opción ya usado ("Color", no "color") para que el catálogo sea uniforme.
    const optionValues = Object.fromEntries(
      entries.map(([key, value]) => [
        expected.find((name) => name.toLowerCase() === key.toLowerCase()) ?? key,
        value,
      ]),
    );
    if (new Set(Object.keys(optionValues).map((key) => key.toLowerCase())).size !== entries.length) {
      return err(
        DomainError.validation(
          'products.invalid_options',
          'Las opciones de una variante no pueden repetirse',
        ),
      );
    }
    const combination = optionKey(optionValues);
    if (this.props.variants.some((variant) => optionKey(variant.optionValues) === combination)) {
      return err(
        DomainError.conflict('products.duplicate_combination', 'Ya existe una variante con esa combinación', {
          optionValues,
        }),
      );
    }
    return ok(optionValues);
  }

  private ensureEditable(): Result<void, DomainError> {
    if (this.props.status === 'archived') {
      return err(
        DomainError.businessRule('products.archived', 'El producto está archivado y no se puede modificar', {
          productId: this.id,
        }),
      );
    }
    return ok(undefined);
  }

  private touch(now: Date): void {
    this.props.updatedAt = now;
    if (!this.isNewAggregate && !this.hasPendingChange) {
      this.hasPendingChange = true;
      this.record(new ProductChanged(this.id, now));
    }
  }
}

function normalizeName(raw: string): Result<string, DomainError> {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length === 0 || name.length > 200) {
    return err(DomainError.validation('products.invalid_name', 'El nombre debe tener de 1 a 200 caracteres'));
  }
  return ok(name);
}

function normalizeDescription(raw: string | null | undefined): string | null {
  const description = raw?.trim() ?? '';
  return description.length === 0 ? null : description;
}

function parseBarcode(raw: string | null): Result<string | null, DomainError> {
  if (raw === null || raw.trim() === '') return ok(null);
  const barcode = Barcode.of(raw);
  return barcode.ok ? ok(barcode.value.value) : barcode;
}

function validateWeight(grams: number | null): Result<number | null, DomainError> {
  if (grams === null) return ok(null);
  if (!Number.isInteger(grams) || grams <= 0) {
    return err(
      DomainError.validation('products.invalid_weight', 'El peso debe ser un entero positivo de gramos'),
    );
  }
  return ok(grams);
}

function defaultVariantName(productName: string, optionValues: Record<string, string>): string {
  const values = Object.values(optionValues);
  return values.length === 0 ? productName : `${productName} - ${values.join(' / ')}`;
}

function sameKeys(expected: readonly string[], actual: readonly string[]): boolean {
  const normalize = (keys: readonly string[]) =>
    [...keys]
      .map((key) => key.toLowerCase())
      .sort()
      .join('|');
  return normalize(expected) === normalize(actual);
}

function optionKey(optionValues: Readonly<Record<string, string>>): string {
  return Object.entries(optionValues)
    .map(([key, value]) => `${key.toLowerCase()}=${value.toLowerCase()}`)
    .sort()
    .join('|');
}

function variantNotFound(variantId: string): DomainError {
  return DomainError.notFound('products.variant_not_found', 'La variante no existe en el producto', {
    variantId,
  });
}
