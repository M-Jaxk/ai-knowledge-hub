import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import {
  ProductAiStatus,
  ProductImageStatus,
  ProductImportItemStatus,
  ProductImportStatus,
  ProductStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../../libs/database/prisma.service';
import type { ImageEmbeddingService } from '../../../../libs/integrations/embeddings/image-embedding.service';
import type { DocumentStorageProvider } from '../../../../libs/integrations/storage/storage-provider';
import type { ImageCaptionProvider } from '../../../../libs/integrations/vision/image-caption-provider';
import type { ProductsService } from '../../../../libs/modules/products/products.service';
import {
  ProductImportIngestionService,
  ProductImportOutboxMessage,
} from './product-import-ingestion.service';

const tenantId = '11111111-1111-4111-8111-111111111111';
const importId = '22222222-2222-4222-8222-222222222222';
const itemId = '33333333-3333-4333-8333-333333333333';
const productId = '55555555-5555-4555-8555-555555555555';
const imageId = '66666666-6666-4666-8666-666666666666';
const event: ProductImportOutboxMessage = {
  event_id: '44444444-4444-4444-8444-444444444444',
  event_type: 'product.import.requested',
  tenant_id: tenantId,
  aggregate_id: importId,
  version: 1,
  payload: { import_id: importId },
};

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT7sAAAAASUVORK5CYII=',
  'base64',
);

function createZip(name: string, data: Buffer): Buffer {
  const filename = Buffer.from(name);
  const crc = crc32(data);
  const local = Buffer.alloc(30 + filename.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);
  filename.copy(local, 30);
  const central = Buffer.alloc(46 + filename.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(filename.length, 28);
  filename.copy(central, 46);
  const directory = Buffer.alloc(22);
  directory.writeUInt32LE(0x06054b50, 0);
  directory.writeUInt16LE(1, 8);
  directory.writeUInt16LE(1, 10);
  directory.writeUInt32LE(central.length, 12);
  directory.writeUInt32LE(local.length + data.length, 16);
  return Buffer.concat([local, data, central, directory]);
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function rowData() {
  return {
    rowNumber: 2,
    sku: 'BAG001',
    name: 'Leather Bag',
    description: 'Durable handbag',
    category: 'Bags',
    price: '59.99',
    currency: 'USD',
    attributes: { color: 'Black', material: 'Leather' },
    images: ['bag-front.png'],
  };
}

function successfulWorker(captionFailure = false) {
  let jobStatus: ProductImportStatus = ProductImportStatus.QUEUED;
  let itemStatus: ProductImportItemStatus = ProductImportItemStatus.PENDING;
  let textStatus: ProductAiStatus = ProductAiStatus.PENDING;
  let textError: string | null = null;
  let productCreated = false;
  let image: {
    id: string;
    storageKey: string;
    caption: string | null;
    captionStatus: ProductAiStatus;
    captionError: string | null;
    embeddingStatus: ProductAiStatus;
    embeddingError: string | null;
    status: ProductImageStatus;
  } | null = null;
  let vectorWrites = 0;
  const uploadedKeys: string[] = [];
  const deletedKeys: string[] = [];
  let captionCalls = 0;
  let embeddingCalls = 0;
  let textEmbeddingCalls = 0;
  const storedZip = createZip('bag-front.png', PNG);
  const updateImage = (data: Record<string, unknown>) => {
    if (!image) return;
    Object.assign(image, data);
  };
  const tx = {
    $queryRaw: async () => [
      {
        id: itemId,
        row_data: rowData(),
        product_id: productCreated ? productId : null,
      },
    ],
    $executeRaw: async () => {
      vectorWrites += 1;
    },
    product: {
      findFirst: async () => (productCreated ? { id: productId } : null),
    },
    productImportItem: {
      update: async ({ data }: { data: Record<string, unknown> }) => {
        if (typeof data.productId === 'string') productCreated = true;
        if (data.status) itemStatus = data.status as ProductImportItemStatus;
        if ('textEmbeddingStatus' in data) {
          textStatus = data.textEmbeddingStatus as ProductAiStatus;
        }
        if ('textEmbeddingError' in data) {
          textError = data.textEmbeddingError as string | null;
        }
      },
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        if (data.status) itemStatus = data.status as ProductImportItemStatus;
        if ('textEmbeddingStatus' in data) {
          textStatus = data.textEmbeddingStatus as ProductAiStatus;
        }
        if ('textEmbeddingError' in data) {
          textError = data.textEmbeddingError as string | null;
        }
        return { count: 1 };
      },
      count: async ({ where }: { where: { status: unknown } }) => {
        if (where.status === ProductImportItemStatus.COMPLETED) {
          return itemStatus === ProductImportItemStatus.COMPLETED ? 1 : 0;
        }
        if (where.status === ProductImportItemStatus.FAILED) {
          return itemStatus === ProductImportItemStatus.FAILED ? 1 : 0;
        }
        return itemStatus === ProductImportItemStatus.PENDING ||
          itemStatus === ProductImportItemStatus.PROCESSING
          ? 1
          : 0;
      },
      findFirst: async () => ({
        retryCount: 0,
        textEmbeddingStatus: textStatus,
        textEmbeddingError: textError,
      }),
    },
    productImportJob: {
      findFirst: async () => ({ totalItems: 1, status: jobStatus }),
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        if (data.status) jobStatus = data.status as ProductImportStatus;
        return { count: 1 };
      },
    },
    productImage: {
      findFirst: async () =>
        image
          ? {
              id: image.id,
              storageKey: image.storageKey,
              captionStatus: image.captionStatus,
              embeddingStatus: image.embeddingStatus,
            }
          : null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        image = {
          id: imageId,
          storageKey: data.storageKey as string,
          caption: null,
          captionStatus: ProductAiStatus.PENDING,
          captionError: null,
          embeddingStatus: ProductAiStatus.PENDING,
          embeddingError: null,
          status: ProductImageStatus.PROCESSING,
        };
        return image;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        updateImage(data);
        return image;
      },
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        updateImage(data);
        return { count: 1 };
      },
      findMany: async () =>
        image
          ? [
              {
                sourceFilename: 'bag-front.png',
                captionStatus: image.captionStatus,
                captionError: image.captionError,
                embeddingStatus: image.embeddingStatus,
                embeddingError: image.embeddingError,
              },
            ]
          : [],
    },
  };
  const prisma = {
    productImportJob: {
      findFirst: async ({ select }: { select?: Record<string, boolean> }) =>
        select?.csvStorageKey
          ? {
              csvStorageKey: 'tenant/import/products.csv',
              zipStorageKey: 'tenant/import/images.zip',
            }
          : {
              id: importId,
              status: jobStatus,
              zipStorageKey: 'tenant/import/images.zip',
            },
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        if (data.status) jobStatus = data.status as ProductImportStatus;
        return { count: 1 };
      },
    },
    productImportItem: {
      findMany: async () => [{ id: itemId, rowData: rowData() }],
      update: async ({ data }: { data: Record<string, unknown> }) => {
        if (data.status) itemStatus = data.status as ProductImportItemStatus;
        if (typeof data.productId === 'string') productCreated = true;
      },
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        if (data.status) itemStatus = data.status as ProductImportItemStatus;
        if ('textEmbeddingStatus' in data) {
          textStatus = data.textEmbeddingStatus as ProductAiStatus;
        }
        if ('textEmbeddingError' in data) {
          textError = data.textEmbeddingError as string | null;
        }
        return { count: 1 };
      },
      findFirst: async () => ({
        retryCount: 0,
        textEmbeddingStatus: textStatus,
        textEmbeddingError: textError,
      }),
    },
    productImage: tx.productImage,
    $executeRaw: tx.$executeRaw,
    $transaction: async (operation: (value: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaService;
  const products = {
    createForImport: async (
      _tx: unknown,
      _tenant: string,
      input: { sku: string; status: ProductStatus },
    ) => {
      assert.equal(input.sku, 'BAG001');
      assert.equal(input.status, ProductStatus.DRAFT);
      productCreated = true;
      return { id: productId };
    },
  } as unknown as ProductsService;
  const storage = {
    getObject: async (key: string) =>
      key === 'tenant/import/images.zip' ? storedZip : PNG,
    putObject: async (key: string) => {
      uploadedKeys.push(key);
    },
    deleteObject: async (key: string) => {
      deletedKeys.push(key);
    },
  } as unknown as DocumentStorageProvider;
  const embeddings = {
    generateImageEmbedding: async () => {
      embeddingCalls += 1;
      return Array(768).fill(0.1);
    },
    generateTextDocumentEmbedding: async () => {
      textEmbeddingCalls += 1;
      return Array(768).fill(0.1);
    },
    getModelConfig: () => ({
      model: 'embeddinggemma-2',
      dimensions: 768,
      configVersion: 1,
    }),
  } as unknown as ImageEmbeddingService;
  const captions = {
    describeImage: async () => {
      captionCalls += 1;
      if (captionFailure) throw new Error('caption service unavailable');
      return 'A black leather handbag.';
    },
  } as unknown as ImageCaptionProvider;
  return {
    worker: new ProductImportIngestionService(
      prisma,
      products,
      storage,
      embeddings,
      captions,
    ),
    state: () => ({
      jobStatus,
      itemStatus,
      textStatus,
      textError,
      image,
      vectorWrites,
      uploadedKeys,
      deletedKeys,
      captionCalls,
      embeddingCalls,
      textEmbeddingCalls,
      productCreated,
    }),
  };
}

describe('ProductImportIngestionService', () => {
  it('creates product images and indexes captions plus text and image vectors', async () => {
    const harness = successfulWorker();

    assert.equal(await harness.worker.process(event), 'processed');
    const result = harness.state();
    assert.equal(result.productCreated, true);
    assert.equal(result.jobStatus, ProductImportStatus.COMPLETED);
    assert.equal(result.itemStatus, ProductImportItemStatus.COMPLETED);
    assert.equal(result.textStatus, ProductAiStatus.COMPLETED);
    assert.equal(result.image?.caption, 'A black leather handbag.');
    assert.equal(result.image?.status, ProductImageStatus.COMPLETED);
    assert.equal(result.vectorWrites, 2);
    assert.equal(result.captionCalls, 1);
    assert.equal(result.embeddingCalls, 1);
    assert.equal(result.textEmbeddingCalls, 1);
    assert.equal(result.uploadedKeys.length, 1);
    assert.equal(result.deletedKeys.length, 2);

    assert.equal(await harness.worker.process(event), 'skipped');
    assert.equal(harness.state().productCreated, true);
  });

  it('records caption failure without losing successful text and image embeddings', async () => {
    const harness = successfulWorker(true);

    assert.equal(await harness.worker.process(event), 'processed');
    const result = harness.state();
    assert.equal(result.jobStatus, ProductImportStatus.FAILED);
    assert.equal(result.itemStatus, ProductImportItemStatus.FAILED);
    assert.equal(result.textStatus, ProductAiStatus.COMPLETED);
    assert.equal(result.image?.captionStatus, ProductAiStatus.FAILED);
    assert.match(
      result.image?.captionError ?? '',
      /caption service unavailable/,
    );
    assert.equal(result.image?.embeddingStatus, ProductAiStatus.COMPLETED);
    assert.equal(result.image?.status, ProductImageStatus.COMPLETED);
    assert.equal(result.vectorWrites, 2);
    assert.deepEqual(result.deletedKeys, []);
  });

  it('skips events whose import job no longer exists', async () => {
    const worker = new ProductImportIngestionService(
      {
        productImportJob: { findFirst: async () => null },
      } as unknown as PrismaService,
      {} as ProductsService,
      {} as DocumentStorageProvider,
      {} as ImageEmbeddingService,
      {} as ImageCaptionProvider,
    );

    assert.equal(await worker.process(event), 'skipped');
  });

  it('rejects event payloads that do not identify their aggregate', async () => {
    const worker = new ProductImportIngestionService(
      {} as PrismaService,
      {} as ProductsService,
      {} as DocumentStorageProvider,
      {} as ImageEmbeddingService,
      {} as ImageCaptionProvider,
    );

    await assert.rejects(
      worker.process({ ...event, payload: { import_id: tenantId } }),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes('Invalid product import event envelope'),
    );
  });
});
