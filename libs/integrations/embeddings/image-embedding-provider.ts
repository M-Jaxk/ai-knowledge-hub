export const IMAGE_EMBEDDING_PROVIDER = Symbol('IMAGE_EMBEDDING_PROVIDER');

export interface ImageEmbeddingProvider {
  generateImageEmbedding(image: Buffer): Promise<number[]>;
  generateTextEmbedding(text: string): Promise<number[]>;
}
