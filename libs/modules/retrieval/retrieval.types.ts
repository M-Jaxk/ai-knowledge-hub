export type RetrievalMode = 'semantic' | 'keyword' | 'hybrid';

export interface RetrievalOptions {
  tenantId: string;
  userId: string;
  role: string;
  isTenantAdministrator: boolean;
  query: string;
  topK: number;
  documentIds?: string[];
  mode?: RetrievalMode;
}

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentVersion: number;
  documentTitle: string;
  chunkIndex: number;
  content: string;
  similarity: number;
  metadata: Record<string, unknown>;
}

export interface RetrievalMetrics {
  mode: RetrievalMode;
  latencyMs: number;
  semanticCandidateCount: number;
  keywordCandidateCount: number;
  cacheHit: boolean;
  reranked: boolean;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  metrics: RetrievalMetrics;
}

export interface Retriever {
  retrieve(options: RetrievalOptions): Promise<RetrievedChunk[]>;
  retrieveDetailed(options: RetrievalOptions): Promise<RetrievalResult>;
}
