import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { inWindow } from '../../domain/common';
import { type PageBlock } from '../../domain/page';
import { isBannerVisible, STORE_SETTING_KEYS, type StoreSettings } from '../../domain/site';
import {
  type ContentReadModel,
  type LegalDocumentDetail,
  type LegalDocumentSummary,
  type LegalVersionRef,
  type MenuItemRow,
  type PageDetail,
  type PageSummary,
  type StoreBanner,
  type StoreLegalVersion,
  type StorePageLookup,
} from '../../application/queries';
import { PAGE_REDIRECT, toBanner } from './prisma-content.repositories';

type VersionRow = {
  id: string;
  versionNumber: number;
  effectiveFrom: Date;
  publishedAt: Date | null;
};

const ref = (v: VersionRow | undefined): LegalVersionRef | null =>
  v === undefined ? null : { id: v.id, versionNumber: v.versionNumber, effectiveFrom: v.effectiveFrom };

/** Publicadas en orden de número. Vigente = la última que ya empezó a regir. */
function splitVersions<T extends VersionRow>(versions: readonly T[], now: Date) {
  const published = versions
    .filter((v) => v.publishedAt !== null)
    .sort((a, b) => a.versionNumber - b.versionNumber);
  const current = published.findLast((v) => v.effectiveFrom <= now);
  const upcoming = published.find((v) => v.effectiveFrom > now);
  return { current, upcoming, draft: versions.find((v) => v.publishedAt === null) };
}

@Injectable()
export class PrismaContentReadModel implements ContentReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async listLegalDocuments(now: Date): Promise<LegalDocumentSummary[]> {
    const rows = await this.prisma.legalDocument.findMany({
      orderBy: { code: 'asc' },
      include: {
        versions: { select: { id: true, versionNumber: true, effectiveFrom: true, publishedAt: true } },
      },
    });
    return rows.map((row) => {
      const { current, upcoming, draft } = splitVersions(row.versions, now);
      return {
        code: row.code,
        type: row.type,
        title: row.title,
        current: ref(current),
        scheduled: ref(upcoming),
        draft: ref(draft),
      };
    });
  }

  async legalDocument(code: string): Promise<LegalDocumentDetail | null> {
    const row = await this.prisma.legalDocument.findUnique({
      where: { code },
      include: { versions: { orderBy: { versionNumber: 'desc' } } },
    });
    if (row === null) return null;
    return {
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
    };
  }

  async storeLegalVersion(
    code: string,
    versionNumber: number | 'current',
    now: Date,
  ): Promise<StoreLegalVersion | null> {
    const row = await this.prisma.legalDocument.findUnique({
      where: { code },
      include: { versions: { where: { publishedAt: { not: null } } } },
    });
    if (row === null) return null;
    const { current, upcoming } = splitVersions(row.versions, now);
    // Una versión concreta solo si ya rigió alguna vez (las programadas aún no se muestran).
    const version =
      versionNumber === 'current'
        ? current
        : row.versions.find((v) => v.versionNumber === versionNumber && v.effectiveFrom <= now);
    if (version === undefined) return null;
    return {
      code: row.code,
      type: row.type,
      title: row.title,
      versionId: version.id,
      versionNumber: version.versionNumber,
      effectiveFrom: version.effectiveFrom,
      body: version.body,
      upcoming:
        versionNumber === 'current' && upcoming !== undefined
          ? { versionNumber: upcoming.versionNumber, effectiveFrom: upcoming.effectiveFrom }
          : null,
    };
  }

  async listPages(): Promise<PageSummary[]> {
    const rows = await this.prisma.page.findMany({
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        slug: true,
        title: true,
        status: true,
        publishAt: true,
        unpublishAt: true,
        publishedAt: true,
        updatedAt: true,
        version: true,
      },
    });
    return rows.map((row) => ({ ...row, status: row.status === 'archived' ? 'hidden' : row.status }));
  }

  async page(id: string): Promise<PageDetail | null> {
    const row = await this.prisma.page.findUnique({ where: { id } });
    if (row === null) return null;
    return {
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
      updatedAt: row.updatedAt,
      version: row.version,
    };
  }

  async storePage(slug: string, now: Date): Promise<StorePageLookup | null> {
    const row = await this.prisma.page.findUnique({ where: { slug } });
    if (row !== null) {
      if (row.status !== 'published' || !inWindow(now, row.publishAt, row.unpublishAt)) return null;
      return {
        kind: 'page',
        page: {
          slug: row.slug,
          title: row.title,
          blocks: row.blocks as unknown as PageBlock[],
          seo: { title: row.seoTitle ?? row.title, description: row.seoDescription },
          updatedAt: row.updatedAt,
        },
      };
    }
    const redirect = await this.prisma.slugRedirect.findUnique({
      where: { entityType_fromSlug: { entityType: PAGE_REDIRECT, fromSlug: slug } },
    });
    if (redirect === null) return null;
    const target = await this.prisma.page.findUnique({ where: { id: redirect.toEntityId } });
    return target !== null &&
      target.status === 'published' &&
      inWindow(now, target.publishAt, target.unpublishAt)
      ? { kind: 'redirect', slug: target.slug }
      : null;
  }

  async listBanners(placement?: string) {
    const rows = await this.prisma.banner.findMany({
      where: placement === undefined ? {} : { placement },
      orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(toBanner);
  }

  async storeBanners(placement: string, now: Date): Promise<StoreBanner[]> {
    const rows = await this.prisma.banner.findMany({
      where: { placement, status: 'published' },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows
      .map(toBanner)
      .filter((banner) => isBannerVisible(banner, now))
      .map(({ id, title, imageUrl, altText, linkUrl }) => ({ id, title, imageUrl, altText, linkUrl }));
  }

  async menu(code: string, now: Date) {
    const menu = await this.prisma.menu.findUnique({
      where: { code },
      include: {
        items: {
          include: {
            category: { select: { slug: true } },
            page: { select: { slug: true, status: true, publishAt: true, unpublishAt: true } },
          },
        },
      },
    });
    if (menu === null) return null;
    const visibleCategoryIds = await this.visibleCategoryIds();
    const items: MenuItemRow[] = menu.items.map((item) => {
      const base = { id: item.id, parentId: item.parentId, label: item.label, sortOrder: item.sortOrder };
      if (item.categoryId !== null) {
        return {
          ...base,
          target: { type: 'category', categoryId: item.categoryId },
          targetSlug: item.category?.slug ?? null,
          targetVisible: visibleCategoryIds.has(item.categoryId),
        };
      }
      if (item.pageId !== null) {
        const page = item.page;
        return {
          ...base,
          target: { type: 'page', pageId: item.pageId },
          targetSlug: page?.slug ?? null,
          targetVisible: page?.status === 'published' && inWindow(now, page.publishAt, page.unpublishAt),
        };
      }
      return {
        ...base,
        target: item.url === null ? null : { type: 'url', url: item.url },
        targetSlug: null,
        targetVisible: true,
      };
    });
    return { code: menu.code, name: menu.name, items };
  }

  async storeSettings(): Promise<Partial<StoreSettings>> {
    const rows = await this.prisma.storeSetting.findMany({ where: { key: { in: [...STORE_SETTING_KEYS] } } });
    return Object.fromEntries(rows.map((row) => [row.key, row.value])) as Partial<StoreSettings>;
  }

  /** Categorías publicadas y sin un ancestro oculto (misma regla que la tienda). */
  private async visibleCategoryIds(): Promise<Set<string>> {
    const rows = await this.prisma.category.findMany({ select: { id: true, path: true, status: true } });
    const hidden = rows.filter((row) => row.status !== 'published').map((row) => row.path);
    return new Set(
      rows
        .filter((row) => !hidden.some((path) => row.path === path || row.path.startsWith(`${path}/`)))
        .map((row) => row.id),
    );
  }
}
