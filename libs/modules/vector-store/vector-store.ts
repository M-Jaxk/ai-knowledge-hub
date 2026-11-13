export const VECTOR_STORE = Symbol('VECTOR_STORE');

export interface VectorChunkWrite {
  id: string;
  tenantId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
  embedding: number[];
  embeddingModel: string;
  embeddingDimensions: number;
  embeddingConfigVersion: number;
}

export interface AuthorizedChunkQuery {
  tenantId: string;
  userId: string;
  role: string;
  isTenantAdministrator: boolean;
  topK: number;
  documentIds?: string[];
}

export interface VectorSearchQuery extends AuthorizedChunkQuery {
  queryEmbedding: number[];
  embeddingModel: string;
  embeddingDimensions: number;
  embeddingConfigVersion: number;
}

export interface KeywordSearchQuery extends AuthorizedChunkQuery {
  query: string;
}

export interface VectorSearchHit {
  id: string;
  tenantId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
  similarity: number;
  documentTitle: string;
}

export interface VectorStore {
  replaceDocumentChunks(
    tenantId: string,
    documentId: string,
    documentVersion: number,
    chunks: VectorChunkWrite[],
  ): Promise<void>;

  similaritySearch(query: VectorSearchQuery): Promise<VectorSearchHit[]>;

  keywordSearch(query: KeywordSearchQuery): Promise<VectorSearchHit[]>;
}
