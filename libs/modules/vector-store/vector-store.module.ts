import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PgVectorStoreService } from './pgvector-store.service';
import { VECTOR_STORE } from './vector-store';

@Module({
  imports: [DatabaseModule],
  providers: [
    PgVectorStoreService,
    { provide: VECTOR_STORE, useExisting: PgVectorStoreService },
  ],
  exports: [VECTOR_STORE, PgVectorStoreService],
})
export class VectorStoreModule {}
