import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { Page, type PagePatch } from '../domain/page';
import { PAGE_REPOSITORY, type PageRepository } from '../domain/repositories';

export interface PageRef {
  readonly id: string;
  readonly version: number;
}

const slugTaken = (slug: string) =>
  DomainError.conflict('content.slug_taken', `Ya hay una página con el slug "${slug}"`, { slug });

export class CreatePageCommand {
  constructor(
    readonly slug: string,
    readonly title: string,
  ) {}
}

/** Página nueva en borrador (se completa con bloques y luego se publica). */
@CommandHandler(CreatePageCommand)
export class CreatePageHandler implements ICommandHandler<CreatePageCommand, Result<PageRef, DomainError>> {
  constructor(
    @Inject(PAGE_REPOSITORY) private readonly pages: PageRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: CreatePageCommand): Promise<Result<PageRef, DomainError>> {
    const created = Page.create({
      id: this.ids.next(),
      slug: cmd.slug,
      title: cmd.title,
      now: this.clock.now(),
    });
    if (!created.ok) return created;
    const page = created.value;
    if (await this.pages.slugTaken(page.slug)) return err(slugTaken(page.slug));
    await this.pages.save(page);
    return ok({ id: page.id, version: 0 });
  }
}

export type PageOperation =
  | { readonly kind: 'update'; readonly patch: PagePatch }
  | { readonly kind: 'publish' }
  | { readonly kind: 'hide' };

export class ChangePageCommand {
  constructor(
    readonly pageId: string,
    readonly expectedVersion: number,
    readonly operation: PageOperation,
  ) {}
}

/** Edita, publica u oculta una página con la versión que el usuario vio. */
@CommandHandler(ChangePageCommand)
export class ChangePageHandler implements ICommandHandler<ChangePageCommand, Result<PageRef, DomainError>> {
  constructor(
    @Inject(PAGE_REPOSITORY) private readonly pages: PageRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ChangePageCommand): Promise<Result<PageRef, DomainError>> {
    const page = await this.pages.findById(cmd.pageId);
    if (page === null) return err(DomainError.notFound('content.page_not_found', 'La página no existe'));
    if (page.version !== cmd.expectedVersion) {
      return err(
        DomainError.conflict('content.version_mismatch', 'La página cambió mientras la editabas; recarga', {
          currentVersion: page.version,
        }),
      );
    }
    const now = this.clock.now();
    const { operation } = cmd;
    const result =
      operation.kind === 'update'
        ? page.update(operation.patch, now)
        : operation.kind === 'publish'
          ? page.publish(now)
          : ok(page.hide(now));
    if (!result.ok) return result;
    if (operation.kind === 'update' && operation.patch.slug !== undefined) {
      if (await this.pages.slugTaken(page.slug, page.id)) return err(slugTaken(page.slug));
    }
    if (page.pullDomainEvents().length === 0) return ok({ id: page.id, version: page.version });
    await this.pages.save(page);
    return ok({ id: page.id, version: page.version + 1 });
  }
}
