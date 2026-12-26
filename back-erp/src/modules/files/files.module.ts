import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import {
  DeleteFile,
  FILE_REPOSITORY,
  FILE_STORAGE,
  GetFileContent,
  LocalDiskFileStorage,
  UploadFile,
  type FileRepository,
  type FileStorage,
} from '@commerce/files';
import { type Clock, type IdGenerator } from '@commerce/kernel';
import { AppConfig } from '../../config/app-config';
import { CLOCK, ID_GENERATOR } from '../../shared/application/tokens';
import {
  ATTACHMENT_DIRECTORY,
  AttachFileHandler,
  DeleteAttachmentHandler,
  GetAttachmentContentHandler,
  GetAttachmentHandler,
  ListAttachmentsHandler,
} from './application/attachments';
import { AttachmentsController } from './infrastructure/http/attachments.controller';
import { PrismaAttachmentDirectory } from './infrastructure/persistence/prisma-attachment-directory';
import { PrismaFileRepository } from './infrastructure/persistence/prisma-file.repository';

/**
 * Archivos adjuntos (comprobantes, actas, extractos…). Dominio y casos de uso del archivo en
 * `@commerce/files`; aquí el cableado y los **adjuntos** de los documentos del ERP
 * (`/api/v1/files`, permisos por tipo de dueño). Vercel Blob se agrega como otro FileStorage.
 */
@Module({
  imports: [CqrsModule],
  controllers: [AttachmentsController],
  providers: [
    { provide: ATTACHMENT_DIRECTORY, useClass: PrismaAttachmentDirectory },
    AttachFileHandler,
    DeleteAttachmentHandler,
    ListAttachmentsHandler,
    GetAttachmentHandler,
    GetAttachmentContentHandler,
    {
      provide: FILE_STORAGE,
      inject: [AppConfig],
      useFactory: (config: AppConfig): FileStorage => new LocalDiskFileStorage(config.fileStorage.localDir),
    },
    { provide: FILE_REPOSITORY, useClass: PrismaFileRepository },
    {
      provide: UploadFile,
      inject: [FILE_STORAGE, FILE_REPOSITORY, ID_GENERATOR, CLOCK],
      useFactory: (storage: FileStorage, repository: FileRepository, ids: IdGenerator, clock: Clock) =>
        new UploadFile({ storage, repository, ids, clock }),
    },
    {
      provide: GetFileContent,
      inject: [FILE_STORAGE, FILE_REPOSITORY],
      useFactory: (storage: FileStorage, repository: FileRepository) =>
        new GetFileContent({ storage, repository }),
    },
    {
      provide: DeleteFile,
      inject: [FILE_STORAGE, FILE_REPOSITORY, CLOCK],
      useFactory: (storage: FileStorage, repository: FileRepository, clock: Clock) =>
        new DeleteFile({ storage, repository, clock }),
    },
  ],
  exports: [UploadFile, GetFileContent, DeleteFile],
})
export class FilesModule {}
