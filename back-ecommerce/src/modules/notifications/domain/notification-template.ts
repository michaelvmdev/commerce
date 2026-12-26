import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { type BuiltinTemplate } from './default-templates';
import { type NotificationCategory, type NotificationChannel } from './delivery';
import { type ParsedContent, type TemplateContent, validateContent } from './template';

/**
 * Plantilla de una comunicación (doc 09 §7) con sus **versiones inmutables**: editar es crear
 * una versión nueva y activarla; el registro de envíos guarda qué versión salió. Sin versión
 * activa se usa la de fábrica (`BuiltinTemplate`) si existe.
 */

export interface TemplateVersionProps {
  readonly id: string;
  readonly versionNumber: number;
  readonly subject: string;
  readonly bodyHtml: string;
  readonly bodyText: string;
  readonly createdByStaffId: string | null;
  readonly createdAt: Date;
}

export interface NotificationTemplateProps {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly channel: NotificationChannel;
  readonly category: NotificationCategory;
  readonly description: string | null;
  readonly activeVersionNumber: number | null;
  readonly isActive: boolean;
  readonly versions: readonly TemplateVersionProps[];
}

export type EffectiveContent =
  | { readonly source: 'version'; readonly version: TemplateVersionProps; readonly parsed: ParsedContent }
  | { readonly source: 'builtin'; readonly parsed: ParsedContent };

const MAX_VERSIONS = 200;

/** Variable con el enlace de baja: obligatoria en las plantillas de marketing. */
export const UNSUBSCRIBE_VARIABLE = 'unsubscribeUrl';

/**
 * Variable reservada con la dirección de respuesta (`Reply-To`): la usan los tickets de soporte
 * para que la respuesta del cliente vuelva al ticket (doc 21 §4). Se guarda con las variables,
 * así que también vale en los reintentos.
 */
export const REPLY_TO_VARIABLE = 'replyTo';

export class NotificationTemplate {
  private props: NotificationTemplateProps;
  private readonly added: TemplateVersionProps[] = [];
  private dirty = false;

  private constructor(
    props: NotificationTemplateProps,
    readonly builtin: BuiltinTemplate | null,
  ) {
    this.props = props;
  }

  static restore(props: NotificationTemplateProps, builtin: BuiltinTemplate | null): NotificationTemplate {
    return new NotificationTemplate(props, builtin);
  }

  get id(): string {
    return this.props.id;
  }

  get code(): string {
    return this.props.code;
  }

  get category(): NotificationCategory {
    return this.props.category;
  }

  get channel(): NotificationChannel {
    return this.props.channel;
  }

  get isActive(): boolean {
    return this.props.isActive;
  }

  get snapshot(): NotificationTemplateProps {
    return this.props;
  }

  /** Obligatoria (no se desactiva): aviso de servicio u obligación legal. */
  get mandatory(): boolean {
    return this.builtin?.mandatory ?? false;
  }

  /** Las de fábrica y, en todo correo de marketing, el enlace de baja en un clic (doc 09 §5). */
  get requiredVariables(): readonly string[] {
    const required = this.builtin?.required ?? [];
    return this.props.category === 'marketing' && !required.includes(UNSUBSCRIBE_VARIABLE)
      ? [...required, UNSUBSCRIBE_VARIABLE]
      : required;
  }

  /** Versiones creadas en esta operación (el repositorio las inserta). */
  get addedVersions(): readonly TemplateVersionProps[] {
    return this.added;
  }

  /** Cambió el puntero activo o el estado (el repositorio actualiza la fila). */
  get changed(): boolean {
    return this.dirty;
  }

  /** Contenido que sale hoy: la versión activa o, sin ella, la de fábrica. */
  effectiveContent(): EffectiveContent | null {
    const active = this.props.versions.find((v) => v.versionNumber === this.props.activeVersionNumber);
    if (active !== undefined) {
      const parsed = validateContent(active, []);
      // Una versión guardada siempre se validó al crearla; si no parsea, se cae a la de fábrica.
      if (parsed.ok) return { source: 'version', version: active, parsed: parsed.value };
    }
    if (this.builtin === null) return null;
    const parsed = validateContent(this.builtin.content, []);
    return parsed.ok ? { source: 'builtin', parsed: parsed.value } : null;
  }

  /** Valida (sintaxis, tamaños, variables obligatorias) sin guardar: para la vista previa. */
  check(content: TemplateContent): Result<ParsedContent, DomainError> {
    return validateContent(content, this.requiredVariables);
  }

  addVersion(input: {
    id: string;
    content: TemplateContent;
    staffId: string | null;
    now: Date;
    activate: boolean;
  }): Result<TemplateVersionProps, DomainError> {
    if (this.props.channel !== 'email') {
      return err(
        DomainError.businessRule(
          'notifications.channel_unsupported',
          'Por ahora solo hay plantillas de correo',
        ),
      );
    }
    const checked = this.check(input.content);
    if (!checked.ok) return checked;
    if (this.props.versions.length >= MAX_VERSIONS) {
      return err(
        DomainError.businessRule('notifications.too_many_versions', 'La plantilla llegó a 200 versiones'),
      );
    }
    const versionNumber = Math.max(0, ...this.props.versions.map((v) => v.versionNumber)) + 1;
    const version: TemplateVersionProps = {
      id: input.id,
      versionNumber,
      subject: input.content.subject.trim(),
      bodyHtml: input.content.bodyHtml,
      bodyText: input.content.bodyText,
      createdByStaffId: input.staffId,
      createdAt: input.now,
    };
    this.added.push(version);
    this.props = { ...this.props, versions: [...this.props.versions, version] };
    if (input.activate) this.setActiveVersion(versionNumber);
    return ok(version);
  }

  /** Activa una versión; `null` vuelve a la de fábrica (si existe). */
  activate(versionNumber: number | null): Result<void, DomainError> {
    if (versionNumber === null) {
      if (this.builtin === null) {
        return err(
          DomainError.businessRule(
            'notifications.no_builtin',
            'Esta plantilla no tiene versión de fábrica: activa una versión',
          ),
        );
      }
    } else if (!this.props.versions.some((v) => v.versionNumber === versionNumber)) {
      return err(DomainError.notFound('notifications.version_not_found', 'La versión no existe'));
    }
    this.setActiveVersion(versionNumber);
    return ok(undefined);
  }

  enable(): void {
    if (this.props.isActive) return;
    this.props = { ...this.props, isActive: true };
    this.dirty = true;
  }

  disable(): Result<void, DomainError> {
    if (this.mandatory) {
      return err(
        DomainError.businessRule(
          'notifications.template_mandatory',
          'Esta comunicación es obligatoria y no se puede desactivar',
        ),
      );
    }
    if (this.props.isActive) {
      this.props = { ...this.props, isActive: false };
      this.dirty = true;
    }
    return ok(undefined);
  }

  private setActiveVersion(versionNumber: number | null): void {
    if (this.props.activeVersionNumber === versionNumber) return;
    this.props = { ...this.props, activeVersionNumber: versionNumber };
    this.dirty = true;
  }
}
