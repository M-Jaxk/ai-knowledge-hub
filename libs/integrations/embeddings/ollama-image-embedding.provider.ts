import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ImageEmbeddingProvider } from './image-embedding-provider';
import {
  assertNonEmptyText,
  InvalidEmbeddingError,
  validateEmbeddingVector,
} from './embedding.validation';

@Injectable()
export class OllamaImageEmbeddingProvider implements ImageEmbeddingProvider {
  private readonly logger = new Logger(OllamaImageEmbeddingProvider.name);
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly dimensions: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(config: ConfigService) {
    this.baseUrl = config
      .getOrThrow<string>('OLLAMA_BASE_URL')
      .replace(/\/$/, '');
    this.model = config.getOrThrow<string>('OLLAMA_IMAGE_EMBEDDING_MODEL');
    this.dimensions = config.getOrThrow<number>('IMAGE_EMBEDDING_DIMENSIONS');
    this.timeoutMs = config.get<number>(
      'OLLAMA_IMAGE_EMBEDDING_TIMEOUT_MS',
      60_000,
    );
    this.maxRetries = config.get<number>('OLLAMA_EMBEDDING_MAX_RETRIES', 2);
  }

  generateImageEmbedding(image: Buffer): Promise<number[]> {
    if (image.length === 0) {
      throw new InvalidEmbeddingError(
        'Image embedding input must not be empty.',
      );
    }
    return this.request({ image: image.toString('base64') });
  }

  generateTextEmbedding(text: string): Promise<number[]> {
    return this.request({ text: assertNonEmptyText(text) });
  }

  private async request(input: { image: string } | { text: string }) {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.requestOnce(input);
      } catch (error) {
        lastError = error;
        if (
          error instanceof InvalidEmbeddingError ||
          attempt === this.maxRetries
        ) {
          break;
        }
        const delayMs = Math.min(1_000 * 2 ** attempt, 8_000);
        this.logger.warn(
          `Ollama image embedding request failed (attempt ${attempt + 1}/${this.maxRetries + 1}); retrying in ${delayMs}ms.`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    if (lastError instanceof InvalidEmbeddingError) throw lastError;
    this.logger.error(
      'Ollama image embedding provider is unavailable.',
      lastError instanceof Error ? lastError.stack : undefined,
    );
    throw new ServiceUnavailableException(
      'Image embedding provider is unavailable.',
    );
  }

  private async requestOnce(
    input: { image: string } | { text: string },
  ): Promise<number[]> {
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
        throw new ServiceUnavailableException(
          `Ollama image embedding request failed with HTTP ${response.status}.`,
        );
      }
      const body = (await response.json()) as { embeddings?: unknown[] };
      if (!Array.isArray(body.embeddings) || body.embeddings.length !== 1) {
        throw new InvalidEmbeddingError(
          'Ollama must return exactly one image embedding.',
        );
      }
      return validateEmbeddingVector(body.embeddings[0], this.dimensions);
    } catch (error) {
      if (
        error instanceof InvalidEmbeddingError ||
        error instanceof ServiceUnavailableException
      ) {
        throw error;
      }
      throw new ServiceUnavailableException(
        'Ollama image embedding provider is unavailable.',
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
