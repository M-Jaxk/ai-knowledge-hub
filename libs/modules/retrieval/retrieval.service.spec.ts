import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConfigService } from '@nestjs/config';
import type { EmbeddingService } from '../../integrations/embeddings/embedding.service';
import type { KeywordSearchQuery, VectorSearchQuery, VectorStore } from '../vector-store/vector-store';
import { NoopReranker } from './reranker';
import { RetrievalService } from './retrieval.service';

function configStub(values: Record<string, string | number> = {}): ConfigService {
  return {
    get: (key: string, fallback?: string | number) =>
      Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback,
  } as unknown as ConfigService;
}

describe('RetrievalService', () => {
  it('embeds the query and returns tenant-authorized similarity hits in semantic mode', async () => {
    const embeddings = {
      getModelConfig: () => ({
        model: 'nomic-embed-text',
        dimensions: 3,
        configVersion: 1,
        batchSize: 16,
      }),
      generateEmbedding: async (text: string) => {
        assert.equal(text, 'leave policy');
        return [0.1, 0.2, 0.3];
      },
    } as unknown as EmbeddingService;

    const vectors = {
      similaritySearch: async (query: VectorSearchQuery) => {
        assert.equal(query.tenantId, 'tenant-1');
        assert.equal(query.userId, 'user-1');
        assert.equal(query.embeddingModel, 'nomic-embed-text');
        assert.deepEqual(query.queryEmbedding, [0.1, 0.2, 0.3]);
        return [
          {
            id: 'chunk-1',
            tenantId: 'tenant-1',
            documentId: 'doc-1',
            documentVersion: 1,
            chunkIndex: 0,
            content: 'Employees receive 20 days of annual leave.',
            metadata: { section: 'Leave' },
            similarity: 0.91,
            documentTitle: 'HR Policy',
          },
        ];
      },
      keywordSearch: async () => {
        throw new Error('keyword search should not run in semantic mode');
      },
    } as unknown as VectorStore;

    const service = new RetrievalService(embeddings, vectors, new NoopReranker(), configStub({
      RETRIEVAL_MODE: 'semantic',
      RETRIEVAL_RERANK_ENABLED: 'false',
      RETRIEVAL_CACHE_TTL_MS: 0,
    }));
    const results = await service.retrieve({
      tenantId: 'tenant-1',
      userId: 'user-1',
      role: 'EMPLOYEE',
      isTenantAdministrator: false,
      query: ' leave policy ',
      topK: 5,
      mode: 'semantic',
    });

    assert.deepEqual(results, [
      {
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        documentVersion: 1,
        documentTitle: 'HR Policy',
        chunkIndex: 0,
        content: 'Employees receive 20 days of annual leave.',
        similarity: 0.91,
        metadata: { section: 'Leave' },
      },
    ]);
  });

  it('merges semantic and keyword candidates with reciprocal rank fusion', async () => {
    const embeddings = {
      getModelConfig: () => ({
        model: 'nomic-embed-text',
        dimensions: 3,
        configVersion: 1,
        batchSize: 16,
      }),
      generateEmbedding: async () => [0.1, 0.2, 0.3],
    } as unknown as EmbeddingService;

    const vectors = {
      similaritySearch: async () => [
        {
          id: 'chunk-semantic',
          tenantId: 'tenant-1',
          documentId: 'doc-1',
          documentVersion: 1,
          chunkIndex: 0,
          content: 'Semantically related policy text.',
          metadata: {},
          similarity: 0.88,
          documentTitle: 'Policy',
        },
        {
          id: 'chunk-shared',
          tenantId: 'tenant-1',
          documentId: 'doc-2',
          documentVersion: 1,
          chunkIndex: 0,
          content: 'Annual leave entitlement is twenty days.',
          metadata: {},
          similarity: 0.8,
          documentTitle: 'Leave',
        },
      ],
      keywordSearch: async (query: KeywordSearchQuery) => {
        assert.equal(query.query, 'annual leave');
        return [
          {
            id: 'chunk-shared',
            tenantId: 'tenant-1',
            documentId: 'doc-2',
            documentVersion: 1,
            chunkIndex: 0,
            content: 'Annual leave entitlement is twenty days.',
            metadata: {},
            similarity: 0.7,
            documentTitle: 'Leave',
          },
          {
            id: 'chunk-keyword',
            tenantId: 'tenant-1',
            documentId: 'doc-3',
            documentVersion: 1,
            chunkIndex: 0,
            content: 'annual leave form',
            metadata: {},
            similarity: 0.65,
            documentTitle: 'Forms',
          },
        ];
      },
    } as unknown as VectorStore;

    const service = new RetrievalService(embeddings, vectors, new NoopReranker(), configStub({
      RETRIEVAL_MODE: 'hybrid',
      RETRIEVAL_CANDIDATE_MULTIPLIER: 2,
      RETRIEVAL_RRF_K: 60,
      RETRIEVAL_RERANK_ENABLED: 'false',
      RETRIEVAL_CACHE_TTL_MS: 0,
    }));

    const detailed = await service.retrieveDetailed({
      tenantId: 'tenant-1',
      userId: 'user-1',
      role: 'EMPLOYEE',
      isTenantAdministrator: false,
      query: 'annual leave',
      topK: 2,
      mode: 'hybrid',
    });

    assert.equal(detailed.chunks[0]?.chunkId, 'chunk-shared');
    assert.equal(detailed.metrics.mode, 'hybrid');
    assert.equal(detailed.metrics.semanticCandidateCount, 2);
    assert.equal(detailed.metrics.keywordCandidateCount, 2);
    assert.equal(detailed.metrics.cacheHit, false);
    assert.ok(detailed.metrics.latencyMs >= 0);
  });

  it('returns no results for blank queries without calling providers', async () => {
    const embeddings = {
      getModelConfig: () => {
        throw new Error('should not be called');
      },
      generateEmbedding: async () => {
        throw new Error('should not be called');
      },
    } as unknown as EmbeddingService;
    const vectors = {
      similaritySearch: async () => {
        throw new Error('should not be called');
      },
      keywordSearch: async () => {
        throw new Error('should not be called');
      },
    } as unknown as VectorStore;

    const service = new RetrievalService(embeddings, vectors, new NoopReranker(), configStub());
    assert.deepEqual(
      await service.retrieve({
        tenantId: 'tenant-1',
        userId: 'user-1',
        role: 'EMPLOYEE',
        isTenantAdministrator: false,
        query: '   ',
        topK: 5,
      }),
      [],
    );
  });
});
