import type { ReactNode } from 'react';
import { cn } from '@commerce/ui/lib/utils';

export type DetailItem = readonly [label: string, value: ReactNode] | false | null | undefined;

/** Pares etiqueta–valor de una ficha; los vacíos se muestran con «—». */
export function DetailList({
  items,
  columns = 3,
}: {
  readonly items: readonly DetailItem[];
  readonly columns?: 1 | 2 | 3 | 4;
}) {
  return (
    <dl
      className={cn(
        'grid gap-x-6 gap-y-3 text-sm',
        columns >= 2 && 'sm:grid-cols-2',
        columns >= 3 && 'lg:grid-cols-3',
        columns >= 4 && 'xl:grid-cols-4',
      )}
    >
      {items
        .filter((item) => Array.isArray(item))
        .map(([label, value]) => (
          <div key={label} className="grid gap-0.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words whitespace-pre-line">
              {value === null || value === undefined || value === '' ? '—' : value}
            </dd>
          </div>
        ))}
    </dl>
  );
}
