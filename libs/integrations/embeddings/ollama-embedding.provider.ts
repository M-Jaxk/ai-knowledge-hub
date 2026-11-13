import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EmbeddingProvider } from './embedding-provider';
import {
  assertNonEmptyText,
  InvalidEmbeddingError,
  validateEmbeddingVector,
} from './embedding.validation';

@Injectable()
export class OllamaEmbeddingProvider implements EmbeddingProvider {
  private readonly logger = new Logger(OllamaEmbeddingProvider.name);
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly dimensions: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(config: ConfigService) {
    this.baseUrl = config.getOrThrow<string>('OLLAMA_BASE_URL').replace(/\/$/, '');
    this.model = config.getOrThrow<string>('OLLAMA_EMBEDDING_MODEL');
    this.dimensions = config.getOrThrow<number>('EMBEDDING_DIMENSIONS');
    this.timeoutMs = config.get<number>('OLLAMA_EMBEDDING_TIMEOUT_MS', 60_000);
    this.maxRetries = config.get<number>('OLLAMA_EMBEDDING_MAX_RETRIES', 2);
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const [embedding] = await this.generateEmbeddings([text]);
    return embedding;
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const inputs = texts.map((text) => assertNonEmptyText(text));
    const response = await this.requestWithRetry(inputs);
    if (!Array.isArray(response.embeddings) || response.embeddings.length !== inputs.length) {
      throw new InvalidEmbeddingError(
        `Ollama returned ${Array.isArray(response.embeddings) ? response.embeddings.length : 0} embeddings for ${inputs.length} inputs.`,
      );
    }
    return response.embeddings.map((embedding) => validateEmbeddingVector(embedding, this.dimensions));
  }

  private async requestWithRetry(input: string[]): Promise<{ embeddings: unknown[] }> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.request(input);
      } catch (error) {
        lastError = error;
        if (error instanceof InvalidEmbeddingError || attempt === this.maxRetries) break;
        const delayMs = Math.min(1_000 * 2 ** attempt, 8_000);
        this.logger.warn(
          `Ollama embedding request failed (attempt ${attempt + 1}/${this.maxRetries + 1}); retrying in ${delayMs}ms.`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    if (lastError instanceof InvalidEmbeddingError) throw lastError;
    this.logger.error(
      'Ollama embedding provider is unavailable.',
      lastError instanceof Error ? lastError.stack : undefined,
    );
    throw new ServiceUnavailableException('Embedding provider is unavailable.');
  }

  private async request(input: string[]): Promise<{ embeddings: unknown[] }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}/api/embed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.model, input }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new ServiceUnavailableException(`Ollama embedding request failed with HTTP ${response.status}.`);
      }
      const body = (await response.json()) as { embeddings?: unknown[] };
      return { embeddings: body.embeddings ?? [] };
    } catch (error) {
      if (error instanceof InvalidEmbeddingError || error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('Embedding provider is unavailable.');
    } finally {
      clearTimeout(timeout);
    }
  }
}
