import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PlatformRole, TenantRole } from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service';
import type { ImageEmbeddingService } from '../../integrations/embeddings/image-embedding.service';
import type { DocumentStorageProvider } from '../../integrations/storage/storage-provider';
import type { AuthenticatedUser } from '../auth/auth.types';
import { ImagesService } from './images.service';

const user: AuthenticatedUser = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'user@example.com',
  name: 'Image Search User',
  platformRole: PlatformRole.USER,
  tenantId: '22222222-2222-4222-8222-222222222222',
  role: TenantRole.EMPLOYEE,
};

describe('ImagesService', () => {
  it('searches only the tenant image vector index without touching document chunks', async () => {
    let sql = '';
    let parameters: unknown[] = [];
    let embeddedQuery = '';
    const prisma = {
      $queryRaw: async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        sql = strings.join('?');
        parameters = values;
        return [
          {
            id: '33333333-3333-4333-8333-333333333333',
            uploaded_by_id: user.userId,
            title: 'Red bicycle',
            original_filename: 'bicycle.png',
            mime_type: 'image/png',
            caption: 'A red bicycle beside a brick wall.',
            status: 'COMPLETED',
            created_at: new Date('2026-01-01T00:00:00Z'),
            similarity: 0.91,
          },
        ];
      },
    } as unknown as PrismaService;
    const embeddings = {
      getModelConfig: () => ({
        model: 'embeddinggemma-2',
        dimensions: 768,
        configVersion: 1,
      }),
      generateTextQueryEmbedding: async (query: string) => {
        embeddedQuery = query;
        return Array(768).fill(0.01) as number[];
      },
    } as unknown as ImageEmbeddingService;
    const storage: DocumentStorageProvider = {
      putObject: async () => {},
      getObject: async () => Buffer.alloc(0),
      deleteObject: async () => {},
    };
    const service = new ImagesService(prisma, storage, embeddings);

    const result = await service.search(user, {
      query: 'red bicycle',
      topK: 5,
    });

    assert.equal(embeddedQuery, 'red bicycle');
    assert.match(sql, /FROM image_search_vectors/);
    assert.match(sql, /image\.tenant_id = \?/);
    assert.doesNotMatch(sql, /document_chunks/);
    assert.ok(parameters.includes(user.tenantId));
    assert.ok(parameters.includes('embeddinggemma-2'));
    assert.equal(result.results[0]?.title, 'Red bicycle');
    assert.equal(result.results[0]?.similarity, 0.91);
  });
});
