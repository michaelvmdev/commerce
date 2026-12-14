import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { CODE_PATTERN, optionalText, requiredText } from './common';

/**
 * Textos legales versionados (doc 17 §3.3): fuente única de T&C, privacidad, devoluciones y
 * T&C de promociones. Una versión publicada es INMUTABLE (trigger en la BD): consentimientos,
 * pedidos y canjes guardan la versión exacta que el cliente aceptó. Cambiar un texto = nueva
 * versión. Solo hay un borrador a la vez.
 */

export const LEGAL_DOCUMENT_TYPES = [
  'terms',
  'privacy',
  'returns_policy',
  'shipping_policy',
  'cookies',
  'promotion_terms',
  'complaints_book_info',
  'other',
] as const;
export type LegalDocumentType = (typeof LEGAL_DOCUMENT_TYPES)[number];

export const LEGAL_LIMITS = { code: 80, title: 200, body: 200_000, summary: 2_000 } as const;

export interface LegalVersionProps {
  readonly id: string;
  readonly versionNumber: number;
  /** Markdown. */
  readonly body: string;
  readonly summaryOfChanges: string | null;
  readonly effectiveFrom: Date;
  readonly publishedAt: Date | null;
  readonly publishedByStaffId: string | null;
  readonly createdAt: Date;
}

export interface LegalDocumentProps {
  readonly id: string;
  readonly code: string;
  readonly type: LegalDocumentType;
  readonly title: string;
  readonly versions: readonly LegalVersionProps[];
}

export interface DraftInput {
  readonly body: string;
  readonly summaryOfChanges?: string | null;
  /** Desde cuándo rige; si al publicar ya pasó, rige desde la publicación. */
  readonly effectiveFrom?: Date | null;
}

/** Cambios pendientes de guardar (el repositorio no toca versiones ya publicadas). */
export interface LegalDocumentChanges {
  readonly created: readonly LegalVersionProps[];
  readonly updatedDrafts: readonly LegalVersionProps[];
  readonly published: readonly LegalVersionProps[];
  readonly discarded: readonly string[];
}

const noDraft = () =>
  DomainError.notFound('content.legal_draft_not_found', 'El borrador no existe o ya se publicó');

export class LegalDocument {
  private created = new Set<string>();
  private updated = new Set<string>();
  private published = new Set<string>();
  private discarded = new Set<string>();

  private constructor(private props: LegalDocumentProps) {}

  static create(input: {
    id: string;
    code: string;
    type: LegalDocumentType;
    title: string;
  }): Result<LegalDocument, DomainError> {
    const code = input.code.trim();
    if (code.length > LEGAL_LIMITS.code || !CODE_PATTERN.test(code)) {
      return err(
        DomainError.validation(
          'content.invalid_code',
          'El código solo admite minúsculas, números y "_" (ej. "promo_cyber")',
        ),
      );
    }
    const title = requiredText(input.title, LEGAL_LIMITS.title, 'title');
    if (!title.ok) return title;
    return ok(new LegalDocument({ id: input.id, code, type: input.type, title: title.value, versions: [] }));
  }

  static restore(props: LegalDocumentProps): LegalDocument {
    return new LegalDocument(props);
  }

  get id(): string {
    return this.props.id;
  }
  get code(): string {
    return this.props.code;
  }

  snapshot(): LegalDocumentProps {
    return this.props;
  }

  get draft(): LegalVersionProps | null {
    return this.props.versions.find((v) => v.publishedAt === null) ?? null;
  }

  /** Última versión publicada (vigente o programada). */
  get latestPublished(): LegalVersionProps | null {
    return this.publishedVersions().at(-1) ?? null;
  }

  /** Versión vigente en `now`: la publicada más reciente cuya vigencia ya empezó. */
  currentVersion(now: Date): LegalVersionProps | null {
    return this.publishedVersions().findLast((v) => v.effectiveFrom <= now) ?? null;
  }

  createDraft(id: string, input: DraftInput, now: Date): Result<LegalVersionProps, DomainError> {
    if (this.draft !== null) {
      return err(
        DomainError.conflict(
          'content.legal_draft_exists',
          'Ya hay un borrador: edítalo, publícalo o descártalo',
          {
            draftId: this.draft.id,
          },
        ),
      );
    }
    const fields = draftFields(input, now);
    if (!fields.ok) return fields;
    const version: LegalVersionProps = {
      id,
      versionNumber: Math.max(0, ...this.props.versions.map((v) => v.versionNumber)) + 1,
      ...fields.value,
      publishedAt: null,
      publishedByStaffId: null,
      createdAt: now,
    };
    this.props = { ...this.props, versions: [...this.props.versions, version] };
    this.created.add(id);
    return ok(version);
  }

  updateDraft(versionId: string, input: DraftInput, now: Date): Result<LegalVersionProps, DomainError> {
    const draft = this.draft;
    if (draft?.id !== versionId) return err(noDraft());
    const fields = draftFields(input, now, draft.effectiveFrom);
    if (!fields.ok) return fields;
    const next = { ...draft, ...fields.value };
    this.replace(next);
    if (!this.created.has(versionId)) this.updated.add(versionId);
    return ok(next);
  }

  discardDraft(versionId: string): Result<void, DomainError> {
    if (this.draft?.id !== versionId) return err(noDraft());
    this.props = { ...this.props, versions: this.props.versions.filter((v) => v.id !== versionId) };
    if (this.created.delete(versionId)) return ok(undefined);
    this.updated.delete(versionId);
    this.discarded.add(versionId);
    return ok(undefined);
  }

  /**
   * Publica el borrador. Si su vigencia ya pasó, rige desde ahora (nunca con efecto
   * retroactivo) y no puede empezar antes que la última versión publicada.
   */
  publish(versionId: string, staffId: string, now: Date): Result<LegalVersionProps, DomainError> {
    const draft = this.draft;
    if (draft?.id !== versionId) return err(noDraft());
    const effectiveFrom = draft.effectiveFrom < now ? now : draft.effectiveFrom;
    const previous = this.latestPublished;
    if (previous !== null && effectiveFrom < previous.effectiveFrom) {
      return err(
        DomainError.businessRule(
          'content.legal_effective_before_previous',
          'La nueva versión no puede regir antes que la última publicada',
          { previousEffectiveFrom: previous.effectiveFrom.toISOString() },
        ),
      );
    }
    const next = { ...draft, effectiveFrom, publishedAt: now, publishedByStaffId: staffId };
    this.replace(next);
    this.updated.delete(versionId);
    this.published.add(versionId);
    return ok(next);
  }

  pullChanges(): LegalDocumentChanges {
    const byId = (ids: Set<string>) => this.props.versions.filter((v) => ids.has(v.id));
    // Un borrador creado y publicado en la misma operación se inserta ya publicado.
    const changes = {
      created: byId(this.created),
      updatedDrafts: byId(this.updated),
      published: byId(this.published).filter((v) => !this.created.has(v.id)),
      discarded: [...this.discarded],
    };
    this.created = new Set();
    this.updated = new Set();
    this.published = new Set();
    this.discarded = new Set();
    return changes;
  }

  private publishedVersions(): LegalVersionProps[] {
    return this.props.versions
      .filter((v) => v.publishedAt !== null)
      .sort((a, b) => a.versionNumber - b.versionNumber);
  }

  private replace(version: LegalVersionProps): void {
    this.props = {
      ...this.props,
      versions: this.props.versions.map((v) => (v.id === version.id ? version : v)),
    };
  }
}

function draftFields(
  input: DraftInput,
  now: Date,
  fallbackEffectiveFrom: Date = now,
): Result<Pick<LegalVersionProps, 'body' | 'summaryOfChanges' | 'effectiveFrom'>, DomainError> {
  const body = requiredText(input.body, LEGAL_LIMITS.body, 'body');
  if (!body.ok) return body;
  const summary = optionalText(input.summaryOfChanges ?? null, LEGAL_LIMITS.summary, 'summaryOfChanges');
  if (!summary.ok) return summary;
  const effectiveFrom =
    input.effectiveFrom === undefined ? fallbackEffectiveFrom : (input.effectiveFrom ?? now);
  return ok({ body: body.value, summaryOfChanges: summary.value, effectiveFrom });
}
