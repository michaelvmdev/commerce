import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseFilePipeBuilder,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsString, IsUUID } from 'class-validator';
import { type Response } from 'express';
import { type DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import { CurrentStaff, StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  type AttachmentContent,
  type AttachmentDetails,
  AttachFileCommand,
  DeleteAttachmentCommand,
  GetAttachmentContentQuery,
  GetAttachmentQuery,
  ListAttachmentsQuery,
} from '../../application/attachments';
import { ATTACHMENT_OWNER_TYPES, ATTACHMENT_OWNERS } from '../../domain/attachment-owners';

/** El límite de `@commerce/files` para privados y fiscales. ⚠️ En Vercel el cuerpo admite ~4,5 MB. */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

interface UploadedAttachment {
  readonly originalname: string;
  readonly mimetype: string;
  readonly buffer: Buffer;
}

class OwnerDto {
  @ApiProperty({ enum: ATTACHMENT_OWNER_TYPES, description: 'Tipo de documento dueño' })
  @IsString()
  @IsIn(ATTACHMENT_OWNER_TYPES)
  ownerType!: string;

  @ApiProperty({ format: 'uuid', description: 'Id del documento dueño' })
  @IsUUID()
  ownerId!: string;
}

class FileParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

class UploaderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

class AttachmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() originalName!: string;
  @ApiProperty({ example: 'application/pdf' }) contentType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty({ description: 'SHA-256 del contenido en hexadecimal' }) sha256!: string;
  @ApiProperty({ enum: ['public', 'private', 'fiscal'] }) classification!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) ownerType!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) ownerId!: string | null;
  @ApiPropertyOptional({ type: UploaderDto, nullable: true, description: 'Null si lo subió el sistema' })
  uploadedBy!: UploaderDto | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true, description: 'No se borra antes' })
  retentionUntil!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ description: 'Quien consulta puede borrarlo (permiso y fuera de retención)' })
  canDelete!: boolean;

  static from(view: AttachmentDetails): AttachmentDto {
    return {
      ...view,
      uploadedBy: view.uploadedBy === null ? null : { ...view.uploadedBy },
      retentionUntil: view.retentionUntil === null ? null : view.retentionUntil.toISOString().slice(0, 10),
    };
  }
}

class AttachmentListDto {
  @ApiProperty({ type: [AttachmentDto] }) items!: AttachmentDto[];
  @ApiProperty({ description: 'Quien consulta puede adjuntar a este documento' }) canAttach!: boolean;
}

class OwnerTypeDto {
  @ApiProperty() type!: string;
  @ApiProperty() label!: string;
  @ApiProperty() readPermission!: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Null: solo los genera el sistema' })
  writePermission!: string | null;
  @ApiProperty({ enum: ['private', 'fiscal'] }) classification!: string;
}

/** `attachment` con el nombre en ASCII y en UTF-8 (RFC 6266 / 5987). */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Adjuntos de los documentos del ERP (doc 17 §3.8): contratos, guías, PDF y CDR de facturas,
 * actas, informes, extractos, sustentos de asientos y documentos de importación. El permiso
 * depende del tipo de documento dueño (`domain/attachment-owners.ts`).
 */
@ApiTags('archivos')
@StaffAuth()
@Controller('files')
export class AttachmentsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('owner-types')
  @ApiOkResponse({ type: [OwnerTypeDto], description: 'A qué se puede adjuntar y con qué permisos' })
  ownerTypes(): OwnerTypeDto[] {
    return ATTACHMENT_OWNER_TYPES.map((type) => {
      const rule = ATTACHMENT_OWNERS[type];
      return {
        type,
        label: rule.label,
        readPermission: rule.read,
        writePermission: rule.write,
        classification: rule.classification,
      };
    });
  }

  @Get()
  @ApiOkResponse({ type: AttachmentListDto, description: 'Adjuntos vigentes del documento' })
  async list(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Query() { ownerType, ownerId }: OwnerDto,
  ): Promise<AttachmentListDto> {
    const result = unwrapOrThrow(
      await this.queries.execute<
        ListAttachmentsQuery,
        Result<{ items: AttachmentDetails[]; canAttach: boolean }, DomainError>
      >(new ListAttachmentsQuery(staff, ownerType, ownerId)),
    );
    return { items: result.items.map((item) => AttachmentDto.from(item)), canAttach: result.canAttach };
  }

  @Post()
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 }, defParamCharset: 'utf8' }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'ownerType', 'ownerId'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Imagen, PDF, XML, CSV, ZIP o Excel; hasta 20 MB',
        },
        ownerType: { type: 'string', enum: ATTACHMENT_OWNER_TYPES },
        ownerId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @ApiCreatedResponse({ type: AttachmentDto })
  async attach(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Body() { ownerType, ownerId }: OwnerDto,
    @UploadedFile(new ParseFilePipeBuilder().build({ fileIsRequired: true })) file: UploadedAttachment,
  ): Promise<AttachmentDto> {
    const attached = unwrapOrThrow(
      await this.commands.execute<AttachFileCommand, Result<AttachmentDetails, DomainError>>(
        new AttachFileCommand(staff, ownerType, ownerId, {
          originalName: file.originalname,
          contentType: file.mimetype,
          content: new Uint8Array(file.buffer),
        }),
      ),
    );
    return AttachmentDto.from(attached);
  }

  @Get(':id')
  @ApiOkResponse({ type: AttachmentDto })
  async get(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() { id }: FileParamsDto,
  ): Promise<AttachmentDto> {
    return AttachmentDto.from(
      unwrapOrThrow(
        await this.queries.execute<GetAttachmentQuery, Result<AttachmentDetails, DomainError>>(
          new GetAttachmentQuery(staff, id),
        ),
      ),
    );
  }

  @Get(':id/content')
  @ApiProduces('application/octet-stream')
  @ApiOkResponse({ description: 'Descarga del archivo (siempre como adjunto, nunca en línea)' })
  async content(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() { id }: FileParamsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { file, content } = unwrapOrThrow(
      await this.queries.execute<GetAttachmentContentQuery, Result<AttachmentContent, DomainError>>(
        new GetAttachmentContentQuery(staff, id),
      ),
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('Content-Disposition', contentDisposition(file.originalName));
    res.setHeader('Digest', `sha-256=${Buffer.from(file.sha256, 'hex').toString('base64')}`);
    return new StreamableFile(content, { type: file.contentType, length: content.byteLength });
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Borrado (lógico en los metadatos; el contenido se elimina)' })
  async remove(@CurrentStaff() staff: AuthenticatedStaff, @Param() { id }: FileParamsDto): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<DeleteAttachmentCommand, Result<void, DomainError>>(
        new DeleteAttachmentCommand(staff, id),
      ),
    );
  }
}
