import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ImageAssetStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../../libs/database/prisma.service';
import { ImageEmbeddingService } from '../../../../libs/integrations/embeddings/image-embedding.service';
import {
  IMAGE_CAPTION_PROVIDER,
  type ImageCaptionProvider,
} from '../../../../libs/integrations/vision/image-caption-provider';
import {
  DOCUMENT_STORAGE,
  type DocumentStorageProvider,
} from '../../../../libs/integrations/storage/storage-provider';
import { toSqlVectorLiteral } from '../../../../libs/integrations/embeddings/embedding.validation';

export interface ImageOutboxMessage {
  event_id: string;
  event_type: string;
  tenant_id: string;
  aggregate_id: string;
  version: number;
  payload: Record<string, unknown>;
}

const IMAGE_PROCESSING_EVENT = 'image.processing.requested';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class ImageIngestionService {
  private readonly logger = new Logger(ImageIngestionService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorageProvider,
    private readonly embeddings: ImageEmbeddingService,
    @Inject(IMAGE_CAPTION_PROVIDER)
    private readonly captions: ImageCaptionProvider,
  ) {}

  async process(message: ImageOutboxMessage): Promise<'processed' | 'skipped'> {
    this.validateEnvelope(message);
    if (message.event_type !== IMAGE_PROCESSING_EVENT) return 'skipped';

    const image = await this.prisma.imageAsset.findFirst({
      where: {
        id: message.aggregate_id,
        tenantId: message.tenant_id,
        status: {
          in: [ImageAssetStatus.PENDING_PROCESSING, ImageAssetStatus.FAILED],
        },
      },
    });
    if (!image) return 'skipped';

    const claimed = await this.prisma.imageAsset.updateMany({
      where: { id: image.id, tenantId: image.tenantId, status: image.status },
      data: { status: ImageAssetStatus.PROCESSING, errorMessage: null },
    });
    if (claimed.count !== 1) return 'skipped';

    const file = await this.storage.getObject(image.storageKey);
    const caption = (await this.captions.describeImage(file)).trim();
    if (!caption)
      throw new BadRequestException('The image could not be described.');
    const model = this.embeddings.getModelConfig();
    const vector = await this.embeddings.generateImageEmbedding(file);
    const embeddingSql = Prisma.raw(`'${toSqlVectorLiteral(vector)}'::vector`);

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO image_search_vectors (
          id,
          tenant_id,
          image_id,
          caption,
          embedding,
          embedding_model,
          embedding_dimensions,
          embedding_config_version,
          created_at
        ) VALUES (
          ${randomUUID()}::uuid,
          ${image.tenantId}::uuid,
          ${image.id}::uuid,
          ${caption},
          ${embeddingSql},
          ${model.model},
          ${model.dimensions},
          ${model.configVersion},
          NOW()
        )
        ON CONFLICT (tenant_id, image_id) DO UPDATE SET
          caption = EXCLUDED.caption,
          embedding = EXCLUDED.embedding,
          embedding_model = EXCLUDED.embedding_model,
          embedding_dimensions = EXCLUDED.embedding_dimensions,
          embedding_config_version = EXCLUDED.embedding_config_version,
          created_at = NOW()
      `;
      const completed = await tx.imageAsset.updateMany({
        where: {
          id: image.id,
          tenantId: image.tenantId,
          status: ImageAssetStatus.PROCESSING,
        },
        data: {
          status: ImageAssetStatus.COMPLETED,
          caption,
          errorMessage: null,
        },
      });
      if (completed.count !== 1) {
        throw new BadRequestException(
          'Image changed while it was being indexed.',
        );
      }
    });

    this.logger.log(`Indexed image ${image.id} for native visual search.`);
    return 'processed';
  }

  async markFailed(message: ImageOutboxMessage, error: unknown): Promise<void> {
    if (
      message.event_type !== IMAGE_PROCESSING_EVENT ||
      !UUID_PATTERN.test(message.aggregate_id) ||
      !UUID_PATTERN.test(message.tenant_id)
    ) {
      return;
    }
    const reason = (
      error instanceof Error ? error.message : 'Image indexing failed.'
    ).slice(0, 2000);
    await this.prisma.imageAsset.updateMany({
      where: {
        id: message.aggregate_id,
        tenantId: message.tenant_id,
        status: ImageAssetStatus.PROCESSING,
      },
      data: { status: ImageAssetStatus.FAILED, errorMessage: reason },
    });
  }

  private validateEnvelope(message: ImageOutboxMessage): void {
    if (
      !message ||
      typeof message !== 'object' ||
      !UUID_PATTERN.test(message.event_id) ||
      !UUID_PATTERN.test(message.tenant_id) ||
      !UUID_PATTERN.test(message.aggregate_id) ||
      !Number.isInteger(message.version) ||
      message.version !== 1 ||
      typeof message.event_type !== 'string' ||
      !message.payload ||
      typeof message.payload !== 'object' ||
      Array.isArray(message.payload)
    ) {
      throw new BadRequestException('Invalid image event envelope.');
    }
    if (
      message.payload.image_id !== message.aggregate_id ||
      message.payload.image_version !== message.version
    ) {
      throw new BadRequestException(
        'Image event identity does not match its payload.',
      );
    }
  }
}
