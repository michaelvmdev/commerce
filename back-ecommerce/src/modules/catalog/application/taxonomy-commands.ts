import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { ID_GENERATOR } from '../../../shared/application/tokens';
import { TAXONOMY_REPOSITORY, type TaxonomyRepository } from '../domain/repositories';
import { type CategoryPatch, newBrand, newCategory, updateCategory } from '../domain/taxonomy';

export class CreateCategoryCommand {
  constructor(
    readonly input: {
      readonly name: string;
      readonly slug?: string;
      readonly parentId?: string | null;
      readonly sortOrder?: number;
      readonly description?: string | null;
      readonly seoTitle?: string | null;
      readonly seoDescription?: string | null;
    },
  ) {}
}

@CommandHandler(CreateCategoryCommand)
export class CreateCategoryHandler implements ICommandHandler<
  CreateCategoryCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(TAXONOMY_REPOSITORY) private readonly taxonomy: TaxonomyRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input }: CreateCategoryCommand): Promise<Result<{ id: string }, DomainError>> {
    const parent = input.parentId ? await this.taxonomy.findCategory(input.parentId) : null;
    if (input.parentId && parent === null) {
      return err(
        DomainError.validation('catalog.unknown_category', 'La categoría padre no existe', {
          categoryIds: [input.parentId],
        }),
      );
    }
    const created = newCategory({ ...input, id: this.ids.next(), parent });
    if (!created.ok) return created;
    if (await this.taxonomy.categorySlugTaken(created.value.slug)) {
      return err(
        DomainError.conflict('catalog.slug_taken', 'Otra categoría ya usa ese slug', {
          slug: created.value.slug,
        }),
      );
    }
    await this.taxonomy.createCategory(created.value);
    return ok({ id: created.value.id });
  }
}

export class UpdateCategoryCommand {
  constructor(
    readonly categoryId: string,
    readonly patch: CategoryPatch,
  ) {}
}

@CommandHandler(UpdateCategoryCommand)
export class UpdateCategoryHandler implements ICommandHandler<
  UpdateCategoryCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(TAXONOMY_REPOSITORY) private readonly taxonomy: TaxonomyRepository) {}

  async execute({ categoryId, patch }: UpdateCategoryCommand): Promise<Result<void, DomainError>> {
    const current = await this.taxonomy.findCategory(categoryId);
    if (current === null) {
      return err(
        DomainError.notFound('catalog.category_not_found', 'La categoría no existe', { categoryId }),
      );
    }
    const updated = updateCategory(current, patch);
    if (!updated.ok) return updated;
    await this.taxonomy.updateCategory(updated.value);
    return ok(undefined);
  }
}

export class CreateBrandCommand {
  constructor(
    readonly name: string,
    readonly slug?: string,
  ) {}
}

@CommandHandler(CreateBrandCommand)
export class CreateBrandHandler implements ICommandHandler<
  CreateBrandCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(TAXONOMY_REPOSITORY) private readonly taxonomy: TaxonomyRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ name, slug }: CreateBrandCommand): Promise<Result<{ id: string }, DomainError>> {
    const created = newBrand({ id: this.ids.next(), name, ...(slug === undefined ? {} : { slug }) });
    if (!created.ok) return created;
    if (await this.taxonomy.brandSlugTaken(created.value.slug)) {
      return err(
        DomainError.conflict('catalog.slug_taken', 'Otra marca ya usa ese slug', {
          slug: created.value.slug,
        }),
      );
    }
    await this.taxonomy.createBrand(created.value);
    return ok({ id: created.value.id });
  }
}
