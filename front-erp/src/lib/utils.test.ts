import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatMoney, formatPercent } from './format';
import { NAVIGATION, activeHref, isActive, navigationFor } from './navigation';
import { hasPermission } from './permissions';
import { hrefWith, oneOf, pageParam, param } from './search-params';

const nbsp = (text: string) => text.replace(/\u00a0/g, ' ');

describe('format', () => {
  it('soles y dólares desde céntimos', () => {
    expect(nbsp(formatMoney(124990))).toBe('S/ 1,249.90');
    expect(nbsp(formatMoney(1000, 'USD'))).toMatch(/10\.00/);
    expect(formatMoney(null)).toBe('—');
  });

  it('fechas en hora de Lima', () => {
    expect(formatDateTime('2026-12-26T14:30:00Z')).toBe('26/12/2026, 09:30');
    expect(formatDateTime('no')).toBe('—');
    expect(formatDate('2026-12-26')).toBe('26/12/2026');
    expect(formatDate(new Date('2026-12-27T03:00:00Z'))).toBe('26/12/2026');
    expect(formatDate(undefined)).toBe('—');
  });

  it('porcentajes', () => {
    expect(formatPercent(12.5)).toBe('12.5 %');
    expect(formatPercent(null)).toBe('—');
  });
});

describe('permisos y navegación', () => {
  it('basta con uno de los permisos', () => {
    expect(hasPermission([], undefined)).toBe(true);
    expect(hasPermission([], [])).toBe(true);
    expect(hasPermission(['erp:a'], ['erp:b', 'erp:a'])).toBe(true);
    expect(hasPermission(['erp:a'], 'erp:b')).toBe(false);
  });

  it('oculta las secciones sin permiso y los grupos vacíos', () => {
    expect(navigationFor([]).flatMap((group) => group.items.map((item) => item.href))).toEqual([
      '/',
      '/aprobaciones',
    ]);
    expect(navigationFor(['erp:products.read']).map((group) => group.label)).toEqual(['General', 'Catálogo']);
    const every = NAVIGATION.flatMap((group) => group.items.flatMap((item) => item.permission ?? []));
    expect(navigationFor(every)).toHaveLength(NAVIGATION.length);
  });

  it('sección activa', () => {
    expect(isActive('/', '/')).toBe(true);
    expect(isActive('/', '/productos')).toBe(false);
    expect(isActive('/productos', '/productos/1')).toBe(true);
    expect(isActive('/productos', '/productosx')).toBe(false);
  });

  it('resalta la sección más específica', () => {
    expect(activeHref(NAVIGATION, '/reclamos/gestion/1')).toBe('/reclamos/gestion');
    expect(activeHref(NAVIGATION, '/reclamos/1')).toBe('/reclamos');
    expect(activeHref(NAVIGATION, '/nada')).toBeNull();
  });
});

describe('search params', () => {
  it('lee el primero, sin vacíos', () => {
    expect(param({ q: [' a ', 'b'] }, 'q')).toBe('a');
    expect(param({ q: ' ' }, 'q')).toBeUndefined();
    expect(pageParam({ page: '3' })).toBe(3);
    expect(pageParam({ page: '-1' })).toBe(1);
    expect(pageParam({ page: '2.5' })).toBe(1);
    expect(oneOf('all', ['all', 'mine'] as const)).toBe('all');
    expect(oneOf('x', ['all'] as const)).toBeUndefined();
    expect(oneOf(undefined, ['all'] as const)).toBeUndefined();
  });

  it('arma la ruta sin los vacíos', () => {
    expect(hrefWith('/productos', { q: 'polo rojo', status: undefined, page: 2 })).toBe(
      '/productos?q=polo+rojo&page=2',
    );
    expect(hrefWith('/productos', { q: '' })).toBe('/productos');
  });
});
