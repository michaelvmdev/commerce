import { type SearchParams, hrefWith, pageParam, param } from './search-params';

/** Página de resultados de los backends. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * Filtros de una lista leídos de la URL, con el armado de enlaces que los conserva.
 * `href({ status: 'x' })` cambia un filtro y vuelve a la página 1.
 */
export function listQuery<K extends string>(path: string, params: SearchParams, keys: readonly K[]) {
  const values = Object.fromEntries(keys.map((key) => [key, param(params, key)])) as Record<
    K,
    string | undefined
  >;
  const page = pageParam(params);
  return {
    values,
    page,
    href: (next: Partial<Record<K | 'page', string | number | undefined>>) =>
      hrefWith(path, { ...values, page: undefined, ...next }),
  };
}
