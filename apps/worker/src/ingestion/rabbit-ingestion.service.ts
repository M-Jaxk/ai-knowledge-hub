import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, type ChannelWrapper } from 'amqp-connection-manager';
import type { Channel, ConsumeMessage } from 'amqplib';
import {
  DocumentIngestionService,
  DocumentOutboxMessage,
} from './document-ingestion.service';
import {
  ImageIngestionService,
  ImageOutboxMessage,
} from './image-ingestion.service';
import {
  ProductImportIngestionService,
  ProductImportOutboxMessage,
} from './product-import-ingestion.service';

interface RetryQueue {
  name: string;
  delayMs: number;
}

const RETRY_DELAYS_MS = [5_000, 20_000, 80_000];

@Injectable()
export class RabbitIngestionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitIngestionService.name);
  private readonly queue: string;
  private readonly deadLetterQueue: string;
  private readonly retryQueues: RetryQueue[];
  private connection?: ReturnType<typeof connect>;
  private publisher?: ChannelWrapper;
  private consumer?: ChannelWrapper;
  private stopped = false;

  constructor(
    private readonly config: ConfigService,
    private readonly ingestion: DocumentIngestionService,
    private readonly imageIngestion: ImageIngestionService,
    private readonly productImports: ProductImportIngestionService,
  ) {
    this.queue = config.get<string>(
      'RABBITMQ_QUEUE',
      'aihub.document-ingestion',
    );
    this.deadLetterQueue = `${this.queue}.dlq`;
    this.retryQueues = RETRY_DELAYS_MS.map((delayMs) => ({
      name: `${this.queue}.retry.${delayMs}`,
      delayMs,
    }));
  }

  async onModuleInit(): Promise<void> {
    this.connection = connect(
      [this.config.getOrThrow<string>('RABBITMQ_URL')],
      {
        heartbeatIntervalInSeconds: 30,
        reconnectTimeInSeconds: 5,
      },
    );
    this.connection.on('connectFailed', ({ err }) => {
      this.logger.warn(
        `RabbitMQ connection failed: ${err?.message ?? 'unknown error'}`,
      );
    });
    this.connection.on('disconnect', ({ err }) => {
      this.logger.warn(
        `RabbitMQ disconnected: ${err?.message ?? 'unknown error'}`,
      );
    });
    this.connection.on('connect', () =>
      this.logger.log('Connected to RabbitMQ.'),
    );

    this.publisher = this.connection.createChannel({
      name: 'document-ingestion-publisher',
      json: false,
      setup: async (channel: Channel) => {
        await channel.assertQueue(this.queue, { durable: true });
        await channel.assertQueue(this.deadLetterQueue, { durable: true });
        for (const retryQueue of this.retryQueues) {
          await channel.assertQueue(retryQueue.name, {
            durable: true,
            arguments: {
              'x-message-ttl': retryQueue.delayMs,
              'x-dead-letter-exchange': '',
              'x-dead-letter-routing-key': this.queue,
            },
          });
        }
      },
    });

    this.consumer = this.connection.createChannel({
      name: 'document-ingestion-consumer',
      json: false,
      setup: async (channel: Channel) => {
        await channel.assertQueue(this.queue, { durable: true });
        await channel.prefetch(1);
        await channel.consume(
          this.queue,
          (message: ConsumeMessage | null) => {
            if (message) void this.handleMessage(message);
          },
          { noAck: false },
        );
      },
    });

    await Promise.all([
      this.publisher.waitForConnect(),
      this.consumer.waitForConnect(),
    ]);
    this.logger.log(`Consuming document events from ${this.queue}.`);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([this.consumer?.close(), this.publisher?.close()]);
    await this.connection?.close();
  }

  async publishOutboxEvent(event: Record<string, unknown>): Promise<void> {
    if (!this.publisher) throw new Error('RabbitMQ publisher has not started.');
    const eventId =
      typeof event.event_id === 'string' ? event.event_id : undefined;
    await this.publisher.sendToQueue(
      this.queue,
      Buffer.from(JSON.stringify(event)),
      {
        persistent: true,
        contentType: 'application/json',
        messageId: eventId,
        timestamp: Date.now(),
      },
    );
  }

  private async handleMessage(message: ConsumeMessage): Promise<void> {
    if (this.stopped || !this.consumer || !this.publisher) return;
    let event:
      | DocumentOutboxMessage
      | ImageOutboxMessage
      | ProductImportOutboxMessage
      | undefined;
    try {
      event = JSON.parse(message.content.toString('utf8')) as
        DocumentOutboxMessage | ImageOutboxMessage | ProductImportOutboxMessage;
      if (event.event_type.startsWith('product.import.')) {
        await this.productImports.process(event as ProductImportOutboxMessage);
      } else if (event.event_type.startsWith('image.')) {
        await this.imageIngestion.process(event as ImageOutboxMessage);
      } else {
        await this.ingestion.process(event as DocumentOutboxMessage);
      }
      this.consumer.ack(message);
    } catch (error) {
      const currentAttempt = this.retryCount(message);
      const retry = this.retryQueues[currentAttempt];
      try {
        if (retry) {
          if (event && this.isImageEvent(event)) {
            await this.imageIngestion.markFailed(event, error);
          } else if (event && this.isProductImportEvent(event)) {
            await this.productImports.markRetryable(event);
          }
          await this.publisher.sendToQueue(retry.name, message.content, {
            persistent: true,
            contentType: message.properties.contentType ?? 'application/json',
            messageId: message.properties.messageId,
            headers: {
              ...message.properties.headers,
              'x-retry-count': currentAttempt + 1,
            },
          });
          this.logger.warn(
            `Retry ${currentAttempt + 1} scheduled for message ${message.properties.messageId ?? 'unknown'}.`,
          );
        } else {
          if (event && this.isImageEvent(event)) {
            await this.imageIngestion.markFailed(event, error);
          } else if (event && this.isProductImportEvent(event)) {
            await this.productImports.markFailed(event, error);
          } else if (event) {
            await this.ingestion.markFailed(
              event as DocumentOutboxMessage,
              error,
            );
          }
          await this.publisher.sendToQueue(
            this.deadLetterQueue,
            message.content,
            {
              persistent: true,
              contentType: message.properties.contentType ?? 'application/json',
              messageId: message.properties.messageId,
              headers: {
                ...message.properties.headers,
                'x-retry-count': currentAttempt,
                'x-failure-reason':
                  error instanceof Error
                    ? error.message.slice(0, 1000)
                    : 'Unknown processing error',
              },
            },
          );
          this.logger.error(
            `Message ${message.properties.messageId ?? 'unknown'} moved to the dead-letter queue.`,
          );
        }
        this.consumer.ack(message);
      } catch (publishError) {
        this.logger.error(
          'Could not publish retry/dead-letter message; requeueing the original.',
          publishError instanceof Error ? publishError.stack : undefined,
        );
        this.consumer.nack(message, false, true);
      }
    }
  }

  private retryCount(message: ConsumeMessage): number {
    const header = message.properties.headers?.['x-retry-count'];
    const publishedRetries =
      typeof header === 'number' && Number.isInteger(header) ? header : 0;
    return Math.min(
      this.retryQueues.length,
      Math.max(publishedRetries, message.fields.redelivered ? 1 : 0),
    );
  }

  private isImageEvent(
    event:
      DocumentOutboxMessage | ImageOutboxMessage | ProductImportOutboxMessage,
  ): event is ImageOutboxMessage {
    return (
      typeof event.event_type === 'string' &&
      event.event_type.startsWith('image.')
    );
  }

  private isProductImportEvent(
    event:
      DocumentOutboxMessage | ImageOutboxMessage | ProductImportOutboxMessage,
  ): event is ProductImportOutboxMessage {
    return (
      typeof event.event_type === 'string' &&
      event.event_type.startsWith('product.import.')
    );
  }
}
