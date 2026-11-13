import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConfigService } from '@nestjs/config';
import { OllamaLLMProvider } from './ollama-llm.provider';

describe('OllamaLLMProvider', () => {
  it('sends configured context and output limits to Ollama', async () => {
    let requestBody: Record<string, unknown> | undefined;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        model: 'qwen3.5:9b',
        message: { content: 'Summary [source:1]' },
        prompt_eval_count: 7_279,
        eval_count: 128,
      }));
    };

    try {
      const config = {
        getOrThrow: (key: string) => ({
          OLLAMA_BASE_URL: 'http://localhost:11434',
          OLLAMA_CHAT_MODEL: 'qwen3.5:9b',
        })[key],
        get: (key: string, fallback: number) => ({
          OLLAMA_CHAT_NUM_CTX: 12_288,
          OLLAMA_CHAT_NUM_PREDICT: 1_024,
        })[key] ?? fallback,
      } as unknown as ConfigService;
      const provider = new OllamaLLMProvider(config);

      const result = await provider.generateResponse({
        messages: [{ role: 'user', content: 'Summarize the introduction part.' }],
      });

      assert.deepEqual((requestBody?.options), {
        temperature: 0.2,
        num_ctx: 12_288,
        num_predict: 1_024,
      });
      assert.equal(result.usage.inputTokens, 7_279);
      assert.equal(result.content, 'Summary [source:1]');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
