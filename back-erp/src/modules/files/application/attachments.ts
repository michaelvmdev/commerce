import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DeleteFile, GetFileContent, UploadFile, type StoredFileProps } from '@commerce/files';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK } from '../../../shared/application/tokens';
import {
  ATTACHMENT_OWNER_TYPES,
  type AttachmentOwnerRule,
  type AttachmentOwnerType,
  canRead,
  canWrite,
  isAttachmentOwnerType,
  ownerRuleOf,
  retentionUntil,
} from '../domain/attachment-owners';

/** Metadatos de un adjunto, sin su contenido. */
export interface AttachmentView {
  readonly id: string;
  readonly originalName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly classification: StoredFileProps['classification'];
  readonly ownerType: string | null;
  readonly ownerId: string | null;
  readonly uploadedBy: { readonly id: string; readonly name: string } | null;
  readonly retentionUntil: Date | null;
  readonly createdAt: Date;
}

export interface AttachmentDetails extends AttachmentView {
  /** Quien consulta puede borrarlo: tiene el permiso del dueño y no está en retención. */
  readonly canDelete: boolean;
}

export interface AttachmentDirectory {
  ownerExists(type: AttachmentOwnerType, id: string): Promise<boolean>;
  /** Vínculos propios del dueño (p. ej. `supplier_invoice_files`); idempotente. */
  linkUploaded(type: AttachmentOwnerType, ownerId: string, file: StoredFileProps): Promise<void>;
  /** Adjuntos vigentes del documento, los más recientes primero. */
  list(type: AttachmentOwnerType, ownerId: string): Promise<AttachmentView[]>;
  /** Un adjunto vigente (no borrado) o null. */
  find(fileId: string): Promise<AttachmentView | null>;
  recordDeletion(file: AttachmentView, actorId: string, at: Date): Promise<void>;
}

export const ATTACHMENT_DIRECTORY = Symbol('AttachmentDirectory');

export const MAX_ATTACHMENTS_PER_OWNER = 200;

export interface AttachmentUpload {
  readonly originalName: string;
  readonly contentType: string;
  readonly content: Uint8Array;
}

function ownerTypeOf(value: string): Result<AttachmentOwnerType, DomainError> {
  return isAttachmentOwnerType(value)
    ? ok(value)
    : err(
        DomainError.validation('files.unknown_owner_type', `No se adjuntan archivos a «${value}»`, {
          allowed: ATTACHMENT_OWNER_TYPES,
        }),
      );
}

function forbidden(rule: AttachmentOwnerRule, action: 'read' | 'write'): DomainError {
  const permission = action === 'read' ? rule.read : (rule.write ?? rule.read);
  return DomainError.forbidden(
    'files.forbidden',
    action === 'read' || rule.write !== null
      ? `Necesitas el permiso ${permission} para ${action === 'read' ? 'ver' : 'cambiar'} estos archivos`
      : 'Estos archivos los genera el sistema: no se adjuntan ni se borran a mano',
    { permission: action === 'read' ? rule.read : rule.write },
  );
}

function details(view: AttachmentView, staff: AuthenticatedStaff, now: Date): AttachmentDetails {
  const rule = ownerRuleOf(view.ownerType);
  const retained = view.retentionUntil !== null && view.retentionUntil.getTime() > now.getTime();
  return { ...view, canDelete: canWrite(rule, staff.permissions) && !retained };
}

export class AttachFileCommand {
  constructor(
    readonly staff: AuthenticatedStaff,
    readonly ownerType: string,
    readonly ownerId: string,
    readonly upload: AttachmentUpload,
  ) {}
}

@CommandHandler(AttachFileCommand)
export class AttachFileHandler implements ICommandHandler<
  AttachFileCommand,
  Result<AttachmentDetails, DomainError>
> {
  constructor(
    private readonly uploadFile: UploadFile,
    @Inject(ATTACHMENT_DIRECTORY) private readonly directory: AttachmentDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    staff,
    ownerType,
    ownerId,
    upload,
  }: AttachFileCommand): Promise<Result<AttachmentDetails, DomainError>> {
    const type = ownerTypeOf(ownerType);
    if (!type.ok) return type;
    const rule = ownerRuleOf(type.value);
    if (!canWrite(rule, staff.permissions)) return err(forbidden(rule, 'write'));
    if (!(await this.directory.ownerExists(type.value, ownerId))) {
      return err(
        DomainError.notFound('files.owner_not_found', 'El documento no existe', { ownerType, ownerId }),
      );
    }
    if ((await this.directory.list(type.value, ownerId)).length >= MAX_ATTACHMENTS_PER_OWNER) {
      return err(
        DomainError.businessRule('files.too_many_attachments', 'El documento ya tiene demasiados adjuntos', {
          max: MAX_ATTACHMENTS_PER_OWNER,
        }),
      );
    }
    const now = this.clock.now();
    const uploaded = await this.uploadFile.execute({
      ...upload,
      classification: rule.classification,
      owner: { type: type.value, id: ownerId },
      uploadedBy: { type: 'user', id: staff.userId },
      retentionUntil: retentionUntil(rule, now),
    });
    if (!uploaded.ok) return uploaded;
    await this.directory.linkUploaded(type.value, ownerId, uploaded.value);
    const view = await this.directory.find(uploaded.value.id);
    if (view === null) throw new Error(`El adjunto ${uploaded.value.id} no quedó registrado`);
    return ok(details(view, staff, now));
  }
}

export class DeleteAttachmentCommand {
  constructor(
    readonly staff: AuthenticatedStaff,
    readonly fileId: string,
  ) {}
}

@CommandHandler(DeleteAttachmentCommand)
export class DeleteAttachmentHandler implements ICommandHandler<
  DeleteAttachmentCommand,
  Result<void, DomainError>
> {
  constructor(
    private readonly deleteFile: DeleteFile,
    @Inject(ATTACHMENT_DIRECTORY) private readonly directory: AttachmentDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ staff, fileId }: DeleteAttachmentCommand): Promise<Result<void, DomainError>> {
    const view = await this.directory.find(fileId);
    if (view === null) return err(notFound(fileId));
    const rule = ownerRuleOf(view.ownerType);
    if (!canRead(rule, staff.permissions)) return err(notFound(fileId));
    if (!canWrite(rule, staff.permissions)) return err(forbidden(rule, 'write'));
    const deleted = await this.deleteFile.execute(fileId);
    if (!deleted.ok) return deleted;
    await this.directory.recordDeletion(view, staff.userId, this.clock.now());
    return ok(undefined);
  }
}

function notFound(fileId: string): DomainError {
  return DomainError.notFound('file.not_found', 'Archivo no encontrado', { fileId });
}

export class ListAttachmentsQuery {
  constructor(
    readonly staff: AuthenticatedStaff,
    readonly ownerType: string,
    readonly ownerId: string,
  ) {}
}

@QueryHandler(ListAttachmentsQuery)
export class ListAttachmentsHandler implements IQueryHandler<
  ListAttachmentsQuery,
  Result<{ items: AttachmentDetails[]; canAttach: boolean }, DomainError>
> {
  constructor(
    @Inject(ATTACHMENT_DIRECTORY) private readonly directory: AttachmentDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    staff,
    ownerType,
    ownerId,
  }: ListAttachmentsQuery): Promise<Result<{ items: AttachmentDetails[]; canAttach: boolean }, DomainError>> {
    const type = ownerTypeOf(ownerType);
    if (!type.ok) return type;
    const rule = ownerRuleOf(type.value);
    if (!canRead(rule, staff.permissions)) return err(forbidden(rule, 'read'));
    const now = this.clock.now();
    const items = await this.directory.list(type.value, ownerId);
    return ok({
      items: items.map((item) => details(item, staff, now)),
      canAttach: canWrite(rule, staff.permissions),
    });
  }
}

/** Un adjunto que quien consulta puede ver; si no, 404 (no revela que existe). */
async function visible(
  directory: AttachmentDirectory,
  staff: AuthenticatedStaff,
  fileId: string,
): Promise<Result<AttachmentView, DomainError>> {
  const view = await directory.find(fileId);
  if (view === null || !canRead(ownerRuleOf(view.ownerType), staff.permissions)) return err(notFound(fileId));
  return ok(view);
}

export class GetAttachmentQuery {
  constructor(
    readonly staff: AuthenticatedStaff,
    readonly fileId: string,
  ) {}
}

@QueryHandler(GetAttachmentQuery)
export class GetAttachmentHandler implements IQueryHandler<
  GetAttachmentQuery,
  Result<AttachmentDetails, DomainError>
> {
  constructor(
    @Inject(ATTACHMENT_DIRECTORY) private readonly directory: AttachmentDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ staff, fileId }: GetAttachmentQuery): Promise<Result<AttachmentDetails, DomainError>> {
    const view = await visible(this.directory, staff, fileId);
    return view.ok ? ok(details(view.value, staff, this.clock.now())) : view;
  }
}

export class GetAttachmentContentQuery {
  constructor(
    readonly staff: AuthenticatedStaff,
    readonly fileId: string,
  ) {}
}

export interface AttachmentContent {
  readonly file: AttachmentView;
  readonly content: Uint8Array;
}

@QueryHandler(GetAttachmentContentQuery)
export class GetAttachmentContentHandler implements IQueryHandler<
  GetAttachmentContentQuery,
  Result<AttachmentContent, DomainError>
> {
  constructor(
    private readonly getContent: GetFileContent,
    @Inject(ATTACHMENT_DIRECTORY) private readonly directory: AttachmentDirectory,
  ) {}

  async execute({
    staff,
    fileId,
  }: GetAttachmentContentQuery): Promise<Result<AttachmentContent, DomainError>> {
    const view = await visible(this.directory, staff, fileId);
    if (!view.ok) return view;
    const found = await this.getContent.execute(fileId);
    return found.ok ? ok({ file: view.value, content: found.value.content }) : found;
  }
}
