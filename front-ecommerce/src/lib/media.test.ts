import { describe, expect, it } from 'vitest';
import { formatMoney } from './format';
import { Markdown, parseMarkdown, plainText, renderInline, safeHref } from './markdown';
import { absoluteUrl, mediaUrl } from './media';
import { hrefWith, oneOf, pageParam, param } from './search-params';

describe('mediaUrl', () => {
  it('pasa los archivos del backend por /media y deja las absolutas', () => {
    expect(mediaUrl('/api/v1/files/01a2-bb1f')).toBe('/media/01a2-bb1f');
    expect(mediaUrl('https://x.public.blob.vercel-storage.com/a.png')).toBe(
      'https://x.public.blob.vercel-storage.com/a.png',
    );
    expect(mediaUrl('/promo.png')).toBe('/promo.png');
    expect(mediaUrl('javascript:alert(1)')).toBeNull();
    expect(mediaUrl(null)).toBeNull();
    expect(mediaUrl('')).toBeNull();
  });

  it('arma URLs absolutas', () => {
    expect(absoluteUrl('/media/1', 'https://tienda.pe/')).toBe('https://tienda.pe/media/1');
    expect(absoluteUrl('media/1', 'https://tienda.pe')).toBe('https://tienda.pe/media/1');
    expect(absoluteUrl('https://cdn/x', 'https://tienda.pe')).toBe('https://cdn/x');
  });
});

describe('Markdown', () => {
  it('reconoce títulos, párrafos y listas', () => {
    expect(parseMarkdown('# Título\n\nUno\ndos\n\n- a\n- b\n1. c\n2) d\ntexto\n### Sub')).toEqual([
      { kind: 'heading', level: 2, text: 'Título' },
      { kind: 'paragraph', text: 'Uno dos' },
      { kind: 'list', ordered: false, items: ['a', 'b'] },
      { kind: 'list', ordered: true, items: ['c', 'd'] },
      { kind: 'paragraph', text: 'texto' },
      { kind: 'heading', level: 4, text: 'Sub' },
    ]);
    expect(parseMarkdown('párrafo\n- ítem')).toEqual([
      { kind: 'paragraph', text: 'párrafo' },
      { kind: 'list', ordered: false, items: ['ítem'] },
    ]);
  });

  it('solo enlaza rutas internas, https, mailto y tel', () => {
    expect(safeHref('/legal/terms')).toBe('/legal/terms');
    expect(safeHref('https://a.pe')).toBe('https://a.pe');
    expect(safeHref('mailto:a@b.pe')).toBe('mailto:a@b.pe');
    expect(safeHref('tel:+51')).toBe('tel:+51');
    expect(safeHref('//evil')).toBeNull();
    expect(safeHref('javascript:alert(1)')).toBeNull();
    const nodes = renderInline(
      'Hola **fuerte** y *suave*: [aquí](/x), [web](https://a.pe) y [mal](javascript:x).',
    );
    expect(nodes.filter((node) => typeof node === 'string')).toContain('mal');
    expect(nodes).toHaveLength(11);
  });

  it('se renderiza y da texto plano', () => {
    expect(Markdown({ source: '## A\n\ntexto\n\n1. uno' })).toBeTruthy();
    expect(plainText('# Hola **mundo** [x](/y)')).toBe('Hola mundo x');
    expect(plainText('a'.repeat(200), 10)).toBe('aaaaaaaaa…');
  });
});

describe('searchParams y formato', () => {
  it('lee parámetros y arma enlaces', () => {
    expect(param({ q: [' a ', 'b'] }, 'q')).toBe('a');
    expect(param({ q: ' ' }, 'q')).toBeUndefined();
    expect(pageParam({ pagina: '3' })).toBe(3);
    expect(pageParam({ pagina: '-1' })).toBe(1);
    expect(oneOf('price_asc', ['price_asc'] as const)).toBe('price_asc');
    expect(oneOf('x', ['price_asc'] as const)).toBeUndefined();
    expect(hrefWith('/productos', { q: 'a', pagina: undefined, orden: '' })).toBe('/productos?q=a');
    expect(hrefWith('/productos', {})).toBe('/productos');
    expect(formatMoney(4990)).toMatch(/S\/\s?49\.90/);
  });
});
