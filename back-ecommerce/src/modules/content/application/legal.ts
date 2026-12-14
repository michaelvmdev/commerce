import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type DraftInput,
  LegalDocument,
  type LegalDocumentType,
  type LegalVersionProps,
} from '../domain/legal-document';
import { LEGAL_DOCUMENT_REPOSITORY, type LegalDocumentRepository } from '../domain/repositories';

/** Carga un texto legal, aplica la operación y guarda los cambios. */
abstract class LegalCommandSupport {
  constructor(
    protected readonly documents: LegalDocumentRepository,
    protected readonly clock: Clock,
  ) {}

  protected async change<T>(
    code: string,
    operation: (document: LegalDocument, now: Date) => Result<T, DomainError>,
  ): Promise<Result<T, DomainError>> {
    const document = await this.documents.findByCode(code);
    if (document === null) {
      return err(
        DomainError.notFound('content.legal_document_not_found', `No existe el texto legal "${code}"`),
      );
    }
    const result = operation(document, this.clock.now());
    if (result.ok) await this.documents.save(document);
    return result;
  }
}

export class CreateLegalDocumentCommand {
  constructor(
    readonly code: string,
    readonly type: LegalDocumentType,
    readonly title: string,
  ) {}
}

/** Nuevo texto legal (p. ej. T&C de una campaña). Los de la tienda vienen en la semilla. */
@CommandHandler(CreateLegalDocumentCommand)
export class CreateLegalDocumentHandler implements ICommandHandler<
  CreateLegalDocumentCommand,
  Result<{ code: string }, DomainError>
> {
  constructor(
    @Inject(LEGAL_DOCUMENT_REPOSITORY) private readonly documents: LegalDocumentRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: CreateLegalDocumentCommand): Promise<Result<{ code: string }, DomainError>> {
    const created = LegalDocument.create({
      id: this.ids.next(),
      code: cmd.code,
      type: cmd.type,
      title: cmd.title,
    });
    if (!created.ok) return created;
    if (!(await this.documents.create(created.value))) {
      return err(
        DomainError.conflict(
          'content.legal_code_taken',
          `Ya existe un texto legal con el código "${cmd.code}"`,
        ),
      );
    }
    return ok({ code: created.value.code });
  }
}

export class CreateLegalDraftCommand {
  constructor(
    readonly code: string,
    readonly input: DraftInput,
  ) {}
}

@CommandHandler(CreateLegalDraftCommand)
export class CreateLegalDraftHandler
  extends LegalCommandSupport
  implements ICommandHandler<CreateLegalDraftCommand, Result<LegalVersionProps, DomainError>>
{
  constructor(
    @Inject(LEGAL_DOCUMENT_REPOSITORY) documents: LegalDocumentRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {
    super(documents, clock);
  }

  execute(cmd: CreateLegalDraftCommand): Promise<Result<LegalVersionProps, DomainError>> {
    return this.change(cmd.code, (document, now) => document.createDraft(this.ids.next(), cmd.input, now));
  }
}

export class UpdateLegalDraftCommand {
  constructor(
    readonly code: string,
    readonly versionId: string,
    readonly input: DraftInput,
  ) {}
}

@CommandHandler(UpdateLegalDraftCommand)
export class UpdateLegalDraftHandler
  extends LegalCommandSupport
  implements ICommandHandler<UpdateLegalDraftCommand, Result<LegalVersionProps, DomainError>>
{
  constructor(
    @Inject(LEGAL_DOCUMENT_REPOSITORY) documents: LegalDocumentRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(documents, clock);
  }

  execute(cmd: UpdateLegalDraftCommand): Promise<Result<LegalVersionProps, DomainError>> {
    return this.change(cmd.code, (document, now) => document.updateDraft(cmd.versionId, cmd.input, now));
  }
}

export class DiscardLegalDraftCommand {
  constructor(
    readonly code: string,
    readonly versionId: string,
  ) {}
}

@CommandHandler(DiscardLegalDraftCommand)
export class DiscardLegalDraftHandler
  extends LegalCommandSupport
  implements ICommandHandler<DiscardLegalDraftCommand, Result<void, DomainError>>
{
  constructor(
    @Inject(LEGAL_DOCUMENT_REPOSITORY) documents: LegalDocumentRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(documents, clock);
  }

  execute(cmd: DiscardLegalDraftCommand): Promise<Result<void, DomainError>> {
    return this.change(cmd.code, (document) => document.discardDraft(cmd.versionId));
  }
}

export class PublishLegalVersionCommand {
  constructor(
    readonly code: string,
    readonly versionId: string,
    readonly staffId: string,
  ) {}
}

/** Publica el borrador: desde aquí la versión es inmutable (trigger en la BD). */
@CommandHandler(PublishLegalVersionCommand)
export class PublishLegalVersionHandler
  extends LegalCommandSupport
  implements ICommandHandler<PublishLegalVersionCommand, Result<LegalVersionProps, DomainError>>
{
  constructor(
    @Inject(LEGAL_DOCUMENT_REPOSITORY) documents: LegalDocumentRepository,
    @Inject(CLOCK) clock: Clock,
  ) {
    super(documents, clock);
  }

  execute(cmd: PublishLegalVersionCommand): Promise<Result<LegalVersionProps, DomainError>> {
    return this.change(cmd.code, (document, now) => document.publish(cmd.versionId, cmd.staffId, now));
  }
}
