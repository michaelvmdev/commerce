import { Controller, Get, NotFoundException, Param, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { type Response } from 'express';
import { GetFileContent } from '@commerce/files';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';

class FileParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

/**
 * Archivos **públicos** (imágenes del catálogo) cuando el almacenamiento no tiene URL propia
 * (disco local). Con Vercel Blob la ficha guarda la URL del blob y esto no se usa. El contenido
 * de un id nunca cambia: caché inmutable. Los privados y fiscales responden 404.
 */
@ApiTags('archivos')
@Public()
@Controller('files')
export class PublicFilesController {
  constructor(private readonly getContent: GetFileContent) {}

  @Get(':id')
  @ApiOkResponse({ description: 'Contenido del archivo público' })
  async get(
    @Param() { id }: FileParamsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const found = await this.getContent.execute(id);
    if (!found.ok || found.value.file.classification !== 'public') {
      throw new NotFoundException('El archivo no existe');
    }
    const { file, content } = found.value;
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Helmet deja `same-origin`: las imágenes públicas se muestran desde el dominio de la tienda.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return new StreamableFile(content, { type: file.contentType, length: content.byteLength });
  }
}
