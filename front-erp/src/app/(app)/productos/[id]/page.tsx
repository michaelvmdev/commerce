import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@commerce/ui/components/badge';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { RecordTable } from '@/components/record-table';
import { StatusBadge } from '@/components/status-badge';
import {
  type Reference,
  STATUS_MAP,
  STATUS_OPTIONS,
  priceFields,
  productFields,
  variantFields,
} from '@/features/products/forms';
import { TAX_LABELS, optionLabel } from '@/features/products/products';
import type { ProductResponseDto, VariantResponseDto } from '@/generated/erp/model';
import { formatDateTime, formatMoney } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Producto' };

export default async function ProductPage({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const user = await requirePermission('erp:products.read');
  const { id } = await params;
  const product = await loadOrNotFound(() =>
    apiFetch<ProductResponseDto>('erp', `/products/${encodeURIComponent(id)}`),
  );
  if (product === null) notFound();
  const canWrite = hasPermission(user.permissions, 'erp:products.write');
  const canPrice = hasPermission(user.permissions, 'erp:prices.write');
  const [categories, brands] = canWrite
    ? await Promise.all([
        apiFetch<Reference[]>('erp', '/product-categories'),
        apiFetch<Reference[]>('erp', '/brands'),
      ])
    : [[], []];
  const path = `/products/${product.id}`;
  const version = { version: product.version };
  const archived = product.status === 'archived';

  return (
    <div className="grid gap-4">
      <PageHeader
        back={{ href: '/productos', label: 'Productos' }}
        title={product.name}
        badge={<StatusBadge map={STATUS_MAP} value={product.status} />}
        description={
          [product.category?.name, product.brand?.name].filter(Boolean).join(' · ') ||
          'Sin categoría ni marca'
        }
        actions={
          <>
            {hasPermission(user.permissions, 'ecommerce:catalog.write') && (
              <Link href={`/tienda/catalogo/${product.id}`} className="self-center text-sm underline">
                Ficha en la tienda
              </Link>
            )}
            {canWrite && !archived && (
              <>
                <ActionButton
                  label="Editar"
                  variant="outline"
                  title="Editar producto"
                  request={{ api: 'erp', method: 'PATCH', path, body: version }}
                  fields={productFields(categories, brands, {
                    name: product.name,
                    description: product.description,
                    categoryId: product.category?.id ?? null,
                    brandId: product.brand?.id ?? null,
                  })}
                  success="Producto actualizado"
                />
                <ActionButton
                  label="Cambiar estado"
                  variant="outline"
                  description="Un producto inactivo deja de venderse; archivado no se puede reactivar."
                  request={{ api: 'erp', method: 'PUT', path: `${path}/status`, body: version }}
                  fields={[
                    {
                      name: 'status',
                      label: 'Estado',
                      kind: 'select',
                      required: true,
                      options: STATUS_OPTIONS,
                      defaultValue: product.status,
                    },
                  ]}
                  success="Estado actualizado"
                />
                {product.kind === 'variant' && (
                  <ActionButton
                    label="Agregar variante"
                    request={{ api: 'erp', path: `${path}/variants`, body: version }}
                    fields={variantFields()}
                    success="Variante agregada"
                  />
                )}
              </>
            )}
          </>
        }
      />
      {product.description && (
        <Section title="Descripción interna">
          <p className="text-sm whitespace-pre-line">{product.description}</p>
        </Section>
      )}
      <Section title={`Variantes (${product.variants.length})`}>
        <RecordTable<VariantResponseDto>
          rows={product.variants}
          rowKey={(variant) => variant.id}
          columns={[
            { header: 'SKU', cell: (variant) => <span className="font-mono text-xs">{variant.sku}</span> },
            {
              header: 'Variante',
              cell: (variant) => (
                <div className="grid gap-0.5">
                  <span>{variant.name}</span>
                  {optionLabel(variant.optionValues) !== '' && (
                    <span className="text-xs text-muted-foreground">{optionLabel(variant.optionValues)}</span>
                  )}
                </div>
              ),
            },
            {
              header: 'Código de barras',
              cell: (variant) => <span className="font-mono text-xs">{variant.barcode ?? '—'}</span>,
            },
            { header: 'IGV', cell: (variant) => TAX_LABELS[variant.taxCategory] },
            {
              header: 'Precio',
              align: 'right',
              cell: (variant) =>
                variant.price === null ? (
                  <span className="text-muted-foreground">Sin precio</span>
                ) : (
                  <div className="grid gap-0.5 tabular-nums">
                    <span>{formatMoney(variant.price.priceCents, variant.price.currency)}</span>
                    {variant.price.compareAtPriceCents !== null && (
                      <span className="text-xs text-muted-foreground line-through">
                        {formatMoney(variant.price.compareAtPriceCents, variant.price.currency)}
                      </span>
                    )}
                  </div>
                ),
            },
            {
              header: 'Estado',
              cell: (variant) => (
                <div className="flex flex-wrap gap-1">
                  <StatusBadge map={STATUS_MAP} value={variant.status} />
                  {!variant.isSellable && <Badge variant="outline">No vendible</Badge>}
                </div>
              ),
            },
            {
              header: '',
              align: 'right',
              cell: (variant) => {
                const variantPath = `${path}/variants/${variant.id}`;
                return (
                  <div className="flex flex-wrap justify-end gap-1">
                    {canPrice && variant.status !== 'archived' && (
                      <ActionButton
                        label="Precio"
                        variant="outline"
                        title={`Precio de ${variant.sku}`}
                        description="Rige desde ahora; el anterior queda en el historial. La tienda lo recibe por evento."
                        request={{ api: 'erp', method: 'PUT', path: `/variants/${variant.id}/price` }}
                        fields={priceFields(variant.price)}
                        success="Precio actualizado"
                      />
                    )}
                    {canWrite && variant.status !== 'archived' && (
                      <>
                        <ActionButton
                          label="Editar"
                          variant="ghost"
                          title={`Editar ${variant.sku}`}
                          request={{ api: 'erp', method: 'PATCH', path: variantPath, body: version }}
                          fields={[
                            ...variantFields(
                              {
                                name: variant.name,
                                barcode: variant.barcode,
                                taxCategory: variant.taxCategory,
                                weightGrams: variant.weightGrams,
                              },
                              false,
                            ),
                            {
                              name: 'isSellable',
                              label: 'Se vende',
                              kind: 'checkbox',
                              defaultValue: variant.isSellable,
                            },
                          ]}
                          success="Variante actualizada"
                        />
                        <ActionButton
                          label="Estado"
                          variant="ghost"
                          request={{
                            api: 'erp',
                            method: 'PUT',
                            path: `${variantPath}/status`,
                            body: version,
                          }}
                          fields={[
                            {
                              name: 'status',
                              label: 'Estado',
                              kind: 'select',
                              required: true,
                              options: STATUS_OPTIONS,
                              defaultValue: variant.status,
                            },
                          ]}
                          success="Estado de la variante actualizado"
                        />
                      </>
                    )}
                    <Link
                      href={`/productos/${product.id}/variantes/${variant.id}`}
                      className="self-center px-2 text-sm underline"
                    >
                      Historial
                    </Link>
                  </div>
                );
              },
            },
          ]}
        />
      </Section>
      <DetailList
        items={[
          ['Creado', formatDateTime(product.createdAt)],
          ['Actualizado', formatDateTime(product.updatedAt)],
          ['Tipo', product.kind === 'variant' ? 'Con variantes' : 'Simple'],
        ]}
      />
    </div>
  );
}
