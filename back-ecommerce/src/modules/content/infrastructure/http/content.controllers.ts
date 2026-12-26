import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseFilePipeBuilder,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiMovedPermanentlyResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { type Response } from 'express';
import { DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { DomainErrorException, unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  CreateLegalDocumentCommand,
  CreateLegalDraftCommand,
  DiscardLegalDraftCommand,
  PublishLegalVersionCommand,
  UpdateLegalDraftCommand,
} from '../../application/legal';
import {
  ChangePageCommand,
  CreatePageCommand,
  type PageOperation,
  type PageRef,
} from '../../application/pages';
import {
  GetLegalDocumentQuery,
  GetMenuQuery,
  GetPageQuery,
  GetStoreBannersQuery,
  GetStoreLegalQuery,
  GetStoreMenuQuery,
  GetStorePageQuery,
  GetStoreSettingsQuery,
  type LegalDocumentDetail,
  type LegalDocumentSummary,
  ListBannersQuery,
  ListLegalDocumentsQuery,
  ListPagesQuery,
  type MenuItemView,
  type PageDetail,
  type PageSummary,
  type StoreBanner,
  type StoreLegalVersion,
  type StoreMenuItem,
  type StorePage,
  type StorePageLookup,
} from '../../application/queries';
import {
  DeleteBannerCommand,
  ReplaceMenuItemsCommand,
  SaveBannerCommand,
  SaveStoreSettingCommand,
  SetBannerStatusCommand,
  UploadContentImageCommand,
} from '../../application/site';
import { type LegalVersionProps } from '../../domain/legal-document';
import { type BannerInput, type BannerProps, type StoreSettings } from '../../domain/site';
import {
  BannerRequestDto,
  CreateLegalDocumentRequestDto,
  CreatePageRequestDto,
  IdParamsDto,
  LegalCodeParamsDto,
  LegalDraftRequestDto,
  LegalVersionParamsDto,
  MenuCodeParamsDto,
  MenuItemDto,
  PlacementQueryDto,
  ReplaceMenuRequestDto,
  RequiredPlacementQueryDto,
  SettingKeyParamsDto,
  SlugParamsDto,
  StoreLegalVersionParamsDto,
  StoreSettingRequestDto,
  UpdatePageRequestDto,
  VersionedDto,
} from './content-dtos';

const WRITE = 'ecommerce:content.write';
/** Publicar textos legales y cambiar los datos legales de la empresa. */
const LEGAL = 'ecommerce:legal.publish';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Lo público cambia poco: un minuto en el CDN/ISR del front. */
const STORE_CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

interface UploadedImage {
  readonly originalname: string;
  readonly mimetype: string;
  readonly buffer: Buffer;
}

/**
 * Contenido de la tienda en el backoffice (doc 17 §3.3): textos legales versionados,
 * páginas, banners, menús, datos de la tienda e imágenes.
 */
@ApiTags('backoffice · contenido')
@StaffAuth()
@Controller('backoffice/content')
export class ContentBackofficeController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  private async run<T>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commands.execute<object, Result<T, DomainError>>(command));
  }

  private async ask<T>(query: object): Promise<T> {
    return unwrapOrThrow(await this.queries.execute<object, Result<T, DomainError>>(query));
  }

  // ─── Textos legales ─────────────────────────────────────────────────────────

  @Get('legal-documents')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Cada texto con su versión vigente, la programada y el borrador' })
  listLegal(): Promise<LegalDocumentSummary[]> {
    return this.queries.execute(new ListLegalDocumentsQuery());
  }

  @Post('legal-documents')
  @RequirePermissions(LEGAL)
  @ApiCreatedResponse({ description: 'Nuevo texto legal (p. ej. T&C de una campaña)' })
  createLegal(@Body() body: CreateLegalDocumentRequestDto): Promise<{ code: string }> {
    return this.run(new CreateLegalDocumentCommand(body.code, body.type, body.title));
  }

  @Get('legal-documents/:code')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Todas las versiones, la más reciente primero' })
  getLegal(@Param() { code }: LegalCodeParamsDto): Promise<LegalDocumentDetail> {
    return this.ask(new GetLegalDocumentQuery(code));
  }

  @Post('legal-documents/:code/versions')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Borrador de la siguiente versión (uno a la vez)' })
  createDraft(
    @Param() { code }: LegalCodeParamsDto,
    @Body() body: LegalDraftRequestDto,
  ): Promise<LegalVersionProps> {
    return this.run(new CreateLegalDraftCommand(code, body));
  }

  @Patch('legal-documents/:code/versions/:versionId')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Solo borradores: una versión publicada no se modifica' })
  updateDraft(
    @Param() { code, versionId }: LegalVersionParamsDto,
    @Body() body: LegalDraftRequestDto,
  ): Promise<LegalVersionProps> {
    return this.run(new UpdateLegalDraftCommand(code, versionId, body));
  }

  @Delete('legal-documents/:code/versions/:versionId')
  @RequirePermissions(WRITE)
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Descarta el borrador' })
  async discardDraft(@Param() { code, versionId }: LegalVersionParamsDto): Promise<void> {
    await this.run(new DiscardLegalDraftCommand(code, versionId));
  }

  @Post('legal-documents/:code/versions/:versionId/publish')
  @RequirePermissions(LEGAL)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Publica el borrador: desde aquí es inmutable' })
  publishLegal(
    @Param() { code, versionId }: LegalVersionParamsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<LegalVersionProps> {
    return this.run(new PublishLegalVersionCommand(code, versionId, staff.userId));
  }

  // ─── Páginas ────────────────────────────────────────────────────────────────

  @Get('pages')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Páginas, las editadas más recientemente primero' })
  listPages(): Promise<PageSummary[]> {
    return this.queries.execute(new ListPagesQuery());
  }

  @Post('pages')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Página nueva en borrador' })
  createPage(@Body() body: CreatePageRequestDto): Promise<PageRef> {
    return this.run(new CreatePageCommand(body.slug, body.title));
  }

  @Get('pages/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Página con sus bloques' })
  getPage(@Param() { id }: IdParamsDto): Promise<PageDetail> {
    return this.ask(new GetPageQuery(id));
  }

  @Patch('pages/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Nueva versión de la página' })
  updatePage(
    @Param() { id }: IdParamsDto,
    @Body() { version, ...patch }: UpdatePageRequestDto,
  ): Promise<PageRef> {
    return this.changePage(id, version, { kind: 'update', patch });
  }

  @Post('pages/:id/publish')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Publica (respeta publishAt/unpublishAt)' })
  publishPage(@Param() { id }: IdParamsDto, @Body() { version }: VersionedDto): Promise<PageRef> {
    return this.changePage(id, version, { kind: 'publish' });
  }

  @Post('pages/:id/hide')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Saca la página de la tienda' })
  hidePage(@Param() { id }: IdParamsDto, @Body() { version }: VersionedDto): Promise<PageRef> {
    return this.changePage(id, version, { kind: 'hide' });
  }

  private changePage(id: string, version: number, operation: PageOperation): Promise<PageRef> {
    return this.run(new ChangePageCommand(id, version, operation));
  }

  // ─── Banners ────────────────────────────────────────────────────────────────

  @Get('banners')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Banners por ubicación y orden' })
  listBanners(@Query() { placement }: PlacementQueryDto): Promise<BannerProps[]> {
    return this.queries.execute(new ListBannersQuery(placement));
  }

  @Post('banners')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Banner nuevo en borrador' })
  createBanner(@Body() body: BannerRequestDto): Promise<BannerProps> {
    return this.run(new SaveBannerCommand(null, bannerInput(body)));
  }

  @Put('banners/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Reemplaza los datos del banner (conserva su estado)' })
  updateBanner(@Param() { id }: IdParamsDto, @Body() body: BannerRequestDto): Promise<BannerProps> {
    return this.run(new SaveBannerCommand(id, bannerInput(body)));
  }

  @Post('banners/:id/publish')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Se muestra dentro de su vigencia' })
  publishBanner(@Param() { id }: IdParamsDto): Promise<BannerProps> {
    return this.run(new SetBannerStatusCommand(id, 'published'));
  }

  @Post('banners/:id/hide')
  @RequirePermissions(WRITE)
  @HttpCode(200)
  @ApiOkResponse()
  hideBanner(@Param() { id }: IdParamsDto): Promise<BannerProps> {
    return this.run(new SetBannerStatusCommand(id, 'hidden'));
  }

  @Delete('banners/:id')
  @RequirePermissions(WRITE)
  @HttpCode(204)
  @ApiNoContentResponse()
  async deleteBanner(@Param() { id }: IdParamsDto): Promise<void> {
    await this.run(new DeleteBannerCommand(id));
  }

  // ─── Menús ──────────────────────────────────────────────────────────────────

  @Get('menus/:code')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Árbol del menú con destinos por id' })
  getMenu(
    @Param() { code }: MenuCodeParamsDto,
  ): Promise<{ code: string; name: string; items: MenuItemView[] }> {
    return this.ask(new GetMenuQuery(code));
  }

  @Put('menus/:code/items')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Reemplaza el árbol completo (hasta 2 niveles)' })
  async replaceMenu(
    @Param() { code }: MenuCodeParamsDto,
    @Body() body: ReplaceMenuRequestDto,
  ): Promise<{ code: string; name: string; items: MenuItemView[] }> {
    await this.run(
      new ReplaceMenuItemsCommand(
        code,
        body.items.map((item) => MenuItemDto.toInput(item)),
      ),
    );
    return this.ask(new GetMenuQuery(code));
  }

  // ─── Datos de la tienda e imágenes ──────────────────────────────────────────

  @Get('settings')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Datos de la tienda por clave' })
  settings(): Promise<Partial<StoreSettings>> {
    return this.queries.execute(new GetStoreSettingsQuery());
  }

  @Put('settings/:key')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: '`legal_identity` exige además ecommerce:legal.publish' })
  saveSetting(
    @Param() { key }: SettingKeyParamsDto,
    @Body() body: StoreSettingRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<unknown> {
    if (key === 'legal_identity' && !staff.permissions.includes(LEGAL)) {
      throw new DomainErrorException(
        DomainError.forbidden('auth.missing_permissions', `Requiere: ${LEGAL}`, { missing: [LEGAL] }),
      );
    }
    return this.run(new SaveStoreSettingCommand(key, body.value, staff.userId));
  }

  @Post('images')
  @RequirePermissions(WRITE)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 }, defParamCharset: 'utf8' }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary', description: 'Imagen (máx. 10 MB)' } },
    },
  })
  @ApiCreatedResponse({ description: '`url` para usar en banners y bloques de imagen' })
  uploadImage(
    @UploadedFile(new ParseFilePipeBuilder().build({ fileIsRequired: true })) file: UploadedImage,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ fileId: string; url: string }> {
    return this.run(
      new UploadContentImageCommand(
        { originalName: file.originalname, contentType: file.mimetype, content: new Uint8Array(file.buffer) },
        staff.userId,
      ),
    );
  }
}

function bannerInput(body: BannerRequestDto): BannerInput {
  return {
    placement: body.placement,
    title: body.title ?? null,
    imageUrl: body.imageUrl,
    altText: body.altText,
    linkUrl: body.linkUrl ?? null,
    sortOrder: body.sortOrder ?? 0,
    startsAt: body.startsAt ?? null,
    endsAt: body.endsAt ?? null,
  };
}

/** Contenido público de la tienda: textos legales, páginas, banners, menús y datos de la empresa. */
@ApiTags('tienda · contenido')
@Public()
@Controller('store')
export class StoreContentController {
  constructor(private readonly queries: QueryBus) {}

  private async ask<T>(query: object): Promise<T> {
    return unwrapOrThrow(await this.queries.execute<object, Result<T, DomainError>>(query));
  }

  @Get('legal/:code')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({ description: 'Versión vigente (y `upcoming` si ya hay una programada)' })
  legal(@Param() { code }: LegalCodeParamsDto): Promise<StoreLegalVersion> {
    return this.ask(new GetStoreLegalQuery(code, 'current'));
  }

  @Get('legal/:code/versions/:versionNumber')
  @Header('Cache-Control', 'public, max-age=3600, s-maxage=86400, immutable')
  @ApiOkResponse({ description: 'Una versión publicada concreta (la que el cliente aceptó); es inmutable' })
  legalVersion(@Param() { code, versionNumber }: StoreLegalVersionParamsDto): Promise<StoreLegalVersion> {
    return this.ask(new GetStoreLegalQuery(code, versionNumber));
  }

  @Get('pages/:slug')
  @ApiOkResponse({ description: 'Página publicada y dentro de su programación' })
  @ApiMovedPermanentlyResponse({ description: 'El slug cambió: `Location` apunta al actual' })
  async page(
    @Param() { slug }: SlugParamsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StorePage | { slug: string }> {
    const found = await this.ask<StorePageLookup>(new GetStorePageQuery(slug));
    res.setHeader('Cache-Control', STORE_CACHE);
    if (found.kind === 'redirect') {
      res.status(301).setHeader('Location', `/api/v1/store/pages/${found.slug}`);
      return { slug: found.slug };
    }
    return found.page;
  }

  @Get('banners')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({ description: 'Banners publicados y vigentes de una ubicación, en orden' })
  banners(@Query() { placement }: RequiredPlacementQueryDto): Promise<StoreBanner[]> {
    return this.queries.execute(new GetStoreBannersQuery(placement));
  }

  @Get('menus/:code')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({ description: 'Menú con destinos por slug, sin categorías ni páginas ocultas' })
  menu(@Param() { code }: MenuCodeParamsDto): Promise<StoreMenuItem[]> {
    return this.ask(new GetStoreMenuQuery(code));
  }

  @Get('settings')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({ description: 'Nombre, contacto, redes y datos legales de la empresa (razón social, RUC)' })
  settings(): Promise<Partial<StoreSettings>> {
    return this.queries.execute(new GetStoreSettingsQuery());
  }
}
