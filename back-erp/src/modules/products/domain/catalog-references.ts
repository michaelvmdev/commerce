import { DomainError, err, ok, type Result } from '@commerce/kernel';

/** Categoría interna del ERP (análisis, cuentas contables). No es la navegación de la tienda. */
export interface ProductCategory {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
}

export interface Brand {
  readonly id: string;
  readonly name: string;
}

const CATEGORY_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;

export function newCategory(input: {
  id: string;
  code: string;
  name: string;
  parentId?: string | null;
}): Result<ProductCategory, DomainError> {
  const code = input.code.trim().toUpperCase();
  if (!CATEGORY_CODE_PATTERN.test(code)) {
    return err(
      DomainError.validation(
        'products.invalid_category_code',
        'El código de categoría tiene de 1 a 40 caracteres: letras, dígitos, guion o guion bajo',
        { code: input.code },
      ),
    );
  }
  const name = cleanName(input.name, 120);
  if (name === null) {
    return err(
      DomainError.validation('products.invalid_category_name', 'El nombre debe tener de 1 a 120 caracteres'),
    );
  }
  return ok({ id: input.id, code, name, parentId: input.parentId ?? null });
}

export function newBrand(input: { id: string; name: string }): Result<Brand, DomainError> {
  const name = cleanName(input.name, 120);
  if (name === null) {
    return err(
      DomainError.validation('products.invalid_brand_name', 'El nombre debe tener de 1 a 120 caracteres'),
    );
  }
  return ok({ id: input.id, name });
}

function cleanName(raw: string, max: number): string | null {
  const name = raw.trim().replace(/\s+/g, ' ');
  return name.length === 0 || name.length > max ? null : name;
}
