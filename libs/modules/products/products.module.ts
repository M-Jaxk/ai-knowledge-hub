import { Module } from '@nestjs/common';
import { ImageEmbeddingsModule } from '../../integrations/embeddings/image-embeddings.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { RolesGuard } from '../auth/roles.guard';
import { ProductImportValidationService } from './product-import-validation.service';
import { ProductImportsController } from './product-imports.controller';
import { ProductImportsService } from './product-imports.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  imports: [AuthModule, ImageEmbeddingsModule, StorageModule],
  controllers: [ProductsController, ProductImportsController],
  providers: [
    ProductsService,
    ProductImportValidationService,
    ProductImportsService,
    AccessTokenGuard,
    RolesGuard,
  ],
  exports: [ProductsService],
})
export class ProductsModule {}
