import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { PlatformRole, TenantRole } from '@prisma/client';
import type { Response } from 'express';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  MAX_PRODUCT_IMPORT_ZIP_SIZE,
  MemoryProductImportFile,
} from './dto/product-import-files.dto';
import { ListProductImportsDto } from './dto/list-product-imports.dto';
import { ProductImportsService } from './product-imports.service';

const IMPORT_ADMIN_ROLES = [
  TenantRole.TENANT_ADMIN,
  PlatformRole.SUPER_ADMIN,
] as const;
const CSV_TEMPLATE =
  'sku,name,description,category,price,currency,color,material,brand,images\r\n' +
  'BAG001,Leather Handbag,Classic leather handbag,Bags,59.99,USD,Black,Leather,Brand A,handbag-01.jpg|handbag-02.jpg\r\n';
const PRODUCT_IMPORT_FILES_INTERCEPTOR = FileFieldsInterceptor(
  [
    { name: 'csvFile', maxCount: 1 },
    { name: 'zipFile', maxCount: 1 },
  ],
  {
    limits: { files: 2, fileSize: MAX_PRODUCT_IMPORT_ZIP_SIZE },
  },
);

@ApiTags('product-imports')
@ApiBearerAuth()
@Controller('product-imports')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(...IMPORT_ADMIN_ROLES)
export class ProductImportsController {
  constructor(private readonly imports: ProductImportsService) {}

  @Get()
  @ApiOkResponse({ description: 'Tenant-scoped product import jobs' })
  @ApiOperation({ summary: 'List product imports and their progress' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListProductImportsDto,
  ) {
    return this.imports.list(user, query);
  }

  @Get('template')
  @ApiOkResponse({ description: 'CSV product import template' })
  @ApiOperation({ summary: 'Download the product import CSV template' })
  template(@Res({ passthrough: true }) response: Response): string {
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="product-import-template.csv"',
    );
    return CSV_TEMPLATE;
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(PRODUCT_IMPORT_FILES_INTERCEPTOR)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['csvFile', 'zipFile'],
      properties: {
        csvFile: { type: 'string', format: 'binary' },
        zipFile: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiOkResponse({ description: 'Row-level CSV and ZIP validation report' })
  @ApiOperation({ summary: 'Validate product CSV data and image ZIP archive' })
  validate(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFiles()
    files: {
      csvFile?: MemoryProductImportFile[];
      zipFile?: MemoryProductImportFile[];
    },
  ) {
    return this.imports.validate(user, this.filesFrom(files));
  }

  @Post()
  @UseInterceptors(PRODUCT_IMPORT_FILES_INTERCEPTOR)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['csvFile', 'zipFile'],
      properties: {
        csvFile: { type: 'string', format: 'binary' },
        zipFile: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Product import job queued' })
  @ApiOperation({
    summary: 'Upload product files and queue a background import',
  })
  upload(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFiles()
    files: {
      csvFile?: MemoryProductImportFile[];
      zipFile?: MemoryProductImportFile[];
    },
  ) {
    return this.imports.upload(user, this.filesFrom(files));
  }

  @Get(':id/errors')
  @ApiOkResponse({
    description: 'CSV report of failed import rows and AI operations',
  })
  @ApiOperation({ summary: 'Download product import errors' })
  async errors(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) importId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const report = await this.imports.errors(user, importId);
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${report.filename}"`,
    );
    return report.content;
  }

  @Get(':id')
  @ApiOkResponse({ description: 'Product import details and row progress' })
  @ApiOperation({ summary: 'Get product import details' })
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) importId: string,
  ) {
    return this.imports.get(user, importId);
  }

  @Post(':id/retry')
  @ApiOkResponse({ description: 'Failed rows requeued for processing' })
  @ApiOperation({ summary: 'Retry failed product import rows' })
  retry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) importId: string,
  ) {
    return this.imports.retry(user, importId);
  }

  @Post(':id/cancel')
  @ApiOkResponse({ description: 'Product import cancelled' })
  @ApiOperation({ summary: 'Cancel a queued or running product import' })
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) importId: string,
  ) {
    return this.imports.cancel(user, importId);
  }

  private filesFrom(
    files:
      | {
          csvFile?: MemoryProductImportFile[];
          zipFile?: MemoryProductImportFile[];
        }
      | undefined,
  ): { csvFile?: MemoryProductImportFile; zipFile?: MemoryProductImportFile } {
    return {
      csvFile: files?.csvFile?.[0],
      zipFile: files?.zipFile?.[0],
    };
  }
}
