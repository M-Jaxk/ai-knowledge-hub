import { Module } from '@nestjs/common';
import { IMAGE_EMBEDDING_PROVIDER } from './image-embedding-provider';
import { ImageEmbeddingService } from './image-embedding.service';
import { OllamaImageEmbeddingProvider } from './ollama-image-embedding.provider';

@Module({
  providers: [
    OllamaImageEmbeddingProvider,
    {
      provide: IMAGE_EMBEDDING_PROVIDER,
      useExisting: OllamaImageEmbeddingProvider,
    },
    ImageEmbeddingService,
  ],
  exports: [ImageEmbeddingService, IMAGE_EMBEDDING_PROVIDER],
})
export class ImageEmbeddingsModule {}
