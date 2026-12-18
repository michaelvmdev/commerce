import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { Prisma } from '../../../../generated/prisma/client';
import { SYNCED_COMPANY_PROFILE_KEY } from '../../../../shared/application/store-policies';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { LegalDocument, type LegalVersionProps } from '../../domain/legal-document';
import { Page, type PageBlock } from '../../domain/page';
import {
  type BannerRepository,
  type LegalDocumentRepository,
  type MenuRepository,
  type PageRepository,
  type StoreSettingsRepository,
} from '../../domain/repositories';
import {
  type BannerProps,
  type MenuItemProps,
  type StoreSettingKey,
  type StoreSettings,
} from '../../domain/site';

/** Tipo de entidad en `slug_redirects` (compartida con el catálogo). */
export const PAGE_REDIRECT = 'page';

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

@Injectable()
export class PrismaLegalDocumentRepository implements LegalDocumentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByCode(code: string): Promise<LegalDocument | null> {
    const row = await this.prisma.legalDocument.findUnique({ where: { code }, include: { versions: true } });
    if (row === null) return null;
    return LegalDocument.restore({
      id: row.id,
      code: row.code,
      type: row.type,
      title: row.title,
      versions: row.versions.map((v) => ({
        id: v.id,
        versionNumber: v.versionNumber,
        body: v.body,
        summaryOfChanges: v.summaryOfChanges,
        effectiveFrom: v.effectiveFrom,
        publishedAt: v.publishedAt,
        publishedByStaffId: v.publishedByStaffId,
        createdAt: v.createdAt,
      })),
    });
  }

  async create(document: LegalDocument): Promise<boolean> {
    const { id, code, type, title } = document.snapshot();
    try {
      await this.prisma.legalDocument.create({ data: { id, code, type, title } });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async save(document: LegalDocument): Promise<void> {
    const changes = document.pullChanges();
    const conflict = () => new ConcurrencyConflictError('LegalDocument', document.id);
    try {
      await this.prisma.$transaction(async (tx) => {
        for (const version of changes.created) {
          // (documento, número) es único: si otro creó una versión a la vez, gana el primero.
          await tx.legalDocumentVersion.create({
            data: { ...versionRow(version), legalDocumentId: document.id },
          });
        }
        // Solo borradores: la BD rechaza tocar una versión publicada.
        for (const version of [...changes.updatedDrafts, ...changes.published]) {
          const { count } = await tx.legalDocumentVersion.updateMany({
            where: { id: version.id, publishedAt: null },
            data: versionRow(version),
          });
          if (count !== 1) throw conflict();
        }
        if (changes.discarded.length > 0) {
          const { count } = await tx.legalDocumentVersion.deleteMany({
            where: { id: { in: [...changes.discarded] }, publishedAt: null },
          });
          if (count !== changes.discarded.length) throw conflict();
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict();
      throw error;
    }
  }
}

function versionRow(v: LegalVersionProps) {
  return {
    id: v.id,
    versionNumber: v.versionNumber,
    body: v.body,
    summaryOfChanges: v.summaryOfChanges,
    effectiveFrom: v.effectiveFrom,
    publishedAt: v.publishedAt,
    publishedByStaffId: v.publishedByStaffId,
    createdAt: v.createdAt,
  };
}

@Injectable()
export class PrismaPageRepository implements PageRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Page | null> {
    const row = await this.prisma.page.findUnique({ where: { id } });
    if (row === null) return null;
    return Page.restore({
      id: row.id,
      slug: row.slug,
      title: row.title,
      blocks: row.blocks as unknown as PageBlock[],
      seoTitle: row.seoTitle,
      seoDescription: row.seoDescription,
      status: row.status === 'archived' ? 'hidden' : row.status,
      publishAt: row.publishAt,
      unpublishAt: row.unpublishAt,
      publishedAt: row.publishedAt,
      version: row.version,
    });
  }

  async slugTaken(slug: string, exceptId?: string): Promise<boolean> {
    const row = await this.prisma.page.findUnique({ where: { slug }, select: { id: true } });
    return row !== null && row.id !== exceptId;
  }

  async save(page: Page): Promise<void> {
    const s = page.snapshot();
    const data = {
      slug: s.slug,
      title: s.title,
      blocks: s.blocks as unknown as Prisma.InputJsonValue,
      seoTitle: s.seoTitle,
      seoDescription: s.seoDescription,
      status: s.status,
      publishAt: s.publishAt,
      unpublishAt: s.unpublishAt,
      publishedAt: s.publishedAt,
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        const exists = await tx.page.findUnique({ where: { id: s.id }, select: { id: true } });
        if (exists === null) {
          await tx.page.create({ data: { id: s.id, ...data, version: 0 } });
        } else {
          const { count } = await tx.page.updateMany({
            where: { id: s.id, version: s.version },
            data: { ...data, version: { increment: 1 } },
          });
          if (count === 0) throw new ConcurrencyConflictError('Page', s.id);
        }
        // El slug vigente nunca es una redirección (por si la página vuelve a uno anterior).
        await tx.slugRedirect.deleteMany({ where: { entityType: PAGE_REDIRECT, fromSlug: s.slug } });
        const from = page.slugToRedirect;
        if (from !== null) {
          await tx.slugRedirect.upsert({
            where: { entityType_fromSlug: { entityType: PAGE_REDIRECT, fromSlug: from } },
            create: { entityType: PAGE_REDIRECT, fromSlug: from, toEntityId: s.id },
            update: { toEntityId: s.id },
          });
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConcurrencyConflictError('Page', s.id);
      throw error;
    }
  }
}

@Injectable()
export class PrismaBannerRepository implements BannerRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<BannerProps | null> {
    const row = await this.prisma.banner.findUnique({ where: { id } });
    return row === null ? null : toBanner(row);
  }

  async save(banner: BannerProps): Promise<void> {
    const { id, ...data } = banner;
    await this.prisma.banner.upsert({ where: { id }, create: { id, ...data }, update: data });
  }

  async delete(id: string): Promise<void> {
    await this.prisma.banner.deleteMany({ where: { id } });
  }
}

export function toBanner(row: {
  id: string;
  placement: string;
  title: string | null;
  imageUrl: string;
  altText: string;
  linkUrl: string | null;
  sortOrder: number;
  startsAt: Date | null;
  endsAt: Date | null;
  status: 'draft' | 'published' | 'hidden' | 'archived';
}): BannerProps {
  return {
    id: row.id,
    placement: row.placement,
    title: row.title,
    imageUrl: row.imageUrl,
    altText: row.altText,
    linkUrl: row.linkUrl,
    sortOrder: row.sortOrder,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    status: row.status === 'archived' ? 'hidden' : row.status,
  };
}

@Injectable()
export class PrismaMenuRepository implements MenuRepository {
  constructor(private readonly prisma: PrismaService) {}

  async exists(code: string): Promise<boolean> {
    return (await this.prisma.menu.count({ where: { code } })) === 1;
  }

  async missingTargets(categoryIds: readonly string[], pageIds: readonly string[]): Promise<string[]> {
    const [categories, pages] = await Promise.all([
      this.prisma.category.findMany({ where: { id: { in: [...categoryIds] } }, select: { id: true } }),
      this.prisma.page.findMany({ where: { id: { in: [...pageIds] } }, select: { id: true } }),
    ]);
    const found = new Set([...categories, ...pages].map((row) => row.id));
    return [...new Set([...categoryIds, ...pageIds])].filter((id) => !found.has(id));
  }

  async replaceItems(code: string, items: readonly MenuItemProps[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const menu = await tx.menu.update({ where: { code }, data: { updatedAt: new Date() } });
      await tx.menuItem.deleteMany({ where: { menuId: menu.id } });
      // En orden: los padres van antes que sus hijos (lo garantiza flattenMenu).
      for (const item of items) {
        await tx.menuItem.create({
          data: {
            id: item.id,
            menuId: menu.id,
            parentId: item.parentId,
            label: item.label,
            sortOrder: item.sortOrder,
            url: item.target?.type === 'url' ? item.target.url : null,
            categoryId: item.target?.type === 'category' ? item.target.categoryId : null,
            pageId: item.target?.type === 'page' ? item.target.pageId : null,
          },
        });
      }
    });
  }
}

@Injectable()
export class PrismaStoreSettingsRepository implements StoreSettingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async save<K extends StoreSettingKey>(key: K, value: StoreSettings[K], staffId: string): Promise<void> {
    const json = value as unknown as Prisma.InputJsonValue;
    await this.prisma.storeSetting.upsert({
      where: { key },
      create: { key, value: json, updatedByStaffId: staffId },
      update: { value: json, updatedByStaffId: staffId },
    });
  }

  async legalIdentitySyncedFromErp(): Promise<boolean> {
    return (await this.prisma.syncedParameter.count({ where: { key: SYNCED_COMPANY_PROFILE_KEY } })) > 0;
  }
}
