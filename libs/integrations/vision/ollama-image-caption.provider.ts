import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ImageCaptionProvider } from './image-caption-provider';

@Injectable()
export class OllamaImageCaptionProvider implements ImageCaptionProvider {
  private readonly logger = new Logger(OllamaImageCaptionProvider.name);
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.baseUrl = config
      .getOrThrow<string>('OLLAMA_BASE_URL')
      .replace(/\/$/, '');
    this.model = config.getOrThrow<string>('OLLAMA_VISION_MODEL');
    this.timeoutMs = config.get<number>('OLLAMA_VISION_TIMEOUT_MS', 120_000);
  }

  async describeImage(image: Buffer): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          stream: false,
          messages: [
            {
              role: 'user',
              content:
                'Describe the visible objects, attributes, colors, and scene in this image in one concise factual paragraph. Do not infer details that are not visible.',
              images: [image.toString('base64')],
            },
          ],
          options: { temperature: 0, num_predict: 256 },
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new ServiceUnavailableException(
          `Ollama vision request failed with HTTP ${response.status}.`,
        );
      }

      const body = (await response.json()) as {
        message?: { content?: unknown };
      };
      const caption =
        typeof body.message?.content === 'string'
          ? body.message.content.trim()
          : '';
      if (!caption) {
        throw new ServiceUnavailableException(
          'Ollama vision response did not include a description.',
        );
      }
      return caption.slice(0, 4000);
    } catch (error) {
      this.logger.error(
        'Ollama image description request failed.',
        error instanceof Error ? error.stack : undefined,
      );
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException(
        `Ollama vision model "${this.model}" is unavailable.`,
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
