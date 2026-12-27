'use client';

import Link from 'next/link';
import { Badge } from '@commerce/ui/components/badge';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import type { ProductResponseDto } from '@/generated/erp/model';
import { formatMoney } from '@/lib/format';
import { PRODUCT_STATUS_LABELS, PRODUCT_STATUS_VARIANTS, priceRange } from './products';

const columns: DataTableColumn<ProductResponseDto>[] = [
  {
    id: 'name',
    header: 'Producto',
    cell: ({ row }) => {
      const skus = row.original.variants.map((variant) => variant.sku);
      return (
        <div className="grid gap-0.5">
          <Link href={`/productos/${row.original.id}`} className="font-medium hover:underline">
            {row.original.name}
          </Link>
          <span className="text-xs text-muted-foreground">
            {skus.slice(0, 3).join(', ')}
            {skus.length > 3 ? ` y ${skus.length - 3} más` : ''}
          </span>
        </div>
      );
    },
  },
  { id: 'category', header: 'Categoría', cell: ({ row }) => row.original.category?.name ?? '—' },
  { id: 'brand', header: 'Marca', cell: ({ row }) => row.original.brand?.name ?? '—' },
  { id: 'variants', header: 'Variantes', cell: ({ row }) => row.original.variants.length },
  {
    id: 'price',
    header: 'Precio (con IGV)',
    cell: ({ row }) => {
      const range = priceRange(row.original.variants);
      if (range === null) return <span className="text-muted-foreground">Sin precio</span>;
      return (
        <span className="tabular-nums">
          {formatMoney(range.min)}
          {range.max !== range.min ? ` – ${formatMoney(range.max)}` : ''}
        </span>
      );
    },
  },
  {
    id: 'status',
    header: 'Estado',
    cell: ({ row }) => (
      <Badge variant={PRODUCT_STATUS_VARIANTS[row.original.status]}>
        {PRODUCT_STATUS_LABELS[row.original.status]}
      </Badge>
    ),
  },
];

export function ProductsTable({ items }: { readonly items: readonly ProductResponseDto[] }) {
  return (
    <DataTable
      columns={columns}
      data={items}
      empty="No hay productos con estos filtros."
      getRowId={(row) => row.id}
    />
  );
}
