import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConfigService } from '@nestjs/config';
import { OllamaImageCaptionProvider } from './ollama-image-caption.provider';

describe('OllamaImageCaptionProvider', () => {
  it('sends image bytes to the configured Ollama vision model', async () => {
    const originalFetch = globalThis.fetch;
    let requestBody: {
      model?: string;
      messages?: Array<{ content: string; images: string[] }>;
    } = {};
    globalThis.fetch = async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as typeof requestBody;
      return new Response(
        JSON.stringify({
          message: { content: 'A red bicycle beside a brick wall.' },
        }),
      );
    };

    try {
      const config = {
        getOrThrow: (key: string) =>
          ({
            OLLAMA_BASE_URL: 'http://localhost:11434',
            OLLAMA_VISION_MODEL: 'llava',
          })[key],
        get: (_key: string, fallback: number) => fallback,
      } as unknown as ConfigService;
      const provider = new OllamaImageCaptionProvider(config);
      const caption = await provider.describeImage(Buffer.from('image bytes'));

      assert.equal(requestBody.model, 'llava');
      assert.equal(
        requestBody.messages?.[0]?.images[0],
        Buffer.from('image bytes').toString('base64'),
      );
      assert.match(caption, /red bicycle/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
