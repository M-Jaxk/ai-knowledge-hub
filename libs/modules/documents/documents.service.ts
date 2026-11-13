import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DocumentPermissionLevel,
  DocumentPermissionPrincipalType,
  DocumentStatus,
  PlatformRole,
  Prisma,
  TenantRole,
  TenantStatus,
  UserStatus,
} from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { PrismaService } from '../../database/prisma.service';
import { DOCUMENT_STORAGE, DocumentStorageProvider } from '../../integrations/storage/storage-provider';
import { AuthenticatedUser } from '../auth/auth.types';
import { CreateDocumentPermissionDto } from './dto/create-document-permission.dto';
import { ListDocumentsDto } from './dto/list-documents.dto';
import { UploadDocumentDto } from './dto/upload-document.dto';
import { MemoryDocumentFile, validateDocumentFile } from './document-file.validation';

const READABLE_PERMISSION = [DocumentPermissionLevel.READ, DocumentPermissionLevel.MANAGE];
const TENANT_ROLES = Object.values(TenantRole) as string[];

type DocumentWithPermissions = Prisma.DocumentGetPayload<{ include: { permissions: true } }>;

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorageProvider,
  ) {}

  async upload(user: AuthenticatedUser, input: UploadDocumentDto, file: MemoryDocumentFile | undefined) {
    const tenantId = this.requireTenant(user);
    if (!file) throw new BadRequestException('A document file is required.');
    const validated = validateDocumentFile(file);
    const checksum = this.checksum(file.buffer);
    const duplicate = await this.prisma.document.findFirst({
      where: { tenantId, checksum, deletedAt: null },
      select: { id: true },
    });
    if (duplicate) throw new ConflictException('This document has already been uploaded to the organization.');
    await this.assertQuota(tenantId, BigInt(file.buffer.length));

    const title = this.resolveTitle(input.title, validated.originalFilename);
    const id = randomUUID();
    const storageKey = this.storageKey(tenantId, id, 1, validated.extension);
    await this.storage.putObject(storageKey, file.buffer, validated.mimeType);
    const now = new Date();

    try {
      const document = await this.prisma.$transaction(async (tx) => {
        await this.assertQuota(tenantId, BigInt(file.buffer.length), 0n, tx);
        const created = await tx.document.create({
          data: {
            id,
            tenantId,
            uploadedById: user.userId,
            title,
            originalFilename: validated.originalFilename,
            storageKey,
            mimeType: validated.mimeType,
            fileSize: BigInt(file.buffer.length),
            checksum,
            status: DocumentStatus.PENDING_PROCESSING,
          },
          include: { permissions: true },
        });
        await this.createOutboxEvent(tx, created, 'document.processing.requested', now, {
          document_id: created.id,
          document_version: created.version,
        });
        return created;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

      return this.present(document, user);
    } catch (error) {
      await this.removeObjectQuietly(storageKey);
      this.rethrowPersistenceError(error);
    }
  }

  async list(user: AuthenticatedUser, query: ListDocumentsDto) {
    const tenantId = this.requireTenant(user);
    const where = this.readableWhere(user, tenantId);
    if (query.search) {
      where.AND = [{
        OR: [
          { title: { contains: query.search, mode: 'insensitive' } },
          { originalFilename: { contains: query.search, mode: 'insensitive' } },
        ],
      }];
    }

    const [documents, total] = await this.prisma.$transaction([
      this.prisma.document.findMany({
        where,
        include: { permissions: true },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.document.count({ where }),
    ]);

    return {
      items: documents.map((document) => this.present(document, user)),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async get(user: AuthenticatedUser, id: string) {
    const document = await this.findDocument(user, id);
    return this.present(document, user);
  }

  async getChunks(user: AuthenticatedUser, id: string) {
    const document = await this.findDocument(user, id);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.documentChunk.findMany({
        where: {
          tenantId: document.tenantId,
          documentId: document.id,
          documentVersion: document.version,
        },
        select: {
          id: true,
          chunkIndex: true,
          content: true,
          metadata: true,
          embeddingModel: true,
          embeddingDimensions: true,
          embeddingConfigVersion: true,
        },
        orderBy: { chunkIndex: 'asc' },
        take: 100,
      }),
      this.prisma.documentChunk.count({
        where: {
          tenantId: document.tenantId,
          documentId: document.id,
          documentVersion: document.version,
        },
      }),
    ]);
    return {
      documentId: document.id,
      documentVersion: document.version,
      total,
      items: items.map((chunk) => ({
        id: chunk.id,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        metadata: chunk.metadata,
        embeddingModel: chunk.embeddingModel,
        embeddingDimensions: chunk.embeddingDimensions,
        embeddingConfigVersion: chunk.embeddingConfigVersion,
      })),
    };
  }

  async download(user: AuthenticatedUser, id: string) {
    const document = await this.findDocument(user, id);
    const accessLevel = this.accessLevel(document, user);
    if (!accessLevel) throw new NotFoundException('Document not found');
    const content = await this.storage.getObject(document.storageKey);
    return { document: this.present(document, user), content };
  }

  async replace(user: AuthenticatedUser, id: string, file: MemoryDocumentFile | undefined) {
    const tenantId = this.requireTenant(user);
    const current = await this.findDocument(user, id);
    this.requireManageAccess(current, user);
    if (!file) throw new BadRequestException('A replacement document file is required.');
    const validated = validateDocumentFile(file);
    const checksum = this.checksum(file.buffer);
    if (current.checksum === checksum) return this.present(current, user);

    const duplicate = await this.prisma.document.findFirst({
      where: { tenantId, checksum, id: { not: current.id }, deletedAt: null },
      select: { id: true },
    });
    if (duplicate) throw new ConflictException('This document already exists in the organization.');
    await this.assertQuota(tenantId, BigInt(file.buffer.length), current.fileSize);

    const nextVersion = current.version + 1;
    const storageKey = this.storageKey(tenantId, current.id, nextVersion, validated.extension);
    await this.storage.putObject(storageKey, file.buffer, validated.mimeType);
    const now = new Date();

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        await this.assertQuota(tenantId, BigInt(file.buffer.length), current.fileSize, tx);
        const result = await tx.document.updateMany({
          where: { id: current.id, tenantId, version: current.version, deletedAt: null },
          data: {
            originalFilename: validated.originalFilename,
            storageKey,
            mimeType: validated.mimeType,
            fileSize: BigInt(file.buffer.length),
            checksum,
            version: nextVersion,
            status: DocumentStatus.PENDING_PROCESSING,
            errorMessage: null,
          },
        });
        if (result.count !== 1) throw new ConflictException('The document changed while it was being replaced.');
        const document = await tx.document.findUniqueOrThrow({
          where: { id: current.id },
          include: { permissions: true },
        });
        await tx.documentChunk.deleteMany({ where: { tenantId, documentId: document.id } });
        await this.createOutboxEvent(tx, document, 'document.processing.requested', now, {
          document_id: document.id,
          document_version: document.version,
        });
        return document;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

      await this.removeObjectQuietly(current.storageKey);
      return this.present(updated, user);
    } catch (error) {
      await this.removeObjectQuietly(storageKey);
      this.rethrowPersistenceError(error);
    }
  }

  async delete(user: AuthenticatedUser, id: string) {
    const document = await this.findDocument(user, id);
    this.requireManageAccess(document, user);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await this.createOutboxEvent(tx, document, 'document.deleted', now, {
        document_id: document.id,
        document_version: document.version,
        storage_key: document.storageKey,
      });
      await tx.document.delete({ where: { id: document.id } });
    });

    await this.removeObjectQuietly(document.storageKey);
    return { success: true };
  }

  async listPermissions(user: AuthenticatedUser, id: string) {
    const document = await this.findDocument(user, id);
    this.requireManageAccess(document, user);
    return document.permissions.map((permission) => ({
      id: permission.id,
      principalType: permission.principalType,
      principalId: permission.principalId,
      permission: permission.permission,
      createdAt: permission.createdAt,
    }));
  }

  async grantPermission(user: AuthenticatedUser, id: string, input: CreateDocumentPermissionDto) {
    const tenantId = this.requireTenant(user);
    const document = await this.findDocument(user, id);
    this.requireManageAccess(document, user);
    await this.assertSharingEnabled(tenantId);
    await this.validatePrincipal(tenantId, input);

    const permission = await this.prisma.documentPermission.upsert({
      where: {
        tenantId_documentId_principalType_principalId_permission: {
          tenantId,
          documentId: document.id,
          principalType: input.principalType,
          principalId: input.principalId,
          permission: input.permission,
        },
      },
      create: {
        tenantId,
        documentId: document.id,
        principalType: input.principalType,
        principalId: input.principalId,
        permission: input.permission,
      },
      update: {},
    });
    return {
      id: permission.id,
      principalType: permission.principalType,
      principalId: permission.principalId,
      permission: permission.permission,
      createdAt: permission.createdAt,
    };
  }

  async revokePermission(user: AuthenticatedUser, id: string, permissionId: string) {
    const tenantId = this.requireTenant(user);
    const document = await this.findDocument(user, id);
    this.requireManageAccess(document, user);
    const deleted = await this.prisma.documentPermission.deleteMany({
      where: { id: permissionId, documentId: document.id, tenantId },
    });
    if (!deleted.count) throw new NotFoundException('Document permission not found');
    return { success: true };
  }

  private async findDocument(user: AuthenticatedUser, id: string): Promise<DocumentWithPermissions> {
    const tenantId = this.requireTenant(user);
    const document = await this.prisma.document.findFirst({
      where: { id, tenantId, deletedAt: null },
      include: { permissions: true },
    });
    if (!document || !this.accessLevel(document, user)) throw new NotFoundException('Document not found');
    return document;
  }

  private readableWhere(user: AuthenticatedUser, tenantId: string): Prisma.DocumentWhereInput {
    if (this.isTenantAdministrator(user)) return { tenantId, deletedAt: null };
    const role = TENANT_ROLES.includes(user.role) ? user.role : undefined;
    const access: Prisma.DocumentWhereInput[] = [
      { uploadedById: user.userId },
      {
        permissions: {
          some: {
            tenantId,
            principalType: DocumentPermissionPrincipalType.USER,
            principalId: user.userId,
            permission: { in: READABLE_PERMISSION },
          },
        },
      },
    ];
    if (role) {
      access.push({
        permissions: {
          some: {
            tenantId,
            principalType: DocumentPermissionPrincipalType.ROLE,
            principalId: role,
            permission: { in: READABLE_PERMISSION },
          },
        },
      });
    }
    return { tenantId, deletedAt: null, OR: access };
  }

  private accessLevel(document: DocumentWithPermissions, user: AuthenticatedUser): 'READ' | 'MANAGE' | null {
    if (this.isTenantAdministrator(user)) return 'MANAGE';
    if (document.uploadedById === user.userId) {
      return user.role === TenantRole.VIEWER ? 'READ' : 'MANAGE';
    }
    let access: 'READ' | 'MANAGE' | null = null;
    for (const permission of document.permissions) {
      if (permission.tenantId !== user.tenantId) continue;
      const matchesUser = permission.principalType === DocumentPermissionPrincipalType.USER && permission.principalId === user.userId;
      const matchesRole = permission.principalType === DocumentPermissionPrincipalType.ROLE && permission.principalId === user.role;
      if (!matchesUser && !matchesRole) continue;
      if (permission.permission === DocumentPermissionLevel.MANAGE && user.role !== TenantRole.VIEWER) return 'MANAGE';
      access = 'READ';
    }
    return access;
  }

  private requireManageAccess(document: DocumentWithPermissions, user: AuthenticatedUser): void {
    if (this.accessLevel(document, user) !== 'MANAGE') {
      throw new ForbiddenException('You do not have permission to manage this document.');
    }
  }

  private isTenantAdministrator(user: AuthenticatedUser): boolean {
    return user.platformRole === PlatformRole.SUPER_ADMIN || user.role === TenantRole.TENANT_ADMIN;
  }

  private requireTenant(user: AuthenticatedUser): string {
    if (!user.tenantId) throw new ForbiddenException('Select an active organization to access documents.');
    return user.tenantId;
  }

  private async validatePrincipal(tenantId: string, input: CreateDocumentPermissionDto): Promise<void> {
    if (input.principalType === DocumentPermissionPrincipalType.ROLE) {
      if (!TENANT_ROLES.includes(input.principalId)) throw new BadRequestException('The requested tenant role is invalid.');
      if (input.principalId === TenantRole.VIEWER && input.permission === DocumentPermissionLevel.MANAGE) {
        throw new BadRequestException('Viewer role grants cannot include document management access.');
      }
      return;
    }

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.principalId)) {
      throw new BadRequestException('A user principal must be a valid UUID.');
    }
    const membership = await this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId, userId: input.principalId } },
      include: { user: { select: { status: true } } },
    });
    if (!membership || membership.user.status !== UserStatus.ACTIVE) {
      throw new BadRequestException('The user must be an active member of this organization.');
    }
    if (membership.role === TenantRole.VIEWER && input.permission === DocumentPermissionLevel.MANAGE) {
      throw new BadRequestException('Viewer members cannot be granted document management access.');
    }
  }

  private async assertSharingEnabled(tenantId: string): Promise<void> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    const settings = tenant?.settings as unknown as { allowDocumentSharing?: boolean } | undefined;
    if (!tenant || settings?.allowDocumentSharing === false) {
      throw new ForbiddenException('Document sharing is disabled for this organization.');
    }
  }

  private async assertQuota(
    tenantId: string,
    incomingSize: bigint,
    replacingSize = 0n,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    const tenant = await client.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, settings: true },
    });
    if (!tenant || tenant.status !== TenantStatus.ACTIVE) throw new ForbiddenException('Organization is unavailable.');

    const settings = tenant.settings as unknown as { limits?: { maxDocuments?: number; maxStorageMb?: number } };
    const maxDocuments = settings.limits?.maxDocuments;
    const maxStorageMb = settings.limits?.maxStorageMb;
    const where = { tenantId, deletedAt: null };
    const [count, aggregate] = await Promise.all([
      client.document.count({ where }),
      client.document.aggregate({ where, _sum: { fileSize: true } }),
    ]);

    if (maxDocuments !== undefined && count >= maxDocuments && replacingSize === 0n) {
      throw new ConflictException('The organization has reached its document limit.');
    }
    if (maxStorageMb !== undefined) {
      const currentSize = aggregate._sum.fileSize ?? 0n;
      const maximumSize = BigInt(maxStorageMb) * 1024n * 1024n;
      if (currentSize - replacingSize + incomingSize > maximumSize) {
        throw new ConflictException('The organization has reached its storage limit.');
      }
    }
  }

  private async createOutboxEvent(
    tx: Prisma.TransactionClient,
    document: Pick<DocumentWithPermissions, 'id' | 'tenantId' | 'version'>,
    eventType: string,
    occurredAt: Date,
    payload: Record<string, string | number>,
  ): Promise<void> {
    const eventId = randomUUID();
    const event = {
      event_id: eventId,
      event_type: eventType,
      tenant_id: document.tenantId,
      aggregate_id: document.id,
      version: document.version,
      occurred_at: occurredAt.toISOString(),
      payload,
    };
    await tx.outboxEvent.create({
      data: {
        id: eventId,
        eventType,
        aggregateType: 'document',
        aggregateId: document.id,
        tenantId: document.tenantId,
        payload: event as Prisma.InputJsonValue,
        occurredAt,
      },
    });
  }

  private present(document: DocumentWithPermissions, user: AuthenticatedUser) {
    return {
      id: document.id,
      tenantId: document.tenantId,
      uploadedById: document.uploadedById,
      title: document.title,
      originalFilename: document.originalFilename,
      mimeType: document.mimeType,
      fileSize: Number(document.fileSize),
      checksum: document.checksum,
      version: document.version,
      status: document.status,
      errorMessage: document.errorMessage,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
      accessLevel: this.accessLevel(document, user),
    };
  }

  private resolveTitle(inputTitle: string | undefined, filename: string): string {
    const title = inputTitle?.trim() || basename(filename, extname(filename)).trim();
    if (!title || title.length > 200) throw new BadRequestException('Document title must be between 1 and 200 characters.');
    return title;
  }

  private storageKey(tenantId: string, documentId: string, version: number, extension: string): string {
    return `${tenantId}/${documentId}/v${version}/${randomUUID()}${extension}`;
  }

  private checksum(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
  }

  private async removeObjectQuietly(key: string): Promise<void> {
    try {
      await this.storage.deleteObject(key);
    } catch (error) {
      this.logger.error(`Could not remove obsolete document object ${key}.`, error instanceof Error ? error.stack : undefined);
    }
  }

  private rethrowPersistenceError(error: unknown): never {
    const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'P2002') {
      throw new ConflictException('A document with the same contents already exists in this organization.');
    }
    if (code === 'P2034') {
      throw new ConflictException('Document or organization limits changed; retry the operation.');
    }
    throw error;
  }
}
