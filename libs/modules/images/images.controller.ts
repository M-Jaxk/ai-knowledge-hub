import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { TenantRole } from '@prisma/client';
import type { Response } from 'express';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ListImagesDto } from './dto/list-images.dto';
import { SearchImagesDto } from './dto/search-images.dto';
import { UploadImageDto } from './dto/upload-image.dto';
import { ImagesService } from './images.service';
import { MAX_IMAGE_FILE_SIZE, MemoryImageFile } from './image-file.validation';

const ALL_TENANT_ROLES = [
  TenantRole.TENANT_ADMIN,
  TenantRole.MANAGER,
  TenantRole.EMPLOYEE,
  TenantRole.VIEWER,
] as const;
const UPLOAD_ROLES = [
  TenantRole.TENANT_ADMIN,
  TenantRole.MANAGER,
  TenantRole.EMPLOYEE,
] as const;

@ApiTags('images')
@ApiBearerAuth()
@Controller('images')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(...ALL_TENANT_ROLES)
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  @Post()
  @Roles(...UPLOAD_ROLES)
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
        title: { type: 'string', maxLength: 200 },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'Image uploaded for asynchronous indexing',
  })
  @ApiOperation({ summary: 'Upload a JPEG, PNG, or WebP image' })
  upload(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: UploadImageDto,
    @UploadedFile() file: MemoryImageFile | undefined,
  ) {
    return this.images.upload(user, input, file);
  }

  @Get()
  @ApiOkResponse({
    description: 'Images belonging to the authenticated organization',
  })
  @ApiOperation({ summary: 'List organization images' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListImagesDto) {
    return this.images.list(user, query.page, query.limit);
  }

  @Get('search')
  @ApiOkResponse({ description: 'Caption-based semantic image matches' })
  @ApiOperation({ summary: 'Search organization images by a text description' })
  search(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SearchImagesDto,
  ) {
    return this.images.search(user, query);
  }

  @Get(':id/download')
  @ApiOkResponse({ description: 'Original image content' })
  @ApiOperation({
    summary: 'Download an image from the authenticated organization',
  })
  async download(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const result = await this.images.download(user, id);
    response.setHeader('Content-Type', result.image.mimeType);
    response.setHeader('Content-Length', result.content.length);
    response.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(result.image.originalFilename)}`,
    );
    return new StreamableFile(result.content);
  }

  @Delete(':id')
  @ApiOkResponse({ description: 'Image deleted' })
  @ApiOperation({
    summary:
      'Delete an image uploaded by you or manageable by an administrator',
  })
  delete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.images.delete(user, id);
  }
}
