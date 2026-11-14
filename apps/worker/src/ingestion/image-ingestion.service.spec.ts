import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ImageAssetStatus } from '@prisma/client';
import type { PrismaService } from '../../../../libs/database/prisma.service';
import type { ImageEmbeddingService } from '../../../../libs/integrations/embeddings/image-embedding.service';
import type { ImageCaptionProvider } from '../../../../libs/integrations/vision/image-caption-provider';
import type { DocumentStorageProvider } from '../../../../libs/integrations/storage/storage-provider';
import {
  ImageIngestionService,
  ImageOutboxMessage,
} from './image-ingestion.service';

describe('ImageIngestionService', () => {
  it('indexes native image vectors in the isolated image vector table', async () => {
    const image = {
      id: '11111111-1111-4111-8111-111111111111',
      tenantId: '22222222-2222-4222-8222-222222222222',
      storageKey: 'tenant/images/image.png',
      status: ImageAssetStatus.PENDING_PROCESSING,
    };
    const sqlCalls: unknown[][] = [];
    let completed = false;
    const transaction = {
      $executeRaw: async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        sqlCalls.push([...strings, ...values]);
        return 1;
      },
      imageAsset: {
        updateMany: async ({
          data,
        }: {
          data: { status: ImageAssetStatus };
        }) => {
          completed = data.status === ImageAssetStatus.COMPLETED;
          return { count: 1 };
        },
      },
    };
    const prisma = {
      imageAsset: {
        findFirst: async () => image,
        updateMany: async () => ({ count: 1 }),
      },
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) =>
        operation(transaction),
    } as unknown as PrismaService;
    const storage = {
      putObject: async () => {},
      getObject: async () => Buffer.from('image data'),
      deleteObject: async () => {},
    } as DocumentStorageProvider;
    const embeddings = {
      getModelConfig: () => ({
        model: 'embeddinggemma-2',
        dimensions: 768,
        configVersion: 1,
      }),
      generateImageEmbedding: async (input: Buffer) => {
        assert.deepEqual(input, Buffer.from('image data'));
        return Array(768).fill(0.01) as number[];
      },
    } as unknown as ImageEmbeddingService;
    const captions = {
      describeImage: async () => 'A red bicycle beside a brick wall.',
    } as ImageCaptionProvider;
    const service = new ImageIngestionService(
      prisma,
      storage,
      embeddings,
      captions,
    );
    const event: ImageOutboxMessage = {
      event_id: '33333333-3333-4333-8333-333333333333',
      event_type: 'image.processing.requested',
      tenant_id: image.tenantId,
      aggregate_id: image.id,
      version: 1,
      payload: { image_id: image.id, image_version: 1 },
    };

    const result = await service.process(event);

    assert.equal(result, 'processed');
    assert.equal(completed, true);
    assert.equal(sqlCalls.length, 1);
    assert.match(String(sqlCalls[0]?.[0]), /INSERT INTO image_search_vectors/);
  });
});
