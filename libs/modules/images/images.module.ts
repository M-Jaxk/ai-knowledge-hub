import { Module } from '@nestjs/common';
import { ImageEmbeddingsModule } from '../../integrations/embeddings/image-embeddings.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { RolesGuard } from '../auth/roles.guard';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';

@Module({
  imports: [AuthModule, ImageEmbeddingsModule, StorageModule],
  controllers: [ImagesController],
  providers: [ImagesService, AccessTokenGuard, RolesGuard],
})
export class ImagesModule {}
