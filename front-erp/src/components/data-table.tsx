'use client';

import { type ColumnDef, type RowData, tableFeatures, useTable } from '@tanstack/react-table';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@commerce/ui/components/table';

/**
 * Grilla de solo lectura: la paginación, el orden y los filtros los hace el backend (la página
 * los lleva en la URL), así que solo se usa el modelo de filas base.
 */
export const dataTableFeatures = tableFeatures({});

export type DataTableColumn<TData extends RowData> = ColumnDef<typeof dataTableFeatures, TData>;

interface Props<TData extends RowData> {
  readonly columns: readonly DataTableColumn<TData>[];
  readonly data: readonly TData[];
  readonly empty?: string;
  readonly getRowId?: (row: TData) => string;
}

export function DataTable<TData extends RowData>({
  columns,
  data,
  empty = 'Sin resultados',
  getRowId,
}: Props<TData>) {
  const table = useTable({
    features: dataTableFeatures,
    columns: columns as DataTableColumn<TData>[],
    data: data as TData[],
    ...(getRowId ? { getRowId: (row: TData) => getRowId(row) } : {}),
  });
  const rows = table.getRowModel().rows;
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => (
                <TableHead key={header.id}>
                  {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns.length} className="h-24 text-center text-muted-foreground">
                {empty}
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow key={row.id}>
                {row.getAllCells().map((cell) => (
                  <TableCell key={cell.id}>
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}
