import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ProductAiStatus,
  ProductImageStatus,
  ProductImportItemStatus,
  ProductImportStatus,
  ProductStatus,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../../libs/database/prisma.service';
import {
  ImageEmbeddingService,
  type ImageEmbeddingModelConfig,
} from '../../../../libs/integrations/embeddings/image-embedding.service';
import { toSqlVectorLiteral } from '../../../../libs/integrations/embeddings/embedding.validation';
import {
  DOCUMENT_STORAGE,
  type DocumentStorageProvider,
} from '../../../../libs/integrations/storage/storage-provider';
import {
  IMAGE_CAPTION_PROVIDER,
  type ImageCaptionProvider,
} from '../../../../libs/integrations/vision/image-caption-provider';
import { CreateProductDto } from '../../../../libs/modules/products/dto/create-product.dto';
import {
  extractProductImportImages,
  type ExtractedProductImportImage,
} from '../../../../libs/modules/products/product-import.validation';
import { ProductsService } from '../../../../libs/modules/products/products.service';

const PRODUCT_IMPORT_EVENT = 'product.import.requested';
const PROCESSING_LEASE_MS = 15 * 60 * 1000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ProductImportOutboxMessage {
  event_id: string;
  event_type: string;
  tenant_id: string;
  aggregate_id: string;
  version: number;
  payload: Record<string, unknown>;
}

interface ImportItemRecord {
  id: string;
  row_data: Prisma.JsonValue;
  product_id: string | null;
}

@Injectable()
export class ProductImportIngestionService {
  private readonly logger = new Logger(ProductImportIngestionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    @Inject(DOCUMENT_STORAGE)
    private readonly storage: DocumentStorageProvider,
    private readonly embeddings: ImageEmbeddingService,
    @Inject(IMAGE_CAPTION_PROVIDER)
    private readonly captions: ImageCaptionProvider,
  ) {}

  async process(
    message: ProductImportOutboxMessage,
  ): Promise<'processed' | 'skipped'> {
    this.validateEnvelope(message);
    if (message.event_type !== PRODUCT_IMPORT_EVENT) return 'skipped';

    const job = await this.prisma.productImportJob.findFirst({
      where: {
        id: message.aggregate_id,
        tenantId: message.tenant_id,
      },
      select: { id: true, status: true, zipStorageKey: true, startedAt: true },
    });
    if (!job) return 'skipped';
    if (
      job.status === ProductImportStatus.COMPLETED ||
      job.status === ProductImportStatus.PARTIALLY_COMPLETED ||
      job.status === ProductImportStatus.FAILED ||
      job.status === ProductImportStatus.CANCELLED
    ) {
      return 'skipped';
    }
    const now = new Date();
    const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS);
    const started =
      job.status === ProductImportStatus.PROCESSING
        ? job.startedAt && job.startedAt <= staleBefore
          ? await this.prisma.productImportJob.updateMany({
              where: {
                id: job.id,
                tenantId: message.tenant_id,
                status: ProductImportStatus.PROCESSING,
                startedAt: { lte: staleBefore },
              },
              data: { startedAt: now },
            })
          : { count: 0 }
        : await this.prisma.productImportJob.updateMany({
            where: {
              id: job.id,
              tenantId: message.tenant_id,
              status: {
                in: [ProductImportStatus.QUEUED, ProductImportStatus.UPLOADED],
              },
            },
            data: {
              status: ProductImportStatus.PROCESSING,
              startedAt: now,
            },
          });
    if (started.count !== 1) {
      return 'skipped';
    }
    if (job.status === ProductImportStatus.PROCESSING) {
      await this.recoverInterruptedItems(message.tenant_id, job.id);
    }

    const items = await this.prisma.productImportItem.findMany({
      where: {
        tenantId: message.tenant_id,
        importJobId: job.id,
        status: {
          in: [
            ProductImportItemStatus.PENDING,
            ProductImportItemStatus.PROCESSING,
          ],
        },
      },
      orderBy: { rowNumber: 'asc' },
      select: { id: true, rowData: true },
    });
    if (!items.length) {
      await this.finishJob(message.tenant_id, job.id);
      return 'processed';
    }

    const referencedFilenames = new Set<string>();
    for (const item of items) {
      try {
        for (const filename of this.readRow(item.rowData).images) {
          referencedFilenames.add(filename);
        }
      } catch {
        // The row is recorded as failed by processItem with its row number.
      }
    }
    const archive = await this.storage.getObject(job.zipStorageKey);
    const extracted = await extractProductImportImages(archive, [
      ...referencedFilenames,
    ]);

    for (const item of items) {
      await this.touchJob(message.tenant_id, job.id);
      const current = await this.prisma.productImportJob.findFirst({
        where: { id: job.id, tenantId: message.tenant_id },
        select: { status: true },
      });
      if (!current || current.status === ProductImportStatus.CANCELLED) break;
      await this.processItem(message.tenant_id, job.id, item.id, extracted);
    }
    await this.finishJob(message.tenant_id, job.id);
    this.logger.log(`Processed product import ${job.id}.`);
    return 'processed';
  }

  async markFailed(
    message: ProductImportOutboxMessage,
    error: unknown,
  ): Promise<void> {
    if (
      message.event_type !== PRODUCT_IMPORT_EVENT ||
      !UUID_PATTERN.test(message.aggregate_id) ||
      !UUID_PATTERN.test(message.tenant_id)
    ) {
      return;
    }
    const reason = (
      error instanceof Error
        ? error.message
        : 'Product import processing failed permanently.'
    ).slice(0, 2000);
    await this.prisma.$transaction(async (tx) => {
      const failed = await tx.productImportItem.updateMany({
        where: {
          tenantId: message.tenant_id,
          importJobId: message.aggregate_id,
          status: {
            in: [
              ProductImportItemStatus.PENDING,
              ProductImportItemStatus.PROCESSING,
            ],
          },
        },
        data: {
          status: ProductImportItemStatus.FAILED,
          errorMessage: reason,
          retryAfter: new Date(Date.now() + 30_000),
        },
      });
      await tx.productImportJob.updateMany({
        where: {
          id: message.aggregate_id,
          tenantId: message.tenant_id,
          status: {
            in: [
              ProductImportStatus.UPLOADED,
              ProductImportStatus.QUEUED,
              ProductImportStatus.PROCESSING,
            ],
          },
        },
        data: {
          status: ProductImportStatus.FAILED,
          failedItems: { increment: failed.count },
          completedAt: new Date(),
        },
      });
    });
    this.logger.error(
      `Product import ${message.aggregate_id} failed permanently: ${reason}`,
    );
  }

  async markRetryable(message: ProductImportOutboxMessage): Promise<void> {
    if (
      message.event_type !== PRODUCT_IMPORT_EVENT ||
      !UUID_PATTERN.test(message.aggregate_id) ||
      !UUID_PATTERN.test(message.tenant_id)
    ) {
      return;
    }
    await this.prisma.productImportJob.updateMany({
      where: {
        id: message.aggregate_id,
        tenantId: message.tenant_id,
        status: ProductImportStatus.PROCESSING,
      },
      data: { status: ProductImportStatus.QUEUED, startedAt: null },
    });
  }

  private async recoverInterruptedItems(
    tenantId: string,
    importJobId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.productImportItem.updateMany({
        where: {
          tenantId,
          importJobId,
          status: ProductImportItemStatus.PROCESSING,
        },
        data: {
          status: ProductImportItemStatus.PENDING,
          errorMessage: 'Processing was interrupted; the row will be resumed.',
        },
      });
      await tx.productImportItem.updateMany({
        where: {
          tenantId,
          importJobId,
          textEmbeddingStatus: ProductAiStatus.PROCESSING,
        },
        data: {
          textEmbeddingStatus: ProductAiStatus.FAILED,
          textEmbeddingError:
            'Embedding processing was interrupted; it will be retried.',
        },
      });
      await tx.productImage.updateMany({
        where: {
          tenantId,
          product: {
            importItems: { some: { tenantId, importJobId } },
          },
          captionStatus: ProductAiStatus.PROCESSING,
        },
        data: {
          captionStatus: ProductAiStatus.FAILED,
          captionError:
            'Caption processing was interrupted; it will be retried.',
          status: ProductImageStatus.FAILED,
        },
      });
      await tx.productImage.updateMany({
        where: {
          tenantId,
          product: {
            importItems: { some: { tenantId, importJobId } },
          },
          embeddingStatus: ProductAiStatus.PROCESSING,
        },
        data: {
          embeddingStatus: ProductAiStatus.FAILED,
          embeddingError:
            'Image embedding processing was interrupted; it will be retried.',
          status: ProductImageStatus.FAILED,
        },
      });
    });
  }

  private async touchJob(tenantId: string, importJobId: string): Promise<void> {
    await this.prisma.productImportJob.updateMany({
      where: {
        id: importJobId,
        tenantId,
        status: ProductImportStatus.PROCESSING,
      },
      data: { startedAt: new Date() },
    });
  }

  private async processItem(
    tenantId: string,
    importJobId: string,
    itemId: string,
    extracted: Map<string, ExtractedProductImportImage>,
  ): Promise<void> {
    let row: ProductImportRowData;
    let productId: string;
    try {
      const prepared = await this.prisma.$transaction(async (tx) => {
        const [item] = await tx.$queryRaw<ImportItemRecord[]>`
          SELECT id, row_data, product_id
          FROM product_import_items
          WHERE id = ${itemId}::uuid
            AND tenant_id = ${tenantId}::uuid
            AND import_job_id = ${importJobId}::uuid
            AND status IN ('PENDING', 'PROCESSING')
          FOR UPDATE
        `;
        if (!item) return undefined;
        const rowData = this.readRow(item.row_data);
        const product = item.product_id
          ? await tx.product.findFirst({
              where: { id: item.product_id, tenantId },
              select: { id: true },
            })
          : await this.products.createForImport(
              tx,
              tenantId,
              this.toCreateProductDto(rowData),
            );
        if (!product)
          throw new NotFoundException('Imported product not found.');
        await tx.productImportItem.update({
          where: { id: item.id },
          data: {
            productId: product.id,
            status: ProductImportItemStatus.PROCESSING,
            errorMessage: null,
          },
        });
        return { row: rowData, productId: product.id };
      });
      if (!prepared) return;
      row = prepared.row;
      productId = prepared.productId;
    } catch (error) {
      if (!this.isItemFailure(error)) throw error;
      await this.failItem(tenantId, importJobId, itemId, error);
      return;
    }

    const images: Array<{ imageId: string; filename: string }> = [];
    for (let index = 0; index < row.images.length; index += 1) {
      const filename = row.images[index];
      const image = extracted.get(filename.toLocaleLowerCase('en-US'));
      if (!image) {
        await this.failItem(
          tenantId,
          importJobId,
          itemId,
          new BadRequestException(`Referenced image ${filename} is missing.`),
        );
        return;
      }
      try {
        const imageRecord = await this.ensureProductImage(
          tenantId,
          productId,
          filename,
          image,
          index === 0,
        );
        images.push({ imageId: imageRecord.id, filename });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        await this.failItem(tenantId, importJobId, itemId, error);
        return;
      }
    }

    for (const image of images) {
      await this.touchJob(tenantId, importJobId);
      await this.processImageAi(tenantId, image.imageId);
    }
    await this.touchJob(tenantId, importJobId);
    await this.processTextEmbedding(
      tenantId,
      importJobId,
      itemId,
      productId,
      row,
    );
    await this.completeItemIfReady(tenantId, importJobId, itemId, productId);
  }

  private async ensureProductImage(
    tenantId: string,
    productId: string,
    filename: string,
    image: ExtractedProductImportImage,
    isPrimary: boolean,
  ) {
    let record = await this.prisma.productImage.findFirst({
      where: { tenantId, productId, sourceFilename: filename },
    });
    const storageKey = `${tenantId}/product-catalog/products/${productId}/${encodeURIComponent(filename)}`;
    if (!record?.storageKey) {
      await this.storage.putObject(storageKey, image.buffer, image.mimeType);
    }
    if (!record) {
      record = await this.prisma.productImage.create({
        data: {
          tenantId,
          productId,
          imageUrl: `private://${storageKey}`,
          storageKey,
          sourceFilename: filename,
          mimeType: image.mimeType,
          isPrimary,
          status: ProductImageStatus.PROCESSING,
        },
      });
    } else if (!record.storageKey) {
      record = await this.prisma.productImage.update({
        where: { id: record.id },
        data: {
          imageUrl: `private://${storageKey}`,
          storageKey,
          mimeType: image.mimeType,
          status: ProductImageStatus.PROCESSING,
        },
      });
    }
    return record;
  }

  private async processImageAi(
    tenantId: string,
    imageId: string,
  ): Promise<void> {
    const image = await this.prisma.productImage.findFirst({
      where: { id: imageId, tenantId },
      select: {
        id: true,
        storageKey: true,
        captionStatus: true,
        embeddingStatus: true,
      },
    });
    if (!image?.storageKey) {
      throw new NotFoundException('Imported product image storage is missing.');
    }
    if (image.captionStatus !== ProductAiStatus.COMPLETED) {
      await this.runImageOperation(tenantId, image.id, 'caption', async () => {
        const bytes = await this.storage.getObject(image.storageKey!);
        const caption = (await this.captions.describeImage(bytes)).trim();
        if (!caption) {
          throw new BadRequestException(
            'The image caption provider returned an empty caption.',
          );
        }
        await this.prisma.productImage.updateMany({
          where: { id: image.id, tenantId },
          data: {
            caption,
            captionStatus: ProductAiStatus.COMPLETED,
            captionError: null,
          },
        });
      });
    }
    if (image.embeddingStatus !== ProductAiStatus.COMPLETED) {
      await this.runImageOperation(
        tenantId,
        image.id,
        'embedding',
        async () => {
          const bytes = await this.storage.getObject(image.storageKey!);
          const vector = await this.embeddings.generateImageEmbedding(bytes);
          const model = this.embeddings.getModelConfig();
          await this.saveEmbedding(tenantId, image.id, vector, model);
          await this.prisma.productImage.updateMany({
            where: { id: image.id, tenantId },
            data: {
              embeddingStatus: ProductAiStatus.COMPLETED,
              embeddingError: null,
            },
          });
        },
      );
    }
    const statuses = await this.prisma.productImage.findFirst({
      where: { id: image.id, tenantId },
      select: { captionStatus: true, embeddingStatus: true },
    });
    await this.prisma.productImage.updateMany({
      where: { id: image.id, tenantId },
      data: {
        status:
          statuses?.embeddingStatus === ProductAiStatus.COMPLETED
            ? ProductImageStatus.COMPLETED
            : ProductImageStatus.FAILED,
      },
    });
  }

  private async runImageOperation(
    tenantId: string,
    imageId: string,
    operation: 'caption' | 'embedding',
    run: () => Promise<void>,
  ): Promise<void> {
    const statusField =
      operation === 'caption' ? 'captionStatus' : 'embeddingStatus';
    const errorField =
      operation === 'caption' ? 'captionError' : 'embeddingError';
    const claimed = await this.prisma.productImage.updateMany({
      where: {
        id: imageId,
        tenantId,
        [statusField]: {
          in: [ProductAiStatus.PENDING, ProductAiStatus.FAILED],
        },
      },
      data: { [statusField]: ProductAiStatus.PROCESSING, [errorField]: null },
    });
    if (claimed.count !== 1) return;
    try {
      await run();
    } catch (error) {
      const reason = this.errorMessage(error);
      await this.prisma.productImage.updateMany({
        where: { id: imageId, tenantId },
        data: {
          [statusField]: ProductAiStatus.FAILED,
          [errorField]: reason,
        },
      });
      this.logger.warn(
        `Product image ${imageId} ${operation} failed: ${reason}`,
      );
    }
  }

  private async processTextEmbedding(
    tenantId: string,
    importJobId: string,
    itemId: string,
    productId: string,
    row: ProductImportRowData,
  ): Promise<void> {
    const claimed = await this.prisma.productImportItem.updateMany({
      where: {
        id: itemId,
        tenantId,
        importJobId,
        textEmbeddingStatus: {
          in: [ProductAiStatus.PENDING, ProductAiStatus.FAILED],
        },
      },
      data: {
        textEmbeddingStatus: ProductAiStatus.PROCESSING,
        textEmbeddingError: null,
      },
    });
    if (claimed.count !== 1) return;
    try {
      const text = this.buildProductText(row);
      const vector = await this.embeddings.generateTextDocumentEmbedding(
        row.name,
        text,
      );
      const model = this.embeddings.getModelConfig();
      const vectorLiteral = toSqlVectorLiteral(vector);
      const embeddingSql = Prisma.raw(`'${vectorLiteral}'::vector`);
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO product_embeddings (
            id, tenant_id, product_id, product_image_id, embedding_type,
            embedding, model_name, model_version, config_version, dimensions, created_at
          ) VALUES (
            ${randomUUID()}::uuid, ${tenantId}::uuid, ${productId}::uuid, NULL,
            'TEXT', ${embeddingSql}, ${model.model}, ${String(model.configVersion)},
            ${model.configVersion}, ${model.dimensions}, NOW()
          )
          ON CONFLICT (tenant_id, product_id) WHERE embedding_type = 'TEXT'
          DO UPDATE SET
            embedding = EXCLUDED.embedding,
            model_name = EXCLUDED.model_name,
            model_version = EXCLUDED.model_version,
            config_version = EXCLUDED.config_version,
            dimensions = EXCLUDED.dimensions,
            created_at = NOW()
        `;
        await tx.productImportItem.updateMany({
          where: { id: itemId, tenantId, importJobId },
          data: {
            textEmbeddingStatus: ProductAiStatus.COMPLETED,
            textEmbeddingError: null,
          },
        });
      });
    } catch (error) {
      const reason = this.errorMessage(error);
      await this.prisma.productImportItem.updateMany({
        where: { id: itemId, tenantId, importJobId },
        data: {
          textEmbeddingStatus: ProductAiStatus.FAILED,
          textEmbeddingError: reason,
        },
      });
      this.logger.warn(
        `Product import ${importJobId} text embedding for row ${itemId} failed: ${reason}`,
      );
    }
  }

  private async saveEmbedding(
    tenantId: string,
    imageId: string,
    vector: number[],
    model: ImageEmbeddingModelConfig,
  ): Promise<void> {
    const vectorLiteral = toSqlVectorLiteral(vector);
    const embeddingSql = Prisma.raw(`'${vectorLiteral}'::vector`);
    await this.prisma.$executeRaw`
      INSERT INTO product_embeddings (
        id, tenant_id, product_id, product_image_id, embedding_type,
        embedding, model_name, model_version, config_version, dimensions, created_at
      )
      SELECT
        ${randomUUID()}::uuid, ${tenantId}::uuid, image.product_id,
        image.id, 'IMAGE', ${embeddingSql}, ${model.model},
        ${String(model.configVersion)}, ${model.configVersion}, ${model.dimensions}, NOW()
      FROM product_images AS image
      WHERE image.id = ${imageId}::uuid AND image.tenant_id = ${tenantId}::uuid
      ON CONFLICT (tenant_id, product_image_id) WHERE embedding_type = 'IMAGE'
      DO UPDATE SET
        embedding = EXCLUDED.embedding,
        model_name = EXCLUDED.model_name,
        model_version = EXCLUDED.model_version,
        config_version = EXCLUDED.config_version,
        dimensions = EXCLUDED.dimensions,
        created_at = NOW()
    `;
  }

  private async completeItemIfReady(
    tenantId: string,
    importJobId: string,
    itemId: string,
    productId: string,
  ): Promise<void> {
    const [item, images] = await Promise.all([
      this.prisma.productImportItem.findFirst({
        where: { id: itemId, tenantId, importJobId },
        select: {
          retryCount: true,
          textEmbeddingStatus: true,
          textEmbeddingError: true,
        },
      }),
      this.prisma.productImage.findMany({
        where: { tenantId, productId },
        select: {
          sourceFilename: true,
          captionStatus: true,
          captionError: true,
          embeddingStatus: true,
          embeddingError: true,
        },
      }),
    ]);
    if (!item) return;
    const complete =
      item.textEmbeddingStatus === ProductAiStatus.COMPLETED &&
      images.length > 0 &&
      images.every(
        (image) =>
          image.captionStatus === ProductAiStatus.COMPLETED &&
          image.embeddingStatus === ProductAiStatus.COMPLETED,
      );
    const errors = [
      item.textEmbeddingError,
      ...images.flatMap((image) => [image.captionError, image.embeddingError]),
    ].filter((message): message is string => Boolean(message));
    if (!complete && errors.length === 0) {
      errors.push('Product processing is incomplete and should be retried.');
    }
    const retryAfter = complete
      ? null
      : new Date(Date.now() + Math.min(900, 30 * 2 ** item.retryCount) * 1000);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.productImportItem.updateMany({
        where: {
          id: itemId,
          tenantId,
          importJobId,
          status: ProductImportItemStatus.PROCESSING,
        },
        data: {
          status: complete
            ? ProductImportItemStatus.COMPLETED
            : ProductImportItemStatus.FAILED,
          errorMessage: complete ? null : errors.join('; ').slice(0, 2000),
          retryAfter,
        },
      });
      if (updated.count === 1) {
        await tx.productImportJob.updateMany({
          where: { id: importJobId, tenantId },
          data: complete
            ? { processedItems: { increment: 1 } }
            : { failedItems: { increment: 1 } },
        });
      }
    });
  }

  private async failItem(
    tenantId: string,
    importJobId: string,
    itemId: string,
    error: unknown,
  ): Promise<void> {
    const reason = this.errorMessage(error);
    const item = await this.prisma.productImportItem.findFirst({
      where: { id: itemId, tenantId, importJobId },
      select: { retryCount: true },
    });
    const retryDelaySeconds = Math.min(900, 30 * 2 ** (item?.retryCount ?? 0));
    await this.prisma.$transaction(async (tx) => {
      const failed = await tx.productImportItem.updateMany({
        where: {
          id: itemId,
          tenantId,
          importJobId,
          status: {
            in: [
              ProductImportItemStatus.PENDING,
              ProductImportItemStatus.PROCESSING,
            ],
          },
        },
        data: {
          status: ProductImportItemStatus.FAILED,
          errorMessage: reason,
          retryAfter: new Date(Date.now() + retryDelaySeconds * 1000),
        },
      });
      if (failed.count === 1) {
        await tx.productImportJob.updateMany({
          where: { id: importJobId, tenantId },
          data: { failedItems: { increment: 1 } },
        });
      }
    });
    this.logger.warn(
      `Product import ${importJobId} item ${itemId} failed: ${reason}`,
    );
  }

  private async finishJob(
    tenantId: string,
    importJobId: string,
  ): Promise<void> {
    const result = await this.prisma.$transaction(async (tx) => {
      const [job, completed, failed, pending] = await Promise.all([
        tx.productImportJob.findFirst({
          where: { id: importJobId, tenantId },
          select: { totalItems: true, status: true },
        }),
        tx.productImportItem.count({
          where: {
            tenantId,
            importJobId,
            status: ProductImportItemStatus.COMPLETED,
          },
        }),
        tx.productImportItem.count({
          where: {
            tenantId,
            importJobId,
            status: ProductImportItemStatus.FAILED,
          },
        }),
        tx.productImportItem.count({
          where: {
            tenantId,
            importJobId,
            status: {
              in: [
                ProductImportItemStatus.PENDING,
                ProductImportItemStatus.PROCESSING,
              ],
            },
          },
        }),
      ]);
      if (!job) throw new NotFoundException('Product import job not found.');
      if (job.status === ProductImportStatus.CANCELLED) return undefined;
      if (pending) {
        throw new Error(
          `Product import ${importJobId} has ${pending} unprocessed rows.`,
        );
      }
      const status =
        failed === 0
          ? ProductImportStatus.COMPLETED
          : completed === 0
            ? ProductImportStatus.FAILED
            : ProductImportStatus.PARTIALLY_COMPLETED;
      await tx.productImportJob.updateMany({
        where: {
          id: importJobId,
          tenantId,
          status: ProductImportStatus.PROCESSING,
        },
        data: {
          processedItems: completed,
          failedItems: failed,
          status,
          completedAt: new Date(),
        },
      });
      return status;
    });
    if (result === ProductImportStatus.COMPLETED) {
      await this.cleanupStagedFiles(tenantId, importJobId);
    }
  }

  private async cleanupStagedFiles(
    tenantId: string,
    importJobId: string,
  ): Promise<void> {
    const job = await this.prisma.productImportJob.findFirst({
      where: { id: importJobId, tenantId },
      select: { csvStorageKey: true, zipStorageKey: true },
    });
    if (!job) return;
    const results = await Promise.allSettled([
      this.storage.deleteObject(job.csvStorageKey),
      this.storage.deleteObject(job.zipStorageKey),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error(
          `Could not remove staged product import ${importJobId}.`,
          result.reason instanceof Error ? result.reason.stack : undefined,
        );
      }
    }
  }

  private toCreateProductDto(row: ProductImportRowData): CreateProductDto {
    return {
      sku: row.sku,
      name: row.name,
      description: row.description,
      category: row.category,
      price: row.price,
      currency: row.currency,
      attributes: row.attributes,
      status: ProductStatus.DRAFT,
    };
  }

  private buildProductText(row: ProductImportRowData): string {
    const attributes = Object.entries(row.attributes)
      .filter(([, value]) => value.trim())
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n');
    return [
      `Product: ${row.name}`,
      `Category: ${row.category}`,
      `Description: ${row.description}`,
      attributes,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private readRow(value: Prisma.JsonValue): ProductImportRowData {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      typeof value.rowNumber !== 'number' ||
      !Number.isInteger(value.rowNumber) ||
      typeof value.sku !== 'string' ||
      typeof value.name !== 'string' ||
      typeof value.description !== 'string' ||
      typeof value.category !== 'string' ||
      typeof value.price !== 'string' ||
      typeof value.currency !== 'string' ||
      !value.attributes ||
      typeof value.attributes !== 'object' ||
      Array.isArray(value.attributes) ||
      !Array.isArray(value.images) ||
      !value.images.every((image) => typeof image === 'string')
    ) {
      throw new BadRequestException('Stored product import row is invalid.');
    }
    const attributes: Record<string, string> = {};
    for (const [key, attribute] of Object.entries(value.attributes)) {
      if (typeof attribute !== 'string') {
        throw new BadRequestException(
          'Stored product import attributes are invalid.',
        );
      }
      attributes[key] = attribute;
    }
    return {
      rowNumber: value.rowNumber,
      sku: value.sku,
      name: value.name,
      description: value.description,
      category: value.category,
      price: value.price,
      currency: value.currency,
      attributes,
      images: value.images,
    };
  }

  private isItemFailure(error: unknown): boolean {
    return (
      error instanceof BadRequestException ||
      (error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002')
    );
  }

  private errorMessage(error: unknown): string {
    return (
      error instanceof Error ? error.message : 'Product processing failed.'
    ).slice(0, 2000);
  }

  private validateEnvelope(message: ProductImportOutboxMessage): void {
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
      Array.isArray(message.payload) ||
      message.payload.import_id !== message.aggregate_id
    ) {
      throw new BadRequestException('Invalid product import event envelope.');
    }
  }
}

interface ProductImportRowData {
  rowNumber: number;
  sku: string;
  name: string;
  description: string;
  category: string;
  price: string;
  currency: string;
  attributes: Record<string, string>;
  images: string[];
}
