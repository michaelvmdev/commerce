import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDate,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CODE_PATTERN, SLUG_PATTERN } from '../../domain/common';
import { LEGAL_DOCUMENT_TYPES, LEGAL_LIMITS, type LegalDocumentType } from '../../domain/legal-document';
import { PAGE_LIMITS } from '../../domain/page';
import { type MenuItemInput, STORE_SETTING_KEYS, type StoreSettingKey } from '../../domain/site';

const nullable = (_o: object, value: unknown) => value !== null;

// ─── Parámetros ───────────────────────────────────────────────────────────────

export class IdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

export class LegalCodeParamsDto {
  @ApiProperty({ example: 'terms' }) @IsString() @MaxLength(80) @Matches(CODE_PATTERN) code!: string;
}

export class LegalVersionParamsDto extends LegalCodeParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() versionId!: string;
}

export class StoreLegalVersionParamsDto extends LegalCodeParamsDto {
  @ApiProperty({ example: 1 }) @Type(() => Number) @IsInt() @Min(1) versionNumber!: number;
}

export class SlugParamsDto {
  @ApiProperty({ example: 'preguntas-frecuentes' })
  @IsString()
  @MaxLength(PAGE_LIMITS.slug)
  @Matches(SLUG_PATTERN)
  slug!: string;
}

export class MenuCodeParamsDto {
  @ApiProperty({ example: 'header' }) @IsString() @MaxLength(60) @Matches(CODE_PATTERN) code!: string;
}

export class SettingKeyParamsDto {
  @ApiProperty({ enum: STORE_SETTING_KEYS }) @IsIn(STORE_SETTING_KEYS) key!: StoreSettingKey;
}

export class PlacementQueryDto {
  @ApiPropertyOptional({ example: 'home_hero' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @Matches(CODE_PATTERN)
  placement?: string;
}

export class RequiredPlacementQueryDto {
  @ApiProperty({ example: 'home_hero' }) @IsString() @MaxLength(60) @Matches(CODE_PATTERN) placement!: string;
}

// ─── Textos legales ───────────────────────────────────────────────────────────

export class CreateLegalDocumentRequestDto {
  @ApiProperty({ example: 'promo_cyber' }) @IsString() @MaxLength(LEGAL_LIMITS.code) code!: string;
  @ApiProperty({ enum: LEGAL_DOCUMENT_TYPES }) @IsIn(LEGAL_DOCUMENT_TYPES) type!: LegalDocumentType;
  @ApiProperty({ example: 'Términos de la campaña Cyber' })
  @IsString()
  @MaxLength(LEGAL_LIMITS.title)
  title!: string;
}

export class LegalDraftRequestDto {
  @ApiProperty({ description: 'Texto en Markdown' }) @IsString() @MaxLength(LEGAL_LIMITS.body) body!: string;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Qué cambió respecto de la versión anterior',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(LEGAL_LIMITS.summary)
  summaryOfChanges?: string | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Desde cuándo rige (si ya pasó al publicar, rige desde la publicación)',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  effectiveFrom?: Date | null;
}

// ─── Páginas ──────────────────────────────────────────────────────────────────

export class VersionedDto {
  @ApiProperty({ example: 0, description: 'Versión que el usuario vio (409 si cambió)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

export class CreatePageRequestDto {
  @ApiProperty({ example: 'preguntas-frecuentes' }) @IsString() @MaxLength(PAGE_LIMITS.slug) slug!: string;
  @ApiProperty({ example: 'Preguntas frecuentes' }) @IsString() @MaxLength(PAGE_LIMITS.title) title!: string;
}

export class UpdatePageRequestDto extends VersionedDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(PAGE_LIMITS.slug) slug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(PAGE_LIMITS.title) title?: string;
  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object' },
    description:
      'Bloques: `{type:"text",markdown}`, `{type:"image",url,alt,caption?,linkUrl?}`, `{type:"faq",items:[{question,answer}]}`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PAGE_LIMITS.blocks)
  blocks?: unknown[];
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(PAGE_LIMITS.seoTitle)
  seoTitle?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(PAGE_LIMITS.seoDescription)
  seoDescription?: string | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Programar publicación',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  publishAt?: Date | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Dejar de mostrar desde',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  unpublishAt?: Date | null;
}

// ─── Banners ──────────────────────────────────────────────────────────────────

export class BannerRequestDto {
  @ApiProperty({ example: 'home_hero' }) @IsString() @MaxLength(60) placement!: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(160)
  title?: string | null;
  @ApiProperty({ example: '/api/v1/files/0193…', description: 'URL devuelta por POST /images' })
  @IsString()
  @MaxLength(500)
  imageUrl!: string;
  @ApiProperty({ example: 'Cyber Wow: hasta 40 % en polos' }) @IsString() @MaxLength(200) altText!: string;
  @ApiPropertyOptional({ nullable: true, type: String, example: '/categoria/polos' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(500)
  linkUrl?: string | null;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  startsAt?: Date | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  endsAt?: Date | null;
}

// ─── Menús ────────────────────────────────────────────────────────────────────

const TARGET_TYPES = ['url', 'category', 'page'] as const;

export class MenuTargetDto {
  @ApiProperty({ enum: TARGET_TYPES }) @IsIn(TARGET_TYPES) type!: (typeof TARGET_TYPES)[number];
  @ApiPropertyOptional({ example: '/ofertas' })
  @ValidateIf((o: MenuTargetDto) => o.type === 'url')
  @IsString()
  @MaxLength(500)
  url?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((o: MenuTargetDto) => o.type === 'category')
  @IsUUID()
  categoryId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((o: MenuTargetDto) => o.type === 'page')
  @IsUUID()
  pageId?: string;
}

export class MenuItemDto {
  @ApiProperty({ example: 'Polos' }) @IsString() @MaxLength(120) label!: string;
  @ApiPropertyOptional({ type: MenuTargetDto, nullable: true, description: 'null = solo agrupa subítems' })
  @IsOptional()
  @ValidateIf(nullable)
  @ValidateNested()
  @Type(() => MenuTargetDto)
  target?: MenuTargetDto | null;
  @ApiPropertyOptional({ type: () => [MenuItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(80)
  @ValidateNested({ each: true })
  @Type(() => MenuItemDto)
  children?: MenuItemDto[];

  static toInput(dto: MenuItemDto): MenuItemInput {
    const target = dto.target ?? null;
    return {
      label: dto.label,
      target:
        target === null
          ? null
          : target.type === 'url'
            ? { type: 'url', url: target.url! }
            : target.type === 'category'
              ? { type: 'category', categoryId: target.categoryId! }
              : { type: 'page', pageId: target.pageId! },
      children: (dto.children ?? []).map((child) => MenuItemDto.toInput(child)),
    };
  }
}

export class ReplaceMenuRequestDto {
  @ApiProperty({ type: [MenuItemDto] })
  @IsArray()
  @ArrayMaxSize(80)
  @ValidateNested({ each: true })
  @Type(() => MenuItemDto)
  items!: MenuItemDto[];
}

// ─── Datos de la tienda ───────────────────────────────────────────────────────

export class StoreSettingRequestDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      '`store_profile` {name, tagline}; `contact` {email, phone, whatsapp, hours}; `social` {facebook, instagram, tiktok, youtube}; `legal_identity` {legalName, ruc, fiscalAddress}',
  })
  @IsObject()
  value!: Record<string, unknown>;
}
