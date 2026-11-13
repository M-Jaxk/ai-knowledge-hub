import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LLMProvider, LLMRequest, LLMResponse } from './llm-provider';

@Injectable()
export class OllamaLLMProvider implements LLMProvider {
  private readonly logger = new Logger(OllamaLLMProvider.name);
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly temperature: number;
  private readonly contextWindow: number;
  private readonly maxOutputTokens: number;

  constructor(config: ConfigService) {
    this.baseUrl = config.getOrThrow<string>('OLLAMA_BASE_URL').replace(/\/$/, '');
    this.model = config.getOrThrow<string>('OLLAMA_CHAT_MODEL');
    this.timeoutMs = config.get<number>('OLLAMA_CHAT_TIMEOUT_MS', 120_000);
    this.maxRetries = config.get<number>('OLLAMA_CHAT_MAX_RETRIES', 1);
    this.temperature = config.get<number>('OLLAMA_CHAT_TEMPERATURE', 0.2);
    this.contextWindow = config.get<number>('OLLAMA_CHAT_NUM_CTX', 12_288);
    this.maxOutputTokens = config.get<number>('OLLAMA_CHAT_NUM_PREDICT', 1_024);
  }

  async generateResponse(request: LLMRequest): Promise<LLMResponse> {
    if (!request.messages.length) {
      throw new ServiceUnavailableException('LLM request must include at least one message.');
    }
    return this.requestWithRetry(request);
  }

  private async requestWithRetry(request: LLMRequest): Promise<LLMResponse> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.request(request);
      } catch (error) {
        lastError = error;
        if (attempt === this.maxRetries) break;
        const delayMs = Math.min(1_000 * 2 ** attempt, 8_000);
        this.logger.warn(
          `Ollama chat request failed (attempt ${attempt + 1}/${this.maxRetries + 1}); retrying in ${delayMs}ms.`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    this.logger.error(
      'Ollama chat provider is unavailable.',
      lastError instanceof Error ? lastError.stack : undefined,
    );
    throw new ServiceUnavailableException('LLM provider is unavailable.');
  }

  private async request(request: LLMRequest): Promise<LLMResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          stream: false,
          messages: request.messages,
          options: {
            temperature: request.temperature ?? this.temperature,
            num_ctx: this.contextWindow,
            num_predict: this.maxOutputTokens,
          },
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new ServiceUnavailableException(`Ollama chat request failed with HTTP ${response.status}.`);
      }

      const body = (await response.json()) as {
        model?: string;
        message?: { content?: unknown };
        prompt_eval_count?: unknown;
        eval_count?: unknown;
      };
      const content = typeof body.message?.content === 'string' ? body.message.content.trim() : '';
      if (!content) {
        throw new ServiceUnavailableException('Ollama chat response did not include assistant content.');
      }

      return {
        content,
        model: typeof body.model === 'string' && body.model ? body.model : this.model,
        usage: {
          inputTokens: typeof body.prompt_eval_count === 'number' ? body.prompt_eval_count : null,
          outputTokens: typeof body.eval_count === 'number' ? body.eval_count : null,
        },
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('LLM provider is unavailable.');
    } finally {
      clearTimeout(timeout);
    }
  }
}
