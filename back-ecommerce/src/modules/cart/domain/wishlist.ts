import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Listas de deseos del cliente (doc 02 §7): independientes del carrito, varias por cliente, una
 * predeterminada (la primera) y compartibles por enlace. Guardan el precio al agregar para mostrar
 * cuánto bajó. Solo con cuenta: el invitado guarda en el carrito («guardar para después»).
 */
export const WISHLIST_LIMITS = { lists: 10, itemsPerList: 100, nameLength: 80 } as const;
export const DEFAULT_WISHLIST_NAME = 'Mi lista';

export interface WishlistItemProps {
  readonly variantId: string;
  /** Precio con IGV cuando se agregó; null si la variante no tenía precio vigente. */
  readonly priceAtAddCents: number | null;
  readonly addedAt: Date;
}

export interface WishlistProps {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  /** Enlace para compartir; null = privada. */
  readonly shareToken: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** Las más recientes primero. */
  readonly items: readonly WishlistItemProps[];
}

const notFound = () => DomainError.notFound('wishlists.not_found', 'La lista no existe');

/** Recorta y junta espacios; 1 a 80 caracteres. */
export function normalizeWishlistName(raw: string): Result<string, DomainError> {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length === 0 || name.length > WISHLIST_LIMITS.nameLength) {
    return err(
      DomainError.validation(
        'wishlists.invalid_name',
        `El nombre de la lista debe tener entre 1 y ${WISHLIST_LIMITS.nameLength} caracteres`,
      ),
    );
  }
  return ok(name);
}

const byOrder = (a: WishlistProps, b: WishlistProps) =>
  Number(b.isDefault) - Number(a.isDefault) ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);

export class WishlistBook {
  private lists: WishlistProps[];

  private constructor(
    readonly customerId: string,
    lists: readonly WishlistProps[],
  ) {
    this.lists = [...lists].sort(byOrder);
  }

  static load(customerId: string, lists: readonly WishlistProps[]): WishlistBook {
    return new WishlistBook(customerId, lists);
  }

  /** La predeterminada primero y luego por antigüedad. */
  get all(): readonly WishlistProps[] {
    return this.lists;
  }

  find(wishlistId: string): WishlistProps | null {
    return this.lists.find((list) => list.id === wishlistId) ?? null;
  }

  /** Listas que contienen alguna de las variantes (para marcar el corazón en la ficha). */
  savedVariants(variantIds: readonly string[]): { wishlistId: string; variantId: string }[] {
    const wanted = new Set(variantIds);
    return this.lists.flatMap((list) =>
      list.items
        .filter((item) => wanted.has(item.variantId))
        .map((item) => ({ wishlistId: list.id, variantId: item.variantId })),
    );
  }

  create(input: { id: string; name: string; now: Date }): Result<WishlistProps, DomainError> {
    const name = this.freeName(input.name, null);
    if (!name.ok) return name;
    if (this.lists.length >= WISHLIST_LIMITS.lists) {
      return err(
        DomainError.conflict(
          'wishlists.too_many_lists',
          `Puedes tener hasta ${WISHLIST_LIMITS.lists} listas`,
          { limit: WISHLIST_LIMITS.lists },
        ),
      );
    }
    const list: WishlistProps = {
      id: input.id,
      name: name.value,
      isDefault: this.lists.length === 0,
      shareToken: null,
      createdAt: input.now,
      updatedAt: input.now,
      items: [],
    };
    this.lists = [...this.lists, list].sort(byOrder);
    return ok(list);
  }

  rename(wishlistId: string, rawName: string, now: Date): Result<WishlistProps, DomainError> {
    const list = this.find(wishlistId);
    if (list === null) return err(notFound());
    const name = this.freeName(rawName, wishlistId);
    if (!name.ok) return name;
    if (name.value === list.name) return ok(list);
    return ok(this.replace({ ...list, name: name.value, updatedAt: now }));
  }

  /** Borra una lista con lo que tenga. La predeterminada no se borra (solo se vacía). */
  remove(wishlistId: string): Result<void, DomainError> {
    const list = this.find(wishlistId);
    if (list === null) return err(notFound());
    if (list.isDefault) {
      return err(
        DomainError.conflict(
          'wishlists.default_not_removable',
          'Tu lista principal no se puede borrar; puedes quitarle los productos',
        ),
      );
    }
    this.lists = this.lists.filter((candidate) => candidate.id !== wishlistId);
    return ok(undefined);
  }

  /**
   * Agrega una variante a la lista (o a la predeterminada, que se crea si no hay ninguna).
   * Repetirla no la duplica ni cambia su precio guardado: `added` dice si era nueva.
   */
  addItem(input: {
    wishlistId: string | null;
    variantId: string;
    priceAtAddCents: number | null;
    now: Date;
    newListId: string;
  }): Result<{ wishlistId: string; added: boolean }, DomainError> {
    let list: WishlistProps | null;
    if (input.wishlistId === null) {
      list = this.lists.find((candidate) => candidate.isDefault) ?? null;
      if (list === null) {
        const created = this.create({ id: input.newListId, name: DEFAULT_WISHLIST_NAME, now: input.now });
        if (!created.ok) return created;
        list = created.value;
      }
    } else {
      list = this.find(input.wishlistId);
      if (list === null) return err(notFound());
    }
    if (list.items.some((item) => item.variantId === input.variantId)) {
      return ok({ wishlistId: list.id, added: false });
    }
    if (list.items.length >= WISHLIST_LIMITS.itemsPerList) {
      return err(
        DomainError.conflict(
          'wishlists.list_full',
          `Una lista admite hasta ${WISHLIST_LIMITS.itemsPerList} productos`,
          { limit: WISHLIST_LIMITS.itemsPerList },
        ),
      );
    }
    const item: WishlistItemProps = {
      variantId: input.variantId,
      priceAtAddCents: input.priceAtAddCents,
      addedAt: input.now,
    };
    this.replace({ ...list, items: [item, ...list.items], updatedAt: input.now });
    return ok({ wishlistId: list.id, added: true });
  }

  removeItem(wishlistId: string, variantId: string, now: Date): Result<void, DomainError> {
    const list = this.find(wishlistId);
    if (list === null) return err(notFound());
    if (!list.items.some((item) => item.variantId === variantId)) {
      return err(DomainError.notFound('wishlists.item_not_found', 'El producto no está en la lista'));
    }
    this.replace({
      ...list,
      items: list.items.filter((item) => item.variantId !== variantId),
      updatedAt: now,
    });
    return ok(undefined);
  }

  /** Pasa un producto a otra lista conservando su precio guardado; si ya estaba allá, solo lo quita. */
  moveItem(
    wishlistId: string,
    variantId: string,
    targetWishlistId: string,
    now: Date,
  ): Result<void, DomainError> {
    const source = this.find(wishlistId);
    const target = this.find(targetWishlistId);
    if (source === null || target === null) return err(notFound());
    const item = source.items.find((candidate) => candidate.variantId === variantId);
    if (item === undefined) {
      return err(DomainError.notFound('wishlists.item_not_found', 'El producto no está en la lista'));
    }
    if (source.id === target.id) return ok(undefined);
    const alreadyThere = target.items.some((candidate) => candidate.variantId === variantId);
    if (!alreadyThere && target.items.length >= WISHLIST_LIMITS.itemsPerList) {
      return err(
        DomainError.conflict(
          'wishlists.list_full',
          `Una lista admite hasta ${WISHLIST_LIMITS.itemsPerList} productos`,
          { limit: WISHLIST_LIMITS.itemsPerList },
        ),
      );
    }
    this.replace({ ...source, items: source.items.filter((c) => c.variantId !== variantId), updatedAt: now });
    if (!alreadyThere) {
      this.replace({
        ...target,
        items: [item, ...target.items].sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime()),
        updatedAt: now,
      });
    }
    return ok(undefined);
  }

  /** Activa el enlace para compartir; si ya lo tenía, devuelve el mismo. */
  share(wishlistId: string, token: string, now: Date): Result<string, DomainError> {
    const list = this.find(wishlistId);
    if (list === null) return err(notFound());
    if (list.shareToken !== null) return ok(list.shareToken);
    this.replace({ ...list, shareToken: token, updatedAt: now });
    return ok(token);
  }

  /** Deja de compartir: el enlace anterior deja de funcionar para siempre. */
  unshare(wishlistId: string, now: Date): Result<void, DomainError> {
    const list = this.find(wishlistId);
    if (list === null) return err(notFound());
    if (list.shareToken !== null) this.replace({ ...list, shareToken: null, updatedAt: now });
    return ok(undefined);
  }

  private freeName(raw: string, exceptId: string | null): Result<string, DomainError> {
    const name = normalizeWishlistName(raw);
    if (!name.ok) return name;
    const key = name.value.toLocaleLowerCase('es-PE');
    const taken = this.lists.some(
      (list) => list.id !== exceptId && list.name.toLocaleLowerCase('es-PE') === key,
    );
    if (taken) {
      return err(DomainError.conflict('wishlists.name_taken', 'Ya tienes una lista con ese nombre'));
    }
    return ok(name.value);
  }

  private replace(next: WishlistProps): WishlistProps {
    this.lists = this.lists.map((list) => (list.id === next.id ? next : list));
    return next;
  }
}

// ─── Vista de cada producto guardado ─────────────────────────────────────────

export type WishlistAvailability = 'in_stock' | 'low_stock' | 'out_of_stock' | 'backorder' | 'preorder';

/** Lo que la tienda muestra hoy de una variante guardada (proyección del catálogo). */
export interface WishlistProduct {
  readonly variantId: string;
  readonly productId: string;
  readonly slug: string;
  /** Ficha publicada: si no, no se enlaza ni se muestra en una lista compartida. */
  readonly published: boolean;
  readonly productTitle: string;
  readonly variantTitle: string | null;
  readonly options: readonly { readonly name: string; readonly value: string }[];
  readonly imageUrl: string | null;
  readonly imageAlt: string | null;
  readonly priceCents: number | null;
  readonly compareAtPriceCents: number | null;
  readonly availability: { readonly status: WishlistAvailability; readonly remaining: number | null };
  /** Se puede agregar al carrito: publicada, vendible, con precio y se puede pedir. */
  readonly purchasable: boolean;
}

export interface WishlistItemView {
  readonly variantId: string;
  readonly addedAt: Date;
  readonly priceAtAddCents: number | null;
  /** Cuánto bajó desde que se guardó (solo si bajó). */
  readonly priceDropCents: number | null;
  /** null = la variante ya no existe en el catálogo. */
  readonly product: WishlistProduct | null;
}

export function wishlistItemView(item: WishlistItemProps, product: WishlistProduct | null): WishlistItemView {
  const current = product?.priceCents ?? null;
  const drop =
    current !== null && item.priceAtAddCents !== null && current < item.priceAtAddCents
      ? item.priceAtAddCents - current
      : null;
  return {
    variantId: item.variantId,
    addedAt: item.addedAt,
    priceAtAddCents: item.priceAtAddCents,
    priceDropCents: drop,
    product,
  };
}
