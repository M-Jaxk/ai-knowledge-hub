import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../../../../libs/database/prisma.service';
import { RabbitIngestionService } from './rabbit-ingestion.service';

const RELAYABLE_EVENTS = [
  'document.processing.requested',
  'document.deleted',
  'image.processing.requested',
  'product.import.requested',
];

@Injectable()
export class OutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private timer?: NodeJS.Timeout;
  private publishing = false;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: RabbitIngestionService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.flush(), 1_000);
    this.timer.unref();
    void this.flush();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
    this.stopped = true;
  }

  private async flush(): Promise<void> {
    if (this.publishing || this.stopped) return;
    this.publishing = true;
    try {
      const events = await this.prisma.outboxEvent.findMany({
        where: { publishedAt: null, eventType: { in: RELAYABLE_EVENTS } },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        take: 25,
      });
      for (const event of events) {
        try {
          const payload = event.payload;
          if (
            !payload ||
            typeof payload !== 'object' ||
            Array.isArray(payload)
          ) {
            throw new Error('Outbox event payload must be a JSON object.');
          }
          await this.rabbit.publishOutboxEvent(
            payload as Record<string, unknown>,
          );
          await this.prisma.outboxEvent.updateMany({
            where: { id: event.id, publishedAt: null },
            data: {
              publishedAt: new Date(),
              attempts: { increment: 1 },
              lastError: null,
            },
          });
        } catch (error) {
          const reason = (
            error instanceof Error ? error.message : 'Unknown publishing error'
          ).slice(0, 2000);
          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: { attempts: { increment: 1 }, lastError: reason },
          });
          this.logger.error(
            `Could not publish outbox event ${event.id}: ${reason}`,
          );
          break;
        }
      }
    } catch (error) {
      this.logger.error(
        'Could not read or relay pending document events from the outbox.',
        error instanceof Error ? error.stack : undefined,
      );
    } finally {
      this.publishing = false;
    }
  }
}
