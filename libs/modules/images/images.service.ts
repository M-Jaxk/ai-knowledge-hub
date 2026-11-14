import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ImageAssetStatus,
  PlatformRole,
  Prisma,
  TenantRole,
  TenantStatus,
} from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { PrismaService } from '../../database/prisma.service';
import { ImageEmbeddingService } from '../../integrations/embeddings/image-embedding.service';
import {
  toSqlVectorLiteral,
  validateEmbeddingVector,
} from '../../integrations/embeddings/embedding.validation';
import {
  DOCUMENT_STORAGE,
  DocumentStorageProvider,
} from '../../integrations/storage/storage-provider';
import { AuthenticatedUser } from '../auth/auth.types';
import { MemoryImageFile, validateImageFile } from './image-file.validation';
import { SearchImagesDto } from './dto/search-images.dto';
import { UploadImageDto } from './dto/upload-image.dto';

@Injectable()
export class ImagesService {
  private readonly logger = new Logger(ImagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorageProvider,
    private readonly embeddings: ImageEmbeddingService,
  ) {}

  async upload(
    user: AuthenticatedUser,
    input: UploadImageDto,
    file: MemoryImageFile | undefined,
  ) {
    const tenantId = this.requireTenant(user);
    if (
      user.role !== TenantRole.TENANT_ADMIN &&
      user.role !== TenantRole.MANAGER &&
      user.role !== TenantRole.EMPLOYEE
    ) {
      throw new ForbiddenException(
        'You do not have permission to upload images.',
      );
    }
    const validated = validateImageFile(file);
    if (!file) throw new BadRequestException('An image file is required.');
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const duplicate = await this.prisma.imageAsset.findFirst({
      where: { tenantId, checksum },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException(
        'This image has already been uploaded to the organization.',
      );
    }

    const id = randomUUID();
    const storageKey = `${tenantId}/images/${id}/1${validated.extension}`;
    await this.storage.putObject(storageKey, file.buffer, validated.mimeType);
    const now = new Date();
    try {
      const image = await this.prisma.$transaction(
        async (tx) => {
          await this.assertQuota(tx, tenantId, BigInt(file.buffer.length));
          const created = await tx.imageAsset.create({
            data: {
              id,
              tenantId,
              uploadedById: user.userId,
              title: this.resolveTitle(input.title, validated.originalFilename),
              originalFilename: validated.originalFilename,
              storageKey,
              mimeType: validated.mimeType,
              fileSize: BigInt(file.buffer.length),
              checksum,
              status: ImageAssetStatus.PENDING_PROCESSING,
            },
          });
          const event = {
            event_id: randomUUID(),
            event_type: 'image.processing.requested',
            tenant_id: tenantId,
            aggregate_id: id,
            version: 1,
            occurred_at: now.toISOString(),
            payload: { image_id: id, image_version: 1 },
          };
          await tx.outboxEvent.create({
            data: {
              id: event.event_id,
              eventType: event.event_type,
              aggregateType: 'image',
              aggregateId: id,
              tenantId,
              payload: event,
              occurredAt: now,
            },
          });
          return created;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      return this.present(image);
    } catch (error) {
      try {
        await this.storage.deleteObject(storageKey);
      } catch (cleanupError) {
        this.logger.error(
          `Could not remove unregistered image object ${storageKey}.`,
          cleanupError instanceof Error ? cleanupError.stack : undefined,
        );
      }
      throw error;
    }
  }

  async list(user: AuthenticatedUser, page = 1, limit = 50) {
    const tenantId = this.requireTenant(user);
    const where = { tenantId };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.imageAsset.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.imageAsset.count({ where }),
    ]);
    return {
      items: items.map((item) => this.present(item)),
      page,
      limit,
      total,
    };
  }

  async get(user: AuthenticatedUser, id: string) {
    return this.present(await this.findImage(user, id));
  }

  async download(user: AuthenticatedUser, id: string) {
    const image = await this.findImage(user, id);
    return {
      image: this.present(image),
      content: await this.storage.getObject(image.storageKey),
    };
  }

  async delete(user: AuthenticatedUser, id: string) {
    const image = await this.findImage(user, id);
    const canManage =
      user.platformRole === PlatformRole.SUPER_ADMIN ||
      user.role === TenantRole.TENANT_ADMIN ||
      image.uploadedById === user.userId;
    if (!canManage) {
      throw new ForbiddenException(
        'You do not have permission to delete this image.',
      );
    }
    await this.storage.deleteObject(image.storageKey);
    await this.prisma.imageAsset.deleteMany({
      where: { id: image.id, tenantId: image.tenantId },
    });
    return { success: true };
  }

  async search(user: AuthenticatedUser, input: SearchImagesDto) {
    const tenantId = this.requireTenant(user);
    const query = input.query.trim();
    if (!query)
      throw new BadRequestException('Image search query cannot be blank.');
    const model = this.embeddings.getModelConfig();
    const embedding = validateEmbeddingVector(
      await this.embeddings.generateTextQueryEmbedding(query),
      model.dimensions,
    );
    const embeddingSql = Prisma.raw(
      `'${toSqlVectorLiteral(embedding)}'::vector`,
    );
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        uploaded_by_id: string;
        title: string;
        original_filename: string;
        mime_type: string;
        caption: string;
        status: ImageAssetStatus;
        created_at: Date;
        similarity: number;
      }>
    >`
      SELECT
        image.id,
        image.uploaded_by_id,
        image.title,
        image.original_filename,
        image.mime_type,
        image.status,
        image.created_at,
        vector.caption,
        (1 - (vector.embedding <=> ${embeddingSql}))::float8 AS similarity
      FROM image_search_vectors vector
      INNER JOIN image_assets image
        ON image.tenant_id = vector.tenant_id
       AND image.id = vector.image_id
      WHERE image.tenant_id = ${tenantId}::uuid
        AND image.status = 'COMPLETED'
        AND vector.embedding_model = ${model.model}
        AND vector.embedding_dimensions = ${model.dimensions}
        AND vector.embedding_config_version = ${model.configVersion}
      ORDER BY vector.embedding <=> ${embeddingSql}
      LIMIT ${input.topK}
    `;
    return {
      query,
      results: rows.map((row) => ({
        id: row.id,
        uploadedById: row.uploaded_by_id,
        title: row.title,
        originalFilename: row.original_filename,
        mimeType: row.mime_type,
        status: row.status,
        createdAt: row.created_at,
        caption: row.caption,
        similarity: row.similarity,
      })),
    };
  }

  private async findImage(user: AuthenticatedUser, id: string) {
    const tenantId = this.requireTenant(user);
    const image = await this.prisma.imageAsset.findFirst({
      where: { id, tenantId },
    });
    if (!image) throw new NotFoundException('Image not found.');
    return image;
  }

  private async assertQuota(
    tx: Prisma.TransactionClient,
    tenantId: string,
    incomingSize: bigint,
  ): Promise<void> {
    const tenant = await tx.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, settings: true },
    });
    if (!tenant || tenant.status !== TenantStatus.ACTIVE) {
      throw new ForbiddenException('Organization is unavailable.');
    }
    const settings = tenant.settings as unknown as {
      limits?: { maxDocuments?: number; maxStorageMb?: number };
    };
    const where = { tenantId, deletedAt: null };
    const [documentSizes, imageSizes] = await Promise.all([
      tx.document.aggregate({ where, _sum: { fileSize: true } }),
      tx.imageAsset.aggregate({
        where: { tenantId },
        _sum: { fileSize: true },
      }),
    ]);
    if (settings.limits?.maxStorageMb !== undefined) {
      const current =
        (documentSizes._sum.fileSize ?? 0n) + (imageSizes._sum.fileSize ?? 0n);
      const maximum = BigInt(settings.limits.maxStorageMb) * 1024n * 1024n;
      if (current + incomingSize > maximum) {
        throw new ConflictException(
          'The organization has reached its storage limit.',
        );
      }
    }
  }

  private requireTenant(user: AuthenticatedUser): string {
    if (!user.tenantId) {
      throw new ForbiddenException(
        'Select an active organization to access images.',
      );
    }
    return user.tenantId;
  }

  private resolveTitle(title: string | undefined, filename: string): string {
    const resolved = title?.trim() || basename(filename, extname(filename));
    if (!resolved || resolved.length > 200) {
      throw new BadRequestException(
        'Image title must be between 1 and 200 characters.',
      );
    }
    return resolved;
  }

  private present(image: {
    id: string;
    tenantId: string;
    uploadedById: string;
    title: string;
    originalFilename: string;
    mimeType: string;
    fileSize: bigint;
    status: ImageAssetStatus;
    caption: string | null;
    errorMessage: string | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: image.id,
      tenantId: image.tenantId,
      uploadedById: image.uploadedById,
      title: image.title,
      originalFilename: image.originalFilename,
      mimeType: image.mimeType,
      fileSize: Number(image.fileSize),
      status: image.status,
      caption: image.caption,
      errorMessage: image.errorMessage,
      createdAt: image.createdAt,
      updatedAt: image.updatedAt,
    };
  }
}
