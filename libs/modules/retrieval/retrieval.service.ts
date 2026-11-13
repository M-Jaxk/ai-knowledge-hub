import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmbeddingService } from '../../integrations/embeddings/embedding.service';
import { VECTOR_STORE, type VectorSearchHit, type VectorStore } from '../vector-store/vector-store';
import { reciprocalRankFusion } from './reciprocal-rank-fusion';
import { TtlLruCache } from './retrieval-cache';
import { RETRIEVAL_RERANKER, type Reranker } from './reranker';
import type {
  RetrievalMode,
  RetrievalOptions,
  RetrievalResult,
  RetrievedChunk,
  Retriever,
} from './retrieval.types';

@Injectable()
export class RetrievalService implements Retriever {
  private readonly logger = new Logger(RetrievalService.name);
  private readonly defaultMode: RetrievalMode;
  private readonly candidateMultiplier: number;
  private readonly rrfK: number;
  private readonly rerankEnabled: boolean;
  private readonly cache: TtlLruCache<RetrievalResult>;

  constructor(
    private readonly embeddings: EmbeddingService,
    @Inject(VECTOR_STORE) private readonly vectors: VectorStore,
    @Inject(RETRIEVAL_RERANKER) private readonly reranker: Reranker,
    config: ConfigService,
  ) {
    this.defaultMode = this.parseMode(config.get<string>('RETRIEVAL_MODE', 'hybrid'));
    this.candidateMultiplier = config.get<number>('RETRIEVAL_CANDIDATE_MULTIPLIER', 2);
    this.rrfK = config.get<number>('RETRIEVAL_RRF_K', 60);
    this.rerankEnabled = config.get<string>('RETRIEVAL_RERANK_ENABLED', 'false') === 'true';
    this.cache = new TtlLruCache<RetrievalResult>(
      config.get<number>('RETRIEVAL_CACHE_TTL_MS', 0),
      config.get<number>('RETRIEVAL_CACHE_MAX_ENTRIES', 128),
    );
  }

  async retrieve(options: RetrievalOptions): Promise<RetrievedChunk[]> {
    const detailed = await this.retrieveDetailed(options);
    return detailed.chunks;
  }

  async retrieveDetailed(options: RetrievalOptions): Promise<RetrievalResult> {
    const query = options.query.trim();
    if (!query) {
      return {
        chunks: [],
        metrics: {
          mode: options.mode ?? this.defaultMode,
          latencyMs: 0,
          semanticCandidateCount: 0,
          keywordCandidateCount: 0,
          cacheHit: false,
          reranked: false,
        },
      };
    }

    const mode = options.mode ?? this.defaultMode;
    const cacheKey = this.cacheKey({ ...options, query, mode });
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return {
        ...cached,
        metrics: { ...cached.metrics, cacheHit: true, latencyMs: 0 },
      };
    }

    const started = Date.now();
    const candidateLimit = Math.max(options.topK * this.candidateMultiplier, options.topK);
    let semanticHits: VectorSearchHit[] = [];
    let keywordHits: VectorSearchHit[] = [];

    if (mode === 'semantic' || mode === 'hybrid') {
      const model = this.embeddings.getModelConfig();
      const queryEmbedding = await this.embeddings.generateEmbedding(query);
      semanticHits = await this.vectors.similaritySearch({
        tenantId: options.tenantId,
        userId: options.userId,
        role: options.role,
        isTenantAdministrator: options.isTenantAdministrator,
        queryEmbedding,
        topK: candidateLimit,
        documentIds: options.documentIds,
        embeddingModel: model.model,
        embeddingDimensions: model.dimensions,
        embeddingConfigVersion: model.configVersion,
      });
    }

    if (mode === 'keyword' || mode === 'hybrid') {
      keywordHits = await this.vectors.keywordSearch({
        tenantId: options.tenantId,
        userId: options.userId,
        role: options.role,
        isTenantAdministrator: options.isTenantAdministrator,
        query,
        topK: candidateLimit,
        documentIds: options.documentIds,
      });
    }

    let chunks = this.mergeHits(mode, semanticHits, keywordHits, options.topK);
    let reranked = false;
    if (this.rerankEnabled && chunks.length > 1) {
      chunks = (await this.reranker.rerank(query, chunks)).slice(0, options.topK);
      reranked = true;
    }

    const result: RetrievalResult = {
      chunks,
      metrics: {
        mode,
        latencyMs: Date.now() - started,
        semanticCandidateCount: semanticHits.length,
        keywordCandidateCount: keywordHits.length,
        cacheHit: false,
        reranked,
      },
    };

    this.cache.set(cacheKey, result);
    this.logger.debug(
      `retrieval mode=${mode} topK=${options.topK} latencyMs=${result.metrics.latencyMs} semantic=${semanticHits.length} keyword=${keywordHits.length} reranked=${reranked}`,
    );
    return result;
  }

  private mergeHits(
    mode: RetrievalMode,
    semanticHits: VectorSearchHit[],
    keywordHits: VectorSearchHit[],
    topK: number,
  ): RetrievedChunk[] {
    if (mode === 'semantic') return semanticHits.slice(0, topK).map((hit) => this.toChunk(hit));
    if (mode === 'keyword') return keywordHits.slice(0, topK).map((hit) => this.toChunk(hit));

    const semanticRankById = new Map(semanticHits.map((hit, index) => [hit.id, index + 1]));
    const keywordRankById = new Map(keywordHits.map((hit, index) => [hit.id, index + 1]));
    const fused = reciprocalRankFusion(
      [
        semanticHits.map((hit) => ({ id: hit.id, item: hit })),
        keywordHits.map((hit) => ({ id: hit.id, item: hit })),
      ],
      { k: this.rrfK, limit: topK },
    );

    return fused.map((entry) =>
      this.toChunk(
        entry.item,
        {
          rrfScore: entry.score,
          semanticRank: semanticRankById.get(entry.id) ?? null,
          keywordRank: keywordRankById.get(entry.id) ?? null,
        },
        entry.score,
      ),
    );
  }

  private toChunk(
    hit: VectorSearchHit,
    extraMetadata: Record<string, unknown> = {},
    similarity = hit.similarity,
  ): RetrievedChunk {
    return {
      chunkId: hit.id,
      documentId: hit.documentId,
      documentVersion: hit.documentVersion,
      documentTitle: hit.documentTitle,
      chunkIndex: hit.chunkIndex,
      content: hit.content,
      similarity,
      metadata: {
        ...hit.metadata,
        ...extraMetadata,
      },
    };
  }

  private cacheKey(options: RetrievalOptions & { query: string; mode: RetrievalMode }): string {
    const payload = JSON.stringify({
      tenantId: options.tenantId,
      userId: options.userId,
      role: options.role,
      isTenantAdministrator: options.isTenantAdministrator,
      query: options.query,
      topK: options.topK,
      mode: options.mode,
      documentIds: options.documentIds ?? [],
    });
    return createHash('sha256').update(payload).digest('hex');
  }

  private parseMode(value: string): RetrievalMode {
    if (value === 'semantic' || value === 'keyword' || value === 'hybrid') return value;
    return 'hybrid';
  }
}
