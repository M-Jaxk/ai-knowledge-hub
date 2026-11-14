import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import type { ImageEmbeddingProvider } from './image-embedding-provider';
import { ImageEmbeddingService } from './image-embedding.service';

describe('ImageEmbeddingService', () => {
  it('uses the search-query and titled-document instructions', async () => {
    const textInputs: string[] = [];
    const provider: ImageEmbeddingProvider = {
      generateImageEmbedding: async () => Array(768).fill(0.01) as number[],
      generateTextEmbedding: async (text) => {
        textInputs.push(text);
        return Array(768).fill(0.01) as number[];
      },
    };
    const config = {
      getOrThrow: (key: string) =>
        ({
          OLLAMA_IMAGE_EMBEDDING_MODEL: 'embeddinggemma-2',
          IMAGE_EMBEDDING_DIMENSIONS: 768,
        })[key],
      get: (_key: string, defaultValue: unknown) => defaultValue,
    } as unknown as ConfigService;
    const service = new ImageEmbeddingService(provider, config);

    await service.generateTextQueryEmbedding(' red bicycle ');
    await service.generateTextDocumentEmbedding('City bike', 'A red bicycle.');
    await service.generateTextDocumentEmbedding(undefined, 'An image asset.');

    assert.deepEqual(textInputs, [
      'task: search result | query: red bicycle',
      'title: City bike | text: A red bicycle.',
      'title: none | text: An image asset.',
    ]);
  });
});
