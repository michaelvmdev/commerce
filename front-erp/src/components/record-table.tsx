import type { ReactNode } from 'react';
import { cn } from '@commerce/ui/lib/utils';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@commerce/ui/components/table';

export interface Column<T> {
  readonly header: ReactNode;
  readonly cell: (row: T, index: number) => ReactNode;
  readonly align?: 'right' | 'center';
  readonly className?: string;
}

/**
 * Tabla del servidor: la paginación, el orden y los filtros los resuelve el backend por la URL,
 * así que la grilla solo pinta filas (sin JavaScript en el navegador).
 */
export function RecordTable<T>({
  rows,
  columns,
  rowKey,
  empty = 'No hay registros.',
  footer,
}: {
  readonly rows: readonly T[];
  readonly columns: readonly Column<T>[];
  readonly rowKey: (row: T, index: number) => string;
  readonly empty?: string;
  readonly footer?: ReactNode;
}) {
  const align = (column: Column<T>) =>
    cn(
      column.align === 'right' && 'text-right',
      column.align === 'center' && 'text-center',
      column.className,
    );
  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((column, index) => (
              <TableHead key={index} className={align(column)}>
                {column.header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns.length} className="h-20 text-center text-muted-foreground">
                {empty}
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row, rowIndex) => (
              <TableRow key={rowKey(row, rowIndex)}>
                {columns.map((column, index) => (
                  <TableCell key={index} className={align(column)}>
                    {column.cell(row, rowIndex)}
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
          {footer}
        </TableBody>
      </Table>
    </div>
  );
}
