import { Module } from '@nestjs/common';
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
import { PrismaFileRepository } from './infrastructure/persistence/prisma-file.repository';

/**
 * Archivos adjuntos (imágenes de productos, fotos de devoluciones y reseñas…). Dominio y casos de uso en
 * `@commerce/files`; aquí solo el cableado. Sin endpoints HTTP hasta la fase 1
 * (requieren autenticación del personal o del cliente). Vercel Blob se agrega como otro FileStorage.
 */
@Module({
  providers: [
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
