import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EmbeddingsModule } from '../../integrations/embeddings/embeddings.module';
import { AuthModule } from '../auth/auth.module';
import { VectorStoreModule } from '../vector-store/vector-store.module';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';
import { LexicalOverlapReranker, NoopReranker, RETRIEVAL_RERANKER } from './reranker';
import { RetrievalService } from './retrieval.service';

@Module({
  imports: [AuthModule, ConfigModule, EmbeddingsModule, VectorStoreModule],
  controllers: [KnowledgeController],
  providers: [
    KnowledgeService,
    RetrievalService,
    {
      provide: RETRIEVAL_RERANKER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<string>('RETRIEVAL_RERANK_ENABLED', 'false') === 'true'
          ? new LexicalOverlapReranker()
          : new NoopReranker(),
    },
  ],
  exports: [RetrievalService],
})
export class RetrievalModule {}
