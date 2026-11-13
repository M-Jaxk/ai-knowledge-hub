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
import { CreateDocumentPermissionDto } from './dto/create-document-permission.dto';
import { ListDocumentsDto } from './dto/list-documents.dto';
import { UploadDocumentDto } from './dto/upload-document.dto';
import { MAX_DOCUMENT_FILE_SIZE, MemoryDocumentFile } from './document-file.validation';
import { DocumentsService } from './documents.service';

const ALL_TENANT_ROLES = [TenantRole.TENANT_ADMIN, TenantRole.MANAGER, TenantRole.EMPLOYEE, TenantRole.VIEWER] as const;
const UPLOAD_ROLES = [TenantRole.TENANT_ADMIN, TenantRole.MANAGER, TenantRole.EMPLOYEE] as const;

@ApiTags('documents')
@ApiBearerAuth()
@Controller('documents')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(...ALL_TENANT_ROLES)
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Post()
  @Roles(...UPLOAD_ROLES)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_FILE_SIZE } }))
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
  @ApiCreatedResponse({ description: 'Document uploaded and its processing event recorded in the transactional outbox' })
  @ApiOperation({ summary: 'Upload a document to the authenticated organization' })
  upload(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: UploadDocumentDto,
    @UploadedFile() file: MemoryDocumentFile | undefined,
  ) {
    return this.documents.upload(user, input, file);
  }

  @Get()
  @ApiOkResponse({ description: 'Documents the authenticated user is allowed to read' })
  @ApiOperation({ summary: 'List authorized organization documents' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListDocumentsDto) {
    return this.documents.list(user, query);
  }

  @Get(':id')
  @ApiOkResponse({ description: 'Document metadata' })
  @ApiOperation({ summary: 'Retrieve authorized document metadata' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.documents.get(user, id);
  }

  @Get(':id/chunks')
  @ApiOkResponse({ description: 'Extracted chunks for the current document version' })
  @ApiOperation({ summary: 'Inspect chunks from an authorized document' })
  getChunks(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.documents.getChunks(user, id);
  }

  @Get(':id/download')
  @ApiOkResponse({ description: 'Original document content' })
  @ApiOperation({ summary: 'Download an authorized document' })
  async download(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const result = await this.documents.download(user, id);
    response.setHeader('Content-Type', result.document.mimeType);
    response.setHeader('Content-Length', result.content.length);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(result.document.originalFilename)}`,
    );
    return new StreamableFile(result.content);
  }

  @Post(':id/replace')
  @Roles(...UPLOAD_ROLES)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_FILE_SIZE } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOkResponse({ description: 'Document replaced with a new version' })
  @ApiOperation({ summary: 'Replace the current document version' })
  replace(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: MemoryDocumentFile | undefined,
  ) {
    return this.documents.replace(user, id, file);
  }

  @Delete(':id')
  @Roles(...UPLOAD_ROLES)
  @ApiOkResponse({ description: 'Document deleted' })
  @ApiOperation({ summary: 'Delete a document the user can manage' })
  delete(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.documents.delete(user, id);
  }

  @Get(':id/permissions')
  @Roles(...UPLOAD_ROLES)
  @ApiOkResponse({ description: 'Document access grants' })
  @ApiOperation({ summary: 'List document permissions' })
  listPermissions(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.documents.listPermissions(user, id);
  }

  @Post(':id/permissions')
  @Roles(...UPLOAD_ROLES)
  @ApiCreatedResponse({ description: 'Document permission granted' })
  @ApiOperation({ summary: 'Grant a document permission to an organization member or role' })
  grantPermission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CreateDocumentPermissionDto,
  ) {
    return this.documents.grantPermission(user, id, input);
  }

  @Delete(':id/permissions/:permissionId')
  @Roles(...UPLOAD_ROLES)
  @ApiOkResponse({ description: 'Document permission revoked' })
  @ApiOperation({ summary: 'Revoke a document permission' })
  revokePermission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('permissionId', ParseUUIDPipe) permissionId: string,
  ) {
    return this.documents.revokePermission(user, id, permissionId);
  }
}
