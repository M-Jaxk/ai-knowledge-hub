import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IMAGE_EMBEDDING_PROVIDER,
  type ImageEmbeddingProvider,
} from './image-embedding-provider';
import {
  assertNonEmptyText,
  validateEmbeddingVector,
} from './embedding.validation';

export interface ImageEmbeddingModelConfig {
  model: string;
  dimensions: number;
  configVersion: number;
}

@Injectable()
export class ImageEmbeddingService {
  private readonly config: ImageEmbeddingModelConfig;

  constructor(
    @Inject(IMAGE_EMBEDDING_PROVIDER)
    private readonly provider: ImageEmbeddingProvider,
    configService: ConfigService,
  ) {
    this.config = {
      model: configService.getOrThrow<string>('OLLAMA_IMAGE_EMBEDDING_MODEL'),
      dimensions: configService.getOrThrow<number>(
        'IMAGE_EMBEDDING_DIMENSIONS',
      ),
      configVersion: configService.get<number>(
        'IMAGE_EMBEDDING_CONFIG_VERSION',
        1,
      ),
    };
  }

  getModelConfig(): ImageEmbeddingModelConfig {
    return { ...this.config };
  }

  async generateImageEmbedding(image: Buffer): Promise<number[]> {
    return validateEmbeddingVector(
      await this.provider.generateImageEmbedding(image),
      this.config.dimensions,
    );
  }

  async generateTextQueryEmbedding(query: string): Promise<number[]> {
    return validateEmbeddingVector(
      await this.provider.generateTextEmbedding(
        `task: search result | query: ${assertNonEmptyText(query)}`,
      ),
      this.config.dimensions,
    );
  }

  async generateTextDocumentEmbedding(
    title: string | undefined,
    text: string,
  ): Promise<number[]> {
    const normalizedTitle = title?.trim() || 'none';
    return validateEmbeddingVector(
      await this.provider.generateTextEmbedding(
        `title: ${normalizedTitle} | text: ${assertNonEmptyText(text)}`,
      ),
      this.config.dimensions,
    );
  }
}
