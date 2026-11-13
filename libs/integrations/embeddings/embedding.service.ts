import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EMBEDDING_PROVIDER, type EmbeddingProvider } from './embedding-provider';
import { assertNonEmptyText } from './embedding.validation';

export interface EmbeddingModelConfig {
  model: string;
  dimensions: number;
  configVersion: number;
  batchSize: number;
}

@Injectable()
export class EmbeddingService {
  private readonly config: EmbeddingModelConfig;

  constructor(
    @Inject(EMBEDDING_PROVIDER) private readonly provider: EmbeddingProvider,
    configService: ConfigService,
  ) {
    this.config = {
      model: configService.getOrThrow<string>('OLLAMA_EMBEDDING_MODEL'),
      dimensions: configService.getOrThrow<number>('EMBEDDING_DIMENSIONS'),
      configVersion: configService.get<number>('EMBEDDING_CONFIG_VERSION', 1),
      batchSize: configService.get<number>('EMBEDDING_BATCH_SIZE', 16),
    };
  }

  getModelConfig(): EmbeddingModelConfig {
    return { ...this.config };
  }

  generateEmbedding(text: string): Promise<number[]> {
    return this.provider.generateEmbedding(assertNonEmptyText(text));
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const normalized = texts.map((text) => assertNonEmptyText(text));
    const embeddings: number[][] = [];
    for (let start = 0; start < normalized.length; start += this.config.batchSize) {
      const batch = normalized.slice(start, start + this.config.batchSize);
      embeddings.push(...(await this.provider.generateEmbeddings(batch)));
    }
    return embeddings;
  }
}
