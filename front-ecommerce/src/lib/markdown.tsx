import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';

/**
 * Markdown básico de los textos del backoffice (fichas, páginas y textos legales) a elementos de
 * React, **sin HTML crudo** (nada de `dangerouslySetInnerHTML`): títulos `#`–`###`, párrafos,
 * listas `-`/`*`/`1.`, `**negrita**`, `*cursiva*` y `[enlaces](/ruta o https://…)`. Lo demás
 * se muestra como texto.
 */
type Block =
  | { readonly kind: 'heading'; readonly level: 2 | 3 | 4; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly string[] };

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
    if (list !== null) blocks.push({ kind: 'list', ...list });
    list = null;
  };
  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '') {
      flush();
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading !== null) {
      flush();
      const level = Math.min((heading[1] ?? '#').length + 1, 4) as 2 | 3 | 4;
      blocks.push({ kind: 'heading', level, text: heading[2] ?? '' });
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line);
    const item = bullet ?? numbered;
    if (item !== null) {
      const ordered = numbered !== null;
      if (paragraph.length > 0 || (list !== null && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(item[1] ?? '');
      continue;
    }
    if (list !== null) flush();
    paragraph.push(line);
  }
  flush();
  return blocks;
}

const INLINE = /(\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\))/g;

export function safeHref(href: string): string | null {
  if (href.startsWith('/') && !href.startsWith('//')) return href;
  if (/^https:\/\//.test(href) || /^mailto:/.test(href) || /^tel:/.test(href)) return href;
  return null;
}

export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const key = `${index}`;
    if (match[2] !== undefined) nodes.push(<strong key={key}>{match[2]}</strong>);
    else if (match[3] !== undefined) nodes.push(<em key={key}>{match[3]}</em>);
    else {
      const href = safeHref(match[5] ?? '');
      const label = match[4] ?? '';
      if (href === null) nodes.push(label);
      else if (href.startsWith('/')) {
        nodes.push(
          <Link key={key} href={href} className="text-primary underline underline-offset-2">
            {label}
          </Link>,
        );
      } else {
        nodes.push(
          <a
            key={key}
            href={href}
            className="text-primary underline underline-offset-2"
            rel="noopener noreferrer"
          >
            {label}
          </a>,
        );
      }
    }
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function Markdown({ source, className }: { readonly source: string; readonly className?: string }) {
  const blocks = parseMarkdown(source);
  return (
    <div className={className ?? 'space-y-3 leading-relaxed'}>
      {blocks.map((block, index) => {
        const key = `${block.kind}-${index}`;
        switch (block.kind) {
          case 'heading': {
            const Tag = `h${block.level}` as 'h2' | 'h3' | 'h4';
            const size = block.level === 2 ? 'text-xl' : block.level === 3 ? 'text-lg' : 'text-base';
            return (
              <Tag key={key} className={`${size} mt-4 font-semibold`}>
                {renderInline(block.text)}
              </Tag>
            );
          }
          case 'paragraph':
            return <p key={key}>{renderInline(block.text)}</p>;
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
              <Tag key={key} className={`${block.ordered ? 'list-decimal' : 'list-disc'} space-y-1 pl-6`}>
                {block.items.map((item, i) => (
                  <li key={i}>
                    <Fragment>{renderInline(item)}</Fragment>
                  </li>
                ))}
              </Tag>
            );
          }
        }
      })}
    </div>
  );
}

/** Texto plano del Markdown (descripciones de SEO). */
export function plainText(source: string, max = 160): string {
  const text = source
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*#>`_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}
