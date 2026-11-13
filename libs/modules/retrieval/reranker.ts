import type { RetrievedChunk } from './retrieval.types';

export const RETRIEVAL_RERANKER = Symbol('RETRIEVAL_RERANKER');

export interface Reranker {
  rerank(query: string, chunks: RetrievedChunk[]): Promise<RetrievedChunk[]>;
}

/** Identity reranker used when optional reranking is disabled. */
export class NoopReranker implements Reranker {
  async rerank(_query: string, chunks: RetrievedChunk[]): Promise<RetrievedChunk[]> {
    return chunks;
  }
}

/**
 * Lightweight lexical overlap reranker. Optional Phase 7 hook that boosts
 * exact-term matches without requiring an external cross-encoder model.
 */
export class LexicalOverlapReranker implements Reranker {
  async rerank(query: string, chunks: RetrievedChunk[]): Promise<RetrievedChunk[]> {
    const terms = tokenize(query);
    if (terms.size === 0) return chunks;

    return [...chunks]
      .map((chunk) => {
        const contentTerms = tokenize(`${chunk.documentTitle} ${chunk.content}`);
        let overlap = 0;
        for (const term of terms) {
          if (contentTerms.has(term)) overlap += 1;
        }
        const overlapScore = overlap / terms.size;
        return {
          chunk: {
            ...chunk,
            similarity: chunk.similarity * 0.7 + overlapScore * 0.3,
            metadata: {
              ...chunk.metadata,
              rerankOverlap: overlapScore,
            },
          },
          overlapScore,
          originalSimilarity: chunk.similarity,
        };
      })
      .sort((left, right) => {
        const leftScore = left.originalSimilarity * 0.7 + left.overlapScore * 0.3;
        const rightScore = right.originalSimilarity * 0.7 + right.overlapScore * 0.3;
        if (rightScore !== leftScore) return rightScore - leftScore;
        return left.chunk.chunkId.localeCompare(right.chunk.chunkId);
      })
      .map((entry) => entry.chunk);
  }
}

function tokenize(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .split(/[^a-z0-9]+/i)
      .map((token) => token.trim())
      .filter((token) => token.length > 2),
  );
}
