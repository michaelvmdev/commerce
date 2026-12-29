'use client';

import { useRouter } from 'next/navigation';
import { type StoreSort } from '../types';

/** Orden del listado: cambia la URL al elegir (sin JavaScript, el botón del formulario). */
export function SortSelect({
  value,
  options,
  hrefs,
}: {
  readonly value: StoreSort;
  readonly options: readonly { readonly value: StoreSort; readonly label: string }[];
  readonly hrefs: Readonly<Record<string, string>>;
}) {
  const router = useRouter();
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Ordenar por</span>
      <select
        className="h-9 rounded-md border bg-background px-2 text-sm"
        value={value}
        onChange={(event) => {
          const href = hrefs[event.target.value];
          if (href !== undefined) router.push(href, { scroll: false });
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
