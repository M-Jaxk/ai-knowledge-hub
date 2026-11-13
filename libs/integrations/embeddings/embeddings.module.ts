import { Module } from '@nestjs/common';
import { EmbeddingService } from './embedding.service';
import { EMBEDDING_PROVIDER } from './embedding-provider';
import { OllamaEmbeddingProvider } from './ollama-embedding.provider';

@Module({
  providers: [
    OllamaEmbeddingProvider,
    { provide: EMBEDDING_PROVIDER, useExisting: OllamaEmbeddingProvider },
    EmbeddingService,
  ],
  exports: [EmbeddingService, EMBEDDING_PROVIDER],
})
export class EmbeddingsModule {}
