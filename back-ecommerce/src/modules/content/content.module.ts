import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { FilesModule } from '../files/files.module';
import {
  CreateLegalDocumentHandler,
  CreateLegalDraftHandler,
  DiscardLegalDraftHandler,
  PublishLegalVersionHandler,
  UpdateLegalDraftHandler,
} from './application/legal';
import { ChangePageHandler, CreatePageHandler } from './application/pages';
import {
  CONTENT_READ_MODEL,
  GetLegalDocumentHandler,
  GetMenuHandler,
  GetPageHandler,
  GetStoreBannersHandler,
  GetStoreLegalHandler,
  GetStoreMenuHandler,
  GetStorePageHandler,
  GetStoreSettingsHandler,
  ListBannersHandler,
  ListLegalDocumentsHandler,
  ListPagesHandler,
} from './application/queries';
import {
  DeleteBannerHandler,
  ReplaceMenuItemsHandler,
  SaveBannerHandler,
  SaveStoreSettingHandler,
  SetBannerStatusHandler,
  UploadContentImageHandler,
} from './application/site';
import {
  BANNER_REPOSITORY,
  LEGAL_DOCUMENT_REPOSITORY,
  MENU_REPOSITORY,
  PAGE_REPOSITORY,
  STORE_SETTINGS_REPOSITORY,
} from './domain/repositories';
import {
  ContentBackofficeController,
  StoreContentController,
} from './infrastructure/http/content.controllers';
import { PrismaContentReadModel } from './infrastructure/persistence/prisma-content.read-model';
import {
  PrismaBannerRepository,
  PrismaLegalDocumentRepository,
  PrismaMenuRepository,
  PrismaPageRepository,
  PrismaStoreSettingsRepository,
} from './infrastructure/persistence/prisma-content.repositories';

/**
 * Contenido de la tienda (doc 17 §3.3): textos legales versionados (fuente única de T&C,
 * privacidad, devoluciones y T&C de promociones), páginas, banners, menús y datos de la tienda.
 */
@Module({
  imports: [CqrsModule, FilesModule],
  controllers: [ContentBackofficeController, StoreContentController],
  providers: [
    { provide: LEGAL_DOCUMENT_REPOSITORY, useClass: PrismaLegalDocumentRepository },
    { provide: PAGE_REPOSITORY, useClass: PrismaPageRepository },
    { provide: BANNER_REPOSITORY, useClass: PrismaBannerRepository },
    { provide: MENU_REPOSITORY, useClass: PrismaMenuRepository },
    { provide: STORE_SETTINGS_REPOSITORY, useClass: PrismaStoreSettingsRepository },
    { provide: CONTENT_READ_MODEL, useClass: PrismaContentReadModel },
    CreateLegalDocumentHandler,
    CreateLegalDraftHandler,
    UpdateLegalDraftHandler,
    DiscardLegalDraftHandler,
    PublishLegalVersionHandler,
    CreatePageHandler,
    ChangePageHandler,
    SaveBannerHandler,
    SetBannerStatusHandler,
    DeleteBannerHandler,
    ReplaceMenuItemsHandler,
    SaveStoreSettingHandler,
    UploadContentImageHandler,
    ListLegalDocumentsHandler,
    GetLegalDocumentHandler,
    ListPagesHandler,
    GetPageHandler,
    ListBannersHandler,
    GetMenuHandler,
    GetStoreSettingsHandler,
    GetStoreLegalHandler,
    GetStorePageHandler,
    GetStoreBannersHandler,
    GetStoreMenuHandler,
  ],
})
export class ContentModule {}
