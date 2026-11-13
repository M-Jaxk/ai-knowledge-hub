import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../../libs/database/prisma.service';
import { EmbeddingService } from '../../../../libs/integrations/embeddings/embedding.service';
import { DOCUMENT_STORAGE, DocumentStorageProvider } from '../../../../libs/integrations/storage/storage-provider';
import { VECTOR_STORE, type VectorStore } from '../../../../libs/modules/vector-store/vector-store';
import { chunkDocumentText, normalizeExtractedText } from './document-chunker';
import { DocumentExtractionService } from './document-extraction.service';

export interface DocumentOutboxMessage {
  event_id: string;
  event_type: string;
  tenant_id: string;
  aggregate_id: string;
  version: number;
  payload: Record<string, unknown>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DELETED_EVENT = 'document.deleted';
const PROCESSING_EVENT = 'document.processing.requested';

@Injectable()
export class DocumentIngestionService {
  private readonly logger = new Logger(DocumentIngestionService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorageProvider,
    private readonly extraction: DocumentExtractionService,
    private readonly embeddings: EmbeddingService,
    @Inject(VECTOR_STORE) private readonly vectors: VectorStore,
    private readonly config: ConfigService,
  ) {}

  async process(message: DocumentOutboxMessage): Promise<'processed' | 'skipped' | 'deleted'> {
    this.validateEnvelope(message);
    if (message.event_type === DELETED_EVENT) {
      const storageKey = message.payload.storage_key;
      if (typeof storageKey === 'string' && storageKey.length > 0) await this.storage.deleteObject(storageKey);
      return 'deleted';
    }
    if (message.event_type !== PROCESSING_EVENT) return 'skipped';

    const document = await this.prisma.document.findFirst({
      where: {
        id: message.aggregate_id,
        tenantId: message.tenant_id,
        version: message.version,
        deletedAt: null,
      },
      select: { id: true, tenantId: true, version: true, status: true, storageKey: true, mimeType: true },
    });
    if (!document || document.status === DocumentStatus.COMPLETED) return 'skipped';

    const claimed = await this.prisma.document.updateMany({
      where: { id: document.id, tenantId: document.tenantId, version: document.version, deletedAt: null },
      data: { status: DocumentStatus.PROCESSING, errorMessage: null },
    });
    if (claimed.count !== 1) return 'skipped';

    const file = await this.storage.getObject(document.storageKey);
    const extracted = normalizeExtractedText(await this.extraction.extract(document.mimeType, file));
    const minimumTextCharacters = this.config.get<number>('INGESTION_MIN_TEXT_CHARACTERS', 1);
    if (extracted.length < minimumTextCharacters) {
      throw new BadRequestException('The document contains no extractable text.');
    }

    const chunks = chunkDocumentText(extracted, {
      maxCharacters: this.config.get<number>('INGESTION_CHUNK_SIZE_CHARACTERS', 3200),
      overlapCharacters: this.config.get<number>('INGESTION_CHUNK_OVERLAP_CHARACTERS', 400),
    });
    if (chunks.length === 0) throw new BadRequestException('The document did not produce any text chunks.');

    const model = this.embeddings.getModelConfig();
    const embeddings = await this.embeddings.generateEmbeddings(chunks.map((chunk) => chunk.content));
    if (embeddings.length !== chunks.length) {
      throw new BadRequestException('Embedding provider returned an unexpected number of vectors.');
    }

    const vectorChunks = chunks.map((chunk, index) => ({
      id: randomUUID(),
      tenantId: document.tenantId,
      documentId: document.id,
      documentVersion: document.version,
      chunkIndex: chunk.chunkIndex,
      content: chunk.content,
      metadata: chunk.metadata,
      embedding: embeddings[index],
      embeddingModel: model.model,
      embeddingDimensions: model.dimensions,
      embeddingConfigVersion: model.configVersion,
    }));

    const stillProcessing = await this.prisma.document.findFirst({
      where: {
        id: document.id,
        tenantId: document.tenantId,
        version: document.version,
        deletedAt: null,
        status: DocumentStatus.PROCESSING,
      },
      select: { id: true },
    });
    if (!stillProcessing) return 'skipped';

    await this.vectors.replaceDocumentChunks(
      document.tenantId,
      document.id,
      document.version,
      vectorChunks,
    );

    const completed = await this.prisma.document.updateMany({
      where: {
        id: document.id,
        tenantId: document.tenantId,
        version: document.version,
        deletedAt: null,
        status: DocumentStatus.PROCESSING,
      },
      data: { status: DocumentStatus.COMPLETED, errorMessage: null },
    });
    if (completed.count !== 1) return 'skipped';

    this.logger.log(
      `Processed document ${document.id} version ${document.version} into ${chunks.length} embedded chunks.`,
    );
    return 'processed';
  }

  async markFailed(message: DocumentOutboxMessage, error: unknown): Promise<void> {
    if (message.event_type !== PROCESSING_EVENT || !UUID_PATTERN.test(message.aggregate_id) || !UUID_PATTERN.test(message.tenant_id)) return;
    const reason = (error instanceof Error ? error.message : 'Document ingestion failed.').slice(0, 2000);
    await this.prisma.document.updateMany({
      where: {
        id: message.aggregate_id,
        tenantId: message.tenant_id,
        version: message.version,
        deletedAt: null,
      },
      data: { status: DocumentStatus.FAILED, errorMessage: reason },
    });
  }

  private validateEnvelope(message: DocumentOutboxMessage): void {
    if (
      !message ||
      typeof message !== 'object' ||
      !UUID_PATTERN.test(message.event_id) ||
      !UUID_PATTERN.test(message.tenant_id) ||
      !UUID_PATTERN.test(message.aggregate_id) ||
      !Number.isInteger(message.version) ||
      message.version < 1 ||
      typeof message.event_type !== 'string' ||
      !message.payload ||
      typeof message.payload !== 'object' ||
      Array.isArray(message.payload)
    ) {
      throw new BadRequestException('Invalid document event envelope.');
    }
    const payloadDocumentId = message.payload.document_id;
    const payloadVersion = message.payload.document_version;
    if (payloadDocumentId !== message.aggregate_id || payloadVersion !== message.version) {
      throw new BadRequestException('Document event identity does not match its payload.');
    }
  }
}
