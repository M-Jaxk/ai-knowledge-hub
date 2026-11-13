import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { toSqlVectorLiteral, validateEmbeddingVector } from '../../integrations/embeddings/embedding.validation';
import { activeDocumentPredicates } from './search-authorization';
import type {
  KeywordSearchQuery,
  VectorChunkWrite,
  VectorSearchHit,
  VectorSearchQuery,
  VectorStore,
} from './vector-store';

interface SimilarityRow {
  id: string;
  tenant_id: string;
  document_id: string;
  document_version: number;
  chunk_index: number;
  content: string;
  metadata: unknown;
  similarity: number;
  document_title: string;
}

@Injectable()
export class PgVectorStoreService implements VectorStore {
  constructor(private readonly prisma: PrismaService) {}

  async replaceDocumentChunks(
    tenantId: string,
    documentId: string,
    documentVersion: number,
    chunks: VectorChunkWrite[],
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.documentChunk.deleteMany({
        where: { tenantId, documentId, documentVersion },
      });

      for (const chunk of chunks) {
        validateEmbeddingVector(chunk.embedding, chunk.embeddingDimensions);
        const embeddingSql = Prisma.raw(`'${toSqlVectorLiteral(chunk.embedding)}'::vector`);
        const metadataJson = JSON.stringify(chunk.metadata ?? {});
        await tx.$executeRaw`
          INSERT INTO document_chunks (
            id,
            tenant_id,
            document_id,
            document_version,
            chunk_index,
            content,
            embedding,
            embedding_model,
            embedding_dimensions,
            embedding_config_version,
            metadata,
            created_at
          ) VALUES (
            ${chunk.id}::uuid,
            ${chunk.tenantId}::uuid,
            ${chunk.documentId}::uuid,
            ${chunk.documentVersion},
            ${chunk.chunkIndex},
            ${chunk.content},
            ${embeddingSql},
            ${chunk.embeddingModel},
            ${chunk.embeddingDimensions},
            ${chunk.embeddingConfigVersion},
            ${metadataJson}::jsonb,
            NOW()
          )
        `;
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async similaritySearch(query: VectorSearchQuery): Promise<VectorSearchHit[]> {
    validateEmbeddingVector(query.queryEmbedding, query.embeddingDimensions);
    const embeddingSql = Prisma.raw(`'${toSqlVectorLiteral(query.queryEmbedding)}'::vector`);
    const predicates = activeDocumentPredicates(query);

    const rows = await this.prisma.$queryRaw<SimilarityRow[]>`
      SELECT
        c.id,
        c.tenant_id,
        c.document_id,
        c.document_version,
        c.chunk_index,
        c.content,
        c.metadata,
        d.title AS document_title,
        (1 - (c.embedding <=> ${embeddingSql}))::float8 AS similarity
      FROM document_chunks c
      INNER JOIN documents d
        ON d.tenant_id = c.tenant_id
       AND d.id = c.document_id
      WHERE ${predicates}
        AND c.embedding_model = ${query.embeddingModel}
        AND c.embedding_dimensions = ${query.embeddingDimensions}
        AND c.embedding_config_version = ${query.embeddingConfigVersion}
      ORDER BY c.embedding <=> ${embeddingSql}
      LIMIT ${query.topK}
    `;

    return rows.map((row) => this.toHit(row));
  }

  async keywordSearch(query: KeywordSearchQuery): Promise<VectorSearchHit[]> {
    const text = query.query.trim();
    if (!text) return [];

    const predicates = activeDocumentPredicates(query);
    const rows = await this.prisma.$queryRaw<SimilarityRow[]>`
      SELECT
        c.id,
        c.tenant_id,
        c.document_id,
        c.document_version,
        c.chunk_index,
        c.content,
        c.metadata,
        d.title AS document_title,
        ts_rank_cd(c.content_tsv, plainto_tsquery('english', ${text}))::float8 AS similarity
      FROM document_chunks c
      INNER JOIN documents d
        ON d.tenant_id = c.tenant_id
       AND d.id = c.document_id
      WHERE ${predicates}
        AND c.content_tsv @@ plainto_tsquery('english', ${text})
      ORDER BY similarity DESC, c.chunk_index ASC
      LIMIT ${query.topK}
    `;

    return rows.map((row) => this.toHit(row));
  }

  private toHit(row: SimilarityRow): VectorSearchHit {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      documentId: row.document_id,
      documentVersion: row.document_version,
      chunkIndex: row.chunk_index,
      content: row.content,
      metadata: this.asMetadata(row.metadata),
      similarity: row.similarity,
      documentTitle: row.document_title,
    };
  }

  private asMetadata(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return value as Record<string, unknown>;
  }
}
