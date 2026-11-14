import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import * as Joi from 'joi';
import { DatabaseModule } from '../../../libs/database/database.module';
import { AuthModule } from '../../../libs/modules/auth/auth.module';
import { ConversationsModule } from '../../../libs/modules/conversations/conversations.module';
import { DocumentsModule } from '../../../libs/modules/documents/documents.module';
import { ImagesModule } from '../../../libs/modules/images/images.module';
import { ProductsModule } from '../../../libs/modules/products/products.module';
import { RetrievalModule } from '../../../libs/modules/retrieval/retrieval.module';
import { TenantsModule } from '../../../libs/modules/tenants/tenants.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        NODE_ENV: Joi.string()
          .valid('development', 'test', 'production')
          .default('development'),
        PORT: Joi.number().port().default(3000),
        FRONTEND_ORIGIN: Joi.string().default('http://localhost:5173'),
        DATABASE_URL: Joi.string()
          .uri({ scheme: ['postgres', 'postgresql'] })
          .required(),
        JWT_SECRET: Joi.string().min(32).required(),
        JWT_REFRESH_TTL_DAYS: Joi.number().integer().min(1).max(90).default(30),
        MINIO_ENDPOINT: Joi.string().hostname().required(),
        MINIO_PORT: Joi.number().port().default(9000),
        MINIO_ACCESS_KEY: Joi.string().min(1).required(),
        MINIO_SECRET_KEY: Joi.string().min(1).required(),
        MINIO_BUCKET: Joi.string()
          .pattern(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
          .default('knowledge-documents'),
        MINIO_USE_SSL: Joi.string().valid('true', 'false').default('false'),
        OLLAMA_BASE_URL: Joi.string()
          .uri({ scheme: ['http', 'https'] })
          .required(),
        OLLAMA_CHAT_MODEL: Joi.string().min(1).default('qwen3.5:9b'),
        OLLAMA_CHAT_TIMEOUT_MS: Joi.number()
          .integer()
          .min(1000)
          .max(600000)
          .default(120000),
        OLLAMA_CHAT_MAX_RETRIES: Joi.number()
          .integer()
          .min(0)
          .max(5)
          .default(1),
        OLLAMA_CHAT_TEMPERATURE: Joi.number().min(0).max(2).default(0.2),
        OLLAMA_CHAT_NUM_CTX: Joi.number()
          .integer()
          .min(2048)
          .max(131072)
          .default(12288),
        OLLAMA_CHAT_NUM_PREDICT: Joi.number()
          .integer()
          .min(1)
          .max(8192)
          .default(1024),
        OLLAMA_VISION_MODEL: Joi.string().min(1).default('llava'),
        OLLAMA_VISION_TIMEOUT_MS: Joi.number()
          .integer()
          .min(1000)
          .max(600000)
          .default(120000),
        OLLAMA_EMBEDDING_MODEL: Joi.string().min(1).default('nomic-embed-text'),
        EMBEDDING_DIMENSIONS: Joi.number().integer().valid(768).default(768),
        EMBEDDING_CONFIG_VERSION: Joi.number().integer().min(1).default(1),
        EMBEDDING_BATCH_SIZE: Joi.number().integer().min(1).max(64).default(16),
        OLLAMA_EMBEDDING_TIMEOUT_MS: Joi.number()
          .integer()
          .min(1000)
          .max(300000)
          .default(60000),
        OLLAMA_EMBEDDING_MAX_RETRIES: Joi.number()
          .integer()
          .min(0)
          .max(5)
          .default(2),
        OLLAMA_IMAGE_EMBEDDING_MODEL: Joi.string()
          .min(1)
          .default('embeddinggemma-2'),
        IMAGE_EMBEDDING_DIMENSIONS: Joi.number()
          .integer()
          .valid(768)
          .default(768),
        IMAGE_EMBEDDING_CONFIG_VERSION: Joi.number()
          .integer()
          .min(1)
          .default(1),
        OLLAMA_IMAGE_EMBEDDING_TIMEOUT_MS: Joi.number()
          .integer()
          .min(1000)
          .max(300000)
          .default(60000),
        RAG_TOP_K: Joi.number().integer().min(1).max(20).default(5),
        RAG_HISTORY_MESSAGE_LIMIT: Joi.number()
          .integer()
          .min(0)
          .max(40)
          .default(8),
        RETRIEVAL_MODE: Joi.string()
          .valid('semantic', 'keyword', 'hybrid')
          .default('hybrid'),
        RETRIEVAL_CANDIDATE_MULTIPLIER: Joi.number()
          .integer()
          .min(1)
          .max(10)
          .default(2),
        RETRIEVAL_RRF_K: Joi.number().integer().min(1).max(200).default(60),
        RETRIEVAL_RERANK_ENABLED: Joi.string()
          .valid('true', 'false')
          .default('false'),
        RETRIEVAL_CACHE_TTL_MS: Joi.number()
          .integer()
          .min(0)
          .max(600000)
          .default(0),
        RETRIEVAL_CACHE_MAX_ENTRIES: Joi.number()
          .integer()
          .min(1)
          .max(10000)
          .default(128),
      }),
    }),
    DatabaseModule,
    AuthModule,
    ConversationsModule,
    DocumentsModule,
    ImagesModule,
    ProductsModule,
    HealthModule,
    RetrievalModule,
    TenantsModule,
  ],
})
export class ApiModule {}
