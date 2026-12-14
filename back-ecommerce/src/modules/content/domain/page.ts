import { AggregateRoot, type DomainEvent, DomainError, err, ok, type Result } from '@commerce/kernel';
import {
  inWindow,
  optionalLink,
  optionalText,
  type PublicationStatus,
  requiredText,
  SLUG_PATTERN,
  validLink,
  validWindow,
} from './common';

/**
 * Página estática de la tienda (quiénes somos, preguntas frecuentes, envíos…) armada con
 * bloques. Se ve en la tienda si está publicada y dentro de su ventana de programación.
 */

export const PAGE_LIMITS = {
  slug: 160,
  title: 200,
  seoTitle: 200,
  seoDescription: 320,
  blocks: 50,
  markdown: 20_000,
  alt: 200,
  caption: 300,
  faqItems: 50,
  question: 300,
  answer: 5_000,
} as const;

export type PageBlock =
  | { readonly type: 'text'; readonly markdown: string }
  | {
      readonly type: 'image';
      readonly url: string;
      readonly alt: string;
      readonly caption: string | null;
      readonly linkUrl: string | null;
    }
  | {
      readonly type: 'faq';
      readonly items: readonly { readonly question: string; readonly answer: string }[];
    };

export interface PageProps {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly blocks: readonly PageBlock[];
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
  readonly status: PublicationStatus;
  readonly publishAt: Date | null;
  readonly unpublishAt: Date | null;
  /** Primera publicación (no se borra al ocultar). */
  readonly publishedAt: Date | null;
  readonly version: number;
}

export interface PagePatch {
  readonly slug?: string;
  readonly title?: string;
  /** JSON tal como llega: se valida aquí. */
  readonly blocks?: unknown;
  readonly seoTitle?: string | null;
  readonly seoDescription?: string | null;
  readonly publishAt?: Date | null;
  readonly unpublishAt?: Date | null;
}

export interface PageEvent extends DomainEvent {
  readonly eventType: 'PageChanged';
}

export class Page extends AggregateRoot {
  private previousSlug: string | null = null;

  private constructor(private props: PageProps) {
    super(props.id);
  }

  static create(input: { id: string; slug: string; title: string; now: Date }): Result<Page, DomainError> {
    const page = new Page({
      id: input.id,
      slug: '',
      title: '',
      blocks: [],
      seoTitle: null,
      seoDescription: null,
      status: 'draft',
      publishAt: null,
      unpublishAt: null,
      publishedAt: null,
      version: 0,
    });
    const applied = page.update({ slug: input.slug, title: input.title }, input.now);
    return applied.ok ? ok(page) : applied;
  }

  static restore(props: PageProps): Page {
    return new Page(props);
  }

  get slug(): string {
    return this.props.slug;
  }
  get version(): number {
    return this.props.version;
  }

  snapshot(): PageProps {
    return this.props;
  }

  /** Slug anterior si cambió en una página que llegó a publicarse (para redirigir con 301). */
  get slugToRedirect(): string | null {
    return this.previousSlug !== null && this.props.publishedAt !== null ? this.previousSlug : null;
  }

  isVisible(now: Date): boolean {
    return this.props.status === 'published' && inWindow(now, this.props.publishAt, this.props.unpublishAt);
  }

  update(patch: PagePatch, now: Date): Result<void, DomainError> {
    let next: PageProps = this.props;
    if (patch.slug !== undefined) {
      const slug = patch.slug.trim();
      if (slug.length > PAGE_LIMITS.slug || !SLUG_PATTERN.test(slug)) {
        return err(
          DomainError.validation(
            'content.invalid_slug',
            'El slug solo admite minúsculas, números y guiones simples (ej. "preguntas-frecuentes")',
          ),
        );
      }
      next = { ...next, slug };
    }
    if (patch.title !== undefined) {
      const title = requiredText(patch.title, PAGE_LIMITS.title, 'title');
      if (!title.ok) return title;
      next = { ...next, title: title.value };
    }
    if (patch.blocks !== undefined) {
      const blocks = parsePageBlocks(patch.blocks);
      if (!blocks.ok) return blocks;
      next = { ...next, blocks: blocks.value };
    }
    for (const [field, max] of [
      ['seoTitle', PAGE_LIMITS.seoTitle],
      ['seoDescription', PAGE_LIMITS.seoDescription],
    ] as const) {
      const value = patch[field];
      if (value === undefined) continue;
      const text = optionalText(value, max, field);
      if (!text.ok) return text;
      next = { ...next, [field]: text.value };
    }
    if (patch.publishAt !== undefined) next = { ...next, publishAt: patch.publishAt };
    if (patch.unpublishAt !== undefined) next = { ...next, unpublishAt: patch.unpublishAt };
    const window = validWindow(next.publishAt, next.unpublishAt, 'publishAt/unpublishAt');
    if (!window.ok) return window;
    if (next.status === 'published') {
      const complete = publishable(next);
      if (!complete.ok) return complete;
    }
    return ok(this.apply(next, now));
  }

  publish(now: Date): Result<void, DomainError> {
    const complete = publishable(this.props);
    if (!complete.ok) return complete;
    this.apply({ ...this.props, status: 'published', publishedAt: this.props.publishedAt ?? now }, now);
    return ok(undefined);
  }

  hide(now: Date): void {
    if (this.props.status !== 'hidden') this.apply({ ...this.props, status: 'hidden' }, now);
  }

  private apply(next: PageProps, now: Date): void {
    if (JSON.stringify(next) === JSON.stringify(this.props)) return;
    if (next.slug !== this.props.slug && this.props.slug !== '') this.previousSlug ??= this.props.slug;
    this.props = next;
    this.record({ eventType: 'PageChanged', aggregateId: this.id, occurredAt: now } satisfies PageEvent);
  }
}

function publishable(props: PageProps): Result<void, DomainError> {
  return props.blocks.length === 0
    ? err(
        DomainError.businessRule(
          'content.page_empty',
          'La página necesita al menos un bloque para publicarse',
        ),
      )
    : ok(undefined);
}

/** Valida los bloques que llegan como JSON. */
export function parsePageBlocks(raw: unknown): Result<PageBlock[], DomainError> {
  const invalid = (index: number, message: string) =>
    err(DomainError.validation('content.invalid_block', `Bloque ${index + 1}: ${message}`, { index }));
  if (!Array.isArray(raw) || raw.length > PAGE_LIMITS.blocks) {
    return err(
      DomainError.validation(
        'content.invalid_block',
        `Los bloques deben ser una lista de hasta ${PAGE_LIMITS.blocks}`,
      ),
    );
  }
  const blocks: PageBlock[] = [];
  for (const [index, item] of raw.entries()) {
    const block = isRecord(item) ? item : {};
    switch (block.type) {
      case 'text': {
        const markdown = requiredText(str(block.markdown), PAGE_LIMITS.markdown, 'markdown');
        if (!markdown.ok) return invalid(index, markdown.error.message);
        blocks.push({ type: 'text', markdown: markdown.value });
        break;
      }
      case 'image': {
        const url = validLink(str(block.url), 'url');
        const alt = requiredText(str(block.alt), PAGE_LIMITS.alt, 'alt');
        const caption = optionalText(nullableStr(block.caption), PAGE_LIMITS.caption, 'caption');
        const linkUrl = optionalLink(nullableStr(block.linkUrl), 'linkUrl');
        for (const field of [url, alt, caption, linkUrl])
          if (!field.ok) return invalid(index, field.error.message);
        blocks.push({
          type: 'image',
          url: url.ok ? url.value : '',
          alt: alt.ok ? alt.value : '',
          caption: caption.ok ? caption.value : null,
          linkUrl: linkUrl.ok ? linkUrl.value : null,
        });
        break;
      }
      case 'faq': {
        if (
          !Array.isArray(block.items) ||
          block.items.length === 0 ||
          block.items.length > PAGE_LIMITS.faqItems
        ) {
          return invalid(index, `las preguntas deben ser entre 1 y ${PAGE_LIMITS.faqItems}`);
        }
        const items: { question: string; answer: string }[] = [];
        for (const entry of block.items as unknown[]) {
          const faq = isRecord(entry) ? entry : {};
          const question = requiredText(str(faq.question), PAGE_LIMITS.question, 'question');
          if (!question.ok) return invalid(index, question.error.message);
          const answer = requiredText(str(faq.answer), PAGE_LIMITS.answer, 'answer');
          if (!answer.ok) return invalid(index, answer.error.message);
          items.push({ question: question.value, answer: answer.value });
        }
        blocks.push({ type: 'faq', items });
        break;
      }
      default:
        return invalid(index, 'tipo desconocido (usa "text", "image" o "faq")');
    }
  }
  return ok(blocks);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const nullableStr = (value: unknown) => (typeof value === 'string' ? value : null);
