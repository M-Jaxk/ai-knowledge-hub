import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiConsumes,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { PlatformRole, TenantRole } from '@prisma/client';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { CreateProductDto } from './dto/create-product.dto';
import { ListProductsDto } from './dto/list-products.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { SearchProductsDto } from './dto/search-products.dto';
import { ProductsService } from './products.service';
import {
  MAX_IMAGE_FILE_SIZE,
  MemoryImageFile,
} from '../images/image-file.validation';
import type { Response } from 'express';

const CATALOG_ROLES = [
  TenantRole.TENANT_ADMIN,
  TenantRole.MANAGER,
  TenantRole.EMPLOYEE,
  TenantRole.VIEWER,
] as const;
const PRODUCT_ADMIN_ROLES = [
  TenantRole.TENANT_ADMIN,
  PlatformRole.SUPER_ADMIN,
] as const;

@ApiTags('products')
@ApiBearerAuth()
@Controller('products')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(...CATALOG_ROLES)
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Post()
  @Roles(...PRODUCT_ADMIN_ROLES)
  @ApiCreatedResponse({ description: 'Product created' })
  @ApiOperation({
    summary: 'Create a product in the active organization catalog',
  })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateProductDto,
  ) {
    return this.products.create(user, input);
  }

  @Get()
  @ApiOkResponse({
    description: 'Paginated products in the active organization',
  })
  @ApiOperation({ summary: 'List products in the active organization catalog' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListProductsDto,
  ) {
    return this.products.list(user, query);
  }

  @Get('visual-search')
  @ApiOkResponse({ description: 'Page of tenant product visual matches' })
  @ApiOperation({
    summary: 'Search product images using a text description',
  })
  searchVisual(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SearchProductsDto,
  ) {
    return this.products.searchVisual(user, query);
  }

  @Post('visual-search')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_FILE_SIZE } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        category: { type: 'string' },
        minPrice: { type: 'string' },
        maxPrice: { type: 'string' },
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
  })
  @ApiOkResponse({ description: 'Products matching the uploaded image' })
  @ApiOperation({ summary: 'Search product images using an uploaded image' })
  searchVisualByImage(
    @CurrentUser() user: AuthenticatedUser,
    @Body() query: SearchProductsDto,
    @UploadedFile() file: MemoryImageFile | undefined,
  ) {
    return this.products.searchVisual(user, query, file);
  }

  @Get(':id')
  @ApiOkResponse({ description: 'Product detail including its images' })
  @ApiOperation({ summary: 'Retrieve a product in the active organization' })
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.get(user, id);
  }

  @Get(':id/images/:imageId/download')
  @ApiOkResponse({ description: 'Private product image content' })
  @ApiOperation({ summary: 'Download an image for a tenant product' })
  async downloadImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) productId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const result = await this.products.downloadImage(user, productId, imageId);
    response.setHeader('Content-Type', result.mimeType);
    response.setHeader('Content-Length', result.content.length);
    response.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
    );
    return new StreamableFile(result.content);
  }

  @Patch(':id')
  @Roles(...PRODUCT_ADMIN_ROLES)
  @ApiOkResponse({ description: 'Product updated' })
  @ApiOperation({
    summary: 'Update a product in the active organization catalog',
  })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateProductDto,
  ) {
    return this.products.update(user, id, input);
  }

  @Delete(':id')
  @Roles(...PRODUCT_ADMIN_ROLES)
  @ApiOkResponse({ description: 'Product deleted' })
  @ApiOperation({
    summary: 'Delete a product in the active organization catalog',
  })
  delete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.delete(user, id);
  }
}
