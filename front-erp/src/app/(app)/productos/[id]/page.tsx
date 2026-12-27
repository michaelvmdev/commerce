import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@commerce/ui/components/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@commerce/ui/components/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@commerce/ui/components/table';
import {
  PRODUCT_STATUS_LABELS,
  PRODUCT_STATUS_VARIANTS,
  TAX_LABELS,
  optionLabel,
} from '@/features/products/products';
import type { ProductResponseDto } from '@/generated/erp/model';
import { ApiError } from '@/lib/api/problem';
import { formatDateTime, formatMoney } from '@/lib/format';
import { hasPermission } from '@/lib/permissions';
import { apiFetch, currentUser } from '@/lib/server/backend';

export const metadata: Metadata = { title: 'Producto' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProductPage({ params }: { readonly params: Promise<{ readonly id: string }> }) {
  const user = await currentUser();
  if (!hasPermission(user.permissions, 'erp:products.read')) notFound();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  let product: ProductResponseDto;
  try {
    product = await apiFetch<ProductResponseDto>('erp', `/products/${id}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <div className="grid max-w-5xl gap-4">
      <Link href="/productos" className="text-sm text-muted-foreground hover:underline">
        ← Productos
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{product.name}</h1>
          <p className="text-muted-foreground">
            {[product.category?.name, product.brand?.name].filter(Boolean).join(' · ') ||
              'Sin categoría ni marca'}
          </p>
        </div>
        <Badge variant={PRODUCT_STATUS_VARIANTS[product.status]} className="text-sm">
          {PRODUCT_STATUS_LABELS[product.status]}
        </Badge>
      </div>
      {product.description !== null && product.description !== '' && (
        <Card>
          <CardHeader>
            <CardTitle>Descripción</CardTitle>
          </CardHeader>
          <CardContent className="whitespace-pre-line text-sm">{product.description}</CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Variantes ({product.variants.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SKU</TableHead>
                  <TableHead>Variante</TableHead>
                  <TableHead>Código de barras</TableHead>
                  <TableHead>IGV</TableHead>
                  <TableHead className="text-right">Precio</TableHead>
                  <TableHead>Estado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {product.variants.map((variant) => (
                  <TableRow key={variant.id}>
                    <TableCell className="font-mono text-xs">{variant.sku}</TableCell>
                    <TableCell>
                      <div className="grid gap-0.5">
                        <span>{variant.name}</span>
                        {optionLabel(variant.optionValues) !== '' && (
                          <span className="text-xs text-muted-foreground">
                            {optionLabel(variant.optionValues)}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{variant.barcode ?? '—'}</TableCell>
                    <TableCell>{TAX_LABELS[variant.taxCategory]}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {variant.price === null ? (
                        <span className="text-muted-foreground">Sin precio</span>
                      ) : (
                        <div className="grid gap-0.5">
                          <span>{formatMoney(variant.price.priceCents, variant.price.currency)}</span>
                          {variant.price.compareAtPriceCents !== null && (
                            <span className="text-xs text-muted-foreground line-through">
                              {formatMoney(variant.price.compareAtPriceCents, variant.price.currency)}
                            </span>
                          )}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <Badge variant={PRODUCT_STATUS_VARIANTS[variant.status]}>
                          {PRODUCT_STATUS_LABELS[variant.status]}
                        </Badge>
                        {!variant.isSellable && <Badge variant="outline">No vendible</Badge>}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        Creado {formatDateTime(product.createdAt)} · actualizado {formatDateTime(product.updatedAt)}
      </p>
    </div>
  );
}
