import { Module } from '@nestjs/common';
import { MinioStorageProvider } from './minio-storage.provider';
import { DOCUMENT_STORAGE } from './storage-provider';

@Module({
  providers: [
    MinioStorageProvider,
    { provide: DOCUMENT_STORAGE, useExisting: MinioStorageProvider },
  ],
  exports: [DOCUMENT_STORAGE],
})
export class StorageModule {}
