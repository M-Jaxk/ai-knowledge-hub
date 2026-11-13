import { Module } from '@nestjs/common';
import { LlmModule } from '../../integrations/llm/llm.module';
import { RetrievalModule } from '../retrieval/retrieval.module';
import { RagService } from './rag.service';

@Module({
  imports: [RetrievalModule, LlmModule],
  providers: [RagService],
  exports: [RagService],
})
export class RagModule {}
