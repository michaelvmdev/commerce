import Link from 'next/link';
import { cn } from '@commerce/ui/lib/utils';
import { Button } from '@commerce/ui/components/button';
import { Input } from '@commerce/ui/components/input';
import { Label } from '@commerce/ui/components/label';

export interface Option {
  readonly value: string;
  readonly label: string;
}

/** Filtro de un valor como enlaces (funciona sin JavaScript y queda en la URL). */
export function FilterChips({
  options,
  current,
  href,
  allLabel = 'Todos',
  label,
}: {
  readonly options: readonly Option[];
  readonly current: string | undefined;
  readonly href: (value: string | undefined) => string;
  readonly allLabel?: string | null;
  readonly label?: string;
}) {
  const chip = (active: boolean) =>
    cn('rounded-full border px-3 py-1', active ? 'bg-accent font-medium' : 'text-muted-foreground');
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label={label}>
      {label && <span className="text-muted-foreground">{label}:</span>}
      {allLabel !== null && (
        <Link
          href={href(undefined)}
          className={chip(current === undefined)}
          aria-current={current === undefined ? 'true' : undefined}
        >
          {allLabel}
        </Link>
      )}
      {options.map((option) => (
        <Link
          key={option.value}
          href={href(option.value)}
          className={chip(current === option.value)}
          aria-current={current === option.value ? 'true' : undefined}
        >
          {option.label}
        </Link>
      ))}
    </div>
  );
}

export interface QueryField {
  readonly name: string;
  readonly label: string;
  readonly type?: 'text' | 'date' | 'month' | 'select' | 'number';
  readonly options?: readonly Option[];
  readonly placeholder?: string;
}

/**
 * Formulario GET de filtros (búsqueda, fechas, listas). Lo que no se edita aquí pero debe
 * conservarse va en `keep` como campo oculto. Cambiar un filtro vuelve a la página 1.
 */
export function QueryForm({
  path,
  fields,
  values,
  keep = {},
  submitLabel = 'Filtrar',
}: {
  readonly path: string;
  readonly fields: readonly QueryField[];
  readonly values: Readonly<Record<string, string | undefined>>;
  readonly keep?: Readonly<Record<string, string | number | undefined>>;
  readonly submitLabel?: string;
}) {
  return (
    <form action={path} method="get" className="flex flex-wrap items-end gap-3">
      {Object.entries(keep).map(([name, value]) =>
        value === undefined || value === '' ? null : (
          <input key={name} type="hidden" name={name} value={value} />
        ),
      )}
      {fields.map((field) => {
        const id = `filter-${field.name}`;
        return (
          <div key={field.name} className="grid gap-1">
            <Label htmlFor={id} className="text-xs text-muted-foreground">
              {field.label}
            </Label>
            {field.type === 'select' ? (
              <select
                id={id}
                name={field.name}
                defaultValue={values[field.name] ?? ''}
                className="h-9 rounded-md border bg-background px-2 text-sm"
              >
                <option value="">Todos</option>
                {field.options?.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                id={id}
                name={field.name}
                type={field.type ?? 'search'}
                defaultValue={values[field.name] ?? ''}
                placeholder={field.placeholder}
                className={field.type === undefined || field.type === 'text' ? 'w-64' : 'w-40'}
              />
            )}
          </div>
        );
      })}
      <Button type="submit" variant="secondary">
        {submitLabel}
      </Button>
    </form>
  );
}

export interface Tab {
  readonly href: string;
  readonly label: string;
  readonly active: boolean;
}

/** Pestañas como enlaces (bandejas o subsecciones). */
export function LinkTabs({ tabs, label }: { readonly tabs: readonly Tab[]; readonly label: string }) {
  return (
    <nav className="flex flex-wrap gap-2 border-b" aria-label={label}>
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={tab.active ? 'page' : undefined}
          className={cn(
            '-mb-px border-b-2 px-3 py-2 text-sm',
            tab.active ? 'border-primary font-medium' : 'border-transparent text-muted-foreground',
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
