import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import * as Joi from 'joi';
import { DatabaseModule } from '../../../libs/database/database.module';
import { EmbeddingsModule } from '../../../libs/integrations/embeddings/embeddings.module';
import { ImageEmbeddingsModule } from '../../../libs/integrations/embeddings/image-embeddings.module';
import { StorageModule } from '../../../libs/integrations/storage/storage.module';
import { VisionModule } from '../../../libs/integrations/vision/vision.module';
import { VectorStoreModule } from '../../../libs/modules/vector-store/vector-store.module';
import { ProductsModule } from '../../../libs/modules/products/products.module';
import { DocumentExtractionService } from './ingestion/document-extraction.service';
import { DocumentIngestionService } from './ingestion/document-ingestion.service';
import { ImageIngestionService } from './ingestion/image-ingestion.service';
import { OutboxRelayService } from './ingestion/outbox-relay.service';
import { ProductImportIngestionService } from './ingestion/product-import-ingestion.service';
import { RabbitIngestionService } from './ingestion/rabbit-ingestion.service';

const ollamaEnv = {
  OLLAMA_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  OLLAMA_EMBEDDING_MODEL: Joi.string().min(1).default('nomic-embed-text'),
  EMBEDDING_DIMENSIONS: Joi.number().integer().valid(768).default(768),
  EMBEDDING_CONFIG_VERSION: Joi.number().integer().min(1).default(1),
  EMBEDDING_BATCH_SIZE: Joi.number().integer().min(1).max(64).default(16),
  OLLAMA_EMBEDDING_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(300000)
    .default(60000),
  OLLAMA_EMBEDDING_MAX_RETRIES: Joi.number().integer().min(0).max(5).default(2),
  OLLAMA_IMAGE_EMBEDDING_MODEL: Joi.string().min(1).default('embeddinggemma-2'),
  IMAGE_EMBEDDING_DIMENSIONS: Joi.number().integer().valid(768).default(768),
  IMAGE_EMBEDDING_CONFIG_VERSION: Joi.number().integer().min(1).default(1),
  OLLAMA_IMAGE_EMBEDDING_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(300000)
    .default(60000),
  OLLAMA_VISION_MODEL: Joi.string().min(1).default('llava'),
  OLLAMA_VISION_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(600000)
    .default(120000),
};

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        NODE_ENV: Joi.string()
          .valid('development', 'test', 'production')
          .default('development'),
        DATABASE_URL: Joi.string()
          .uri({ scheme: ['postgres', 'postgresql'] })
          .required(),
        RABBITMQ_URL: Joi.string()
          .uri({ scheme: ['amqp', 'amqps'] })
          .required(),
        RABBITMQ_QUEUE: Joi.string().min(1).default('aihub.document-ingestion'),
        MINIO_ENDPOINT: Joi.string().hostname().required(),
        MINIO_PORT: Joi.number().port().default(9000),
        MINIO_USE_SSL: Joi.string().valid('true', 'false').default('false'),
        MINIO_ACCESS_KEY: Joi.string().min(1).required(),
        MINIO_SECRET_KEY: Joi.string().min(1).required(),
        MINIO_BUCKET: Joi.string()
          .pattern(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
          .default('knowledge-documents'),
        INGESTION_CHUNK_SIZE_CHARACTERS: Joi.number()
          .integer()
          .min(500)
          .max(8000)
          .default(3200),
        INGESTION_CHUNK_OVERLAP_CHARACTERS: Joi.number()
          .integer()
          .min(0)
          .max(2000)
          .default(400),
        INGESTION_MIN_TEXT_CHARACTERS: Joi.number()
          .integer()
          .min(1)
          .max(10000)
          .default(1),
        ...ollamaEnv,
      }),
    }),
    DatabaseModule,
    StorageModule,
    EmbeddingsModule,
    ImageEmbeddingsModule,
    VisionModule,
    VectorStoreModule,
    ProductsModule,
  ],
  providers: [
    DocumentExtractionService,
    DocumentIngestionService,
    ImageIngestionService,
    ProductImportIngestionService,
    RabbitIngestionService,
    OutboxRelayService,
  ],
})
export class WorkerModule {}
