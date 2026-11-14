import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { OllamaImageEmbeddingProvider } from './ollama-image-embedding.provider';

describe('OllamaImageEmbeddingProvider', () => {
  it('sends image and text inputs to the multimodal embedding endpoint', async () => {
    const requests: Array<{ model: string; input: unknown }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      requests.push(
        JSON.parse(String(init?.body)) as {
          model: string;
          input: unknown;
        },
      );
      return Response.json({ embeddings: [Array(768).fill(0.01)] });
    };
    const config = {
      getOrThrow: (key: string) =>
        ({
          OLLAMA_BASE_URL: 'http://ollama:11434',
          OLLAMA_IMAGE_EMBEDDING_MODEL: 'embeddinggemma-2',
          IMAGE_EMBEDDING_DIMENSIONS: 768,
        })[key],
      get: (_key: string, defaultValue: unknown) => defaultValue,
    } as unknown as ConfigService;

    try {
      const provider = new OllamaImageEmbeddingProvider(config);
      const image = Buffer.from('sample image');
      await provider.generateImageEmbedding(image);
      await provider.generateTextEmbedding('red bicycle');

      assert.deepEqual(requests, [
        {
          model: 'embeddinggemma-2',
          input: { image: image.toString('base64') },
        },
        {
          model: 'embeddinggemma-2',
          input: { text: 'red bicycle' },
        },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
