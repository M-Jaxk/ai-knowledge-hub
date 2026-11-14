import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  PlatformRole,
  Prisma,
  ProductAiStatus,
  ProductImportItemStatus,
  ProductImportStatus,
  ProductImageStatus,
  TenantRole,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { DOCUMENT_STORAGE } from '../../integrations/storage/storage-provider';
import type { DocumentStorageProvider } from '../../integrations/storage/storage-provider';
import { AuthenticatedUser } from '../auth/auth.types';
import { ProductImportFiles } from './dto/product-import-files.dto';
import { ProductImportValidationService } from './product-import-validation.service';
import { ProductImportRow } from './product-import.validation';
import { ListProductImportsDto } from './dto/list-product-imports.dto';

const MAX_IMPORT_ITEM_RETRIES = 3;

@Injectable()
export class ProductImportsService {
  private readonly logger = new Logger(ProductImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorageProvider,
    private readonly validation: ProductImportValidationService,
  ) {}

  async validate(
    user: AuthenticatedUser,
    files: ProductImportFiles | undefined,
  ) {
    this.assertCanImport(user);
    const result = await this.validation.validate(user, files);
    const { rows: _rows, ...publicResult } = result;
    void _rows;
    return publicResult;
  }

  async upload(user: AuthenticatedUser, files: ProductImportFiles | undefined) {
    const tenantId = this.requireTenant(user);
    this.assertCanImport(user);
    const { csvFile, zipFile } = files ?? {};
    if (!csvFile || !zipFile) {
      throw new BadRequestException(
        'Both csvFile and zipFile uploads are required.',
      );
    }
    const parsed = await this.validation.validateDetailed(user, files);
    if (!parsed.result.valid) {
      const { rows: _rows, ...validationResult } = parsed.result;
      void _rows;
      throw new UnprocessableEntityException({
        message: 'Product import files contain validation errors.',
        validation: validationResult,
      });
    }
    if (parsed.result.validRows === 0) {
      throw new BadRequestException(
        'The CSV does not contain any product rows.',
      );
    }

    const importId = randomUUID();
    const csvStorageKey = `${tenantId}/product-imports/${importId}/products.csv`;
    const zipStorageKey = `${tenantId}/product-imports/${importId}/product-images.zip`;
    let csvStored = false;
    let zipStored = false;
    try {
      await this.storage.putObject(csvStorageKey, csvFile.buffer, 'text/csv');
      csvStored = true;
      await this.storage.putObject(
        zipStorageKey,
        zipFile.buffer,
        'application/zip',
      );
      zipStored = true;

      const now = new Date();
      const eventId = randomUUID();
      await this.prisma.$transaction(async (tx) => {
        await tx.productImportJob.create({
          data: {
            id: importId,
            tenantId,
            createdById: user.userId,
            status: ProductImportStatus.QUEUED,
            csvFilename: parsed.csvFilename,
            zipFilename: parsed.zipFilename,
            csvStorageKey,
            zipStorageKey,
            totalItems: parsed.result.validRows,
            items: {
              create: parsed.result.rows.map((row) => this.toImportItem(row)),
            },
          },
        });
        const event = {
          event_id: eventId,
          event_type: 'product.import.requested',
          tenant_id: tenantId,
          aggregate_id: importId,
          version: 1,
          occurred_at: now.toISOString(),
          payload: { import_id: importId },
        };
        await tx.outboxEvent.create({
          data: {
            id: eventId,
            eventType: event.event_type,
            aggregateType: 'product_import',
            aggregateId: importId,
            tenantId,
            payload: event,
            occurredAt: now,
          },
        });
      });
    } catch (error) {
      const cleanup = await Promise.allSettled([
        ...(csvStored ? [this.storage.deleteObject(csvStorageKey)] : []),
        ...(zipStored ? [this.storage.deleteObject(zipStorageKey)] : []),
      ]);
      for (const result of cleanup) {
        if (result.status === 'rejected') {
          this.logger.error(
            `Could not remove staged product import ${importId}.`,
            result.reason instanceof Error ? result.reason.stack : undefined,
          );
        }
      }
      throw error;
    }

    return {
      importId,
      status: ProductImportStatus.QUEUED,
      totalItems: parsed.result.validRows,
      message: 'Import uploaded successfully',
    };
  }

  async list(user: AuthenticatedUser, query: ListProductImportsDto) {
    const tenantId = this.requireTenant(user);
    this.assertCanImport(user);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.productImportJob.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: {
          id: true,
          status: true,
          csvFilename: true,
          zipFilename: true,
          totalItems: true,
          processedItems: true,
          failedItems: true,
          createdAt: true,
          startedAt: true,
          completedAt: true,
          _count: { select: { items: true } },
        },
      }),
      this.prisma.productImportJob.count({ where: { tenantId } }),
    ]);
    return {
      items: items.map((job) => ({
        ...job,
        progressPercent: this.progressPercent(
          job.processedItems + job.failedItems,
          job.totalItems,
        ),
      })),
      page: query.page,
      limit: query.limit,
      total,
    };
  }

  async get(user: AuthenticatedUser, importId: string) {
    const tenantId = this.requireTenant(user);
    this.assertCanImport(user);
    const job = await this.prisma.productImportJob.findFirst({
      where: { id: importId, tenantId },
      select: {
        id: true,
        status: true,
        csvFilename: true,
        zipFilename: true,
        totalItems: true,
        processedItems: true,
        failedItems: true,
        createdAt: true,
        startedAt: true,
        completedAt: true,
        items: {
          orderBy: { rowNumber: 'asc' },
          select: {
            id: true,
            rowNumber: true,
            sku: true,
            productId: true,
            status: true,
            errorMessage: true,
            textEmbeddingStatus: true,
            textEmbeddingError: true,
            retryAfter: true,
            retryCount: true,
            product: {
              select: {
                images: {
                  orderBy: { createdAt: 'asc' },
                  select: {
                    id: true,
                    sourceFilename: true,
                    status: true,
                    captionStatus: true,
                    captionError: true,
                    embeddingStatus: true,
                    embeddingError: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!job) throw new NotFoundException('Product import job not found.');
    return {
      ...job,
      progressPercent: this.progressPercent(
        job.processedItems + job.failedItems,
        job.totalItems,
      ),
    };
  }

  async errors(user: AuthenticatedUser, importId: string) {
    const job = await this.get(user, importId);
    const rows = job.items
      .filter(
        (item) =>
          item.status === ProductImportItemStatus.FAILED ||
          item.textEmbeddingError ||
          item.product?.images.some(
            (image) => image.captionError || image.embeddingError,
          ),
      )
      .map((item) => {
        const messages = [
          item.errorMessage,
          item.textEmbeddingError,
          ...(item.product?.images.flatMap((image) => [
            image.captionError,
            image.embeddingError,
          ]) ?? []),
        ].filter((message): message is string => Boolean(message));
        return [
          item.rowNumber,
          item.sku,
          item.status,
          item.retryCount,
          messages.join('; '),
        ];
      });
    const content = [['row', 'sku', 'status', 'retry_count', 'errors'], ...rows]
      .map((row) =>
        row.map((field) => this.csvField(String(field ?? ''))).join(','),
      )
      .join('\r\n');
    return {
      filename: `product-import-${importId}-errors.csv`,
      content,
    };
  }

  async retry(user: AuthenticatedUser, importId: string) {
    const tenantId = this.requireTenant(user);
    this.assertCanImport(user);
    const eventId = randomUUID();
    const now = new Date();
    const retriedCount = await this.prisma.$transaction(async (tx) => {
      const job = await tx.productImportJob.findFirst({
        where: { id: importId, tenantId },
        select: { id: true, status: true },
      });
      if (!job) throw new NotFoundException('Product import job not found.');
      if (
        job.status !== ProductImportStatus.FAILED &&
        job.status !== ProductImportStatus.PARTIALLY_COMPLETED
      ) {
        throw new ConflictException(
          'Only failed or partially completed imports can be retried.',
        );
      }
      const failedItems = await tx.productImportItem.findMany({
        where: {
          tenantId,
          importJobId: importId,
          status: ProductImportItemStatus.FAILED,
          retryCount: { lt: MAX_IMPORT_ITEM_RETRIES },
          OR: [{ retryAfter: null }, { retryAfter: { lte: new Date() } }],
        },
        select: { id: true, productId: true },
      });
      if (!failedItems.length) {
        throw new ConflictException(
          'There are no failed import rows with retry attempts remaining.',
        );
      }
      const itemIds = failedItems.map((item) => item.id);
      await tx.productImportItem.updateMany({
        where: { tenantId, importJobId: importId, id: { in: itemIds } },
        data: {
          status: ProductImportItemStatus.PENDING,
          errorMessage: null,
          retryAfter: null,
          retryCount: { increment: 1 },
        },
      });
      await tx.productImportItem.updateMany({
        where: {
          tenantId,
          importJobId: importId,
          id: { in: itemIds },
          textEmbeddingStatus: {
            in: [ProductAiStatus.FAILED, ProductAiStatus.PROCESSING],
          },
        },
        data: {
          textEmbeddingStatus: ProductAiStatus.PENDING,
          textEmbeddingError: null,
        },
      });
      const productIds = failedItems
        .map((item) => item.productId)
        .filter((id): id is string => id !== null);
      if (productIds.length) {
        await tx.productImage.updateMany({
          where: {
            tenantId,
            productId: { in: productIds },
            captionStatus: {
              in: [ProductAiStatus.FAILED, ProductAiStatus.PROCESSING],
            },
          },
          data: {
            captionStatus: ProductAiStatus.PENDING,
            captionError: null,
            status: ProductImageStatus.PENDING_PROCESSING,
          },
        });
        await tx.productImage.updateMany({
          where: {
            tenantId,
            productId: { in: productIds },
            embeddingStatus: {
              in: [ProductAiStatus.FAILED, ProductAiStatus.PROCESSING],
            },
          },
          data: {
            embeddingStatus: ProductAiStatus.PENDING,
            embeddingError: null,
            status: ProductImageStatus.PENDING_PROCESSING,
          },
        });
      }
      const completedItems = await tx.productImportItem.count({
        where: {
          tenantId,
          importJobId: importId,
          status: ProductImportItemStatus.COMPLETED,
        },
      });
      await tx.productImportJob.update({
        where: { id: importId },
        data: {
          status: ProductImportStatus.QUEUED,
          processedItems: completedItems,
          failedItems: 0,
          startedAt: null,
          completedAt: null,
        },
      });
      const event = {
        event_id: eventId,
        event_type: 'product.import.requested',
        tenant_id: tenantId,
        aggregate_id: importId,
        version: 1,
        occurred_at: now.toISOString(),
        payload: { import_id: importId },
      };
      await tx.outboxEvent.create({
        data: {
          id: eventId,
          eventType: event.event_type,
          aggregateType: 'product_import',
          aggregateId: importId,
          tenantId,
          payload: event,
          occurredAt: now,
        },
      });
      return failedItems.length;
    });
    return {
      importId,
      status: ProductImportStatus.QUEUED,
      retriedItems: retriedCount,
    };
  }

  async cancel(user: AuthenticatedUser, importId: string) {
    const tenantId = this.requireTenant(user);
    this.assertCanImport(user);
    const job = await this.prisma.$transaction(async (tx) => {
      const current = await tx.productImportJob.findFirst({
        where: { id: importId, tenantId },
        select: { id: true, status: true },
      });
      if (!current)
        throw new NotFoundException('Product import job not found.');
      if (
        current.status !== ProductImportStatus.UPLOADED &&
        current.status !== ProductImportStatus.QUEUED &&
        current.status !== ProductImportStatus.PROCESSING
      ) {
        throw new ConflictException('This product import cannot be cancelled.');
      }
      await tx.productImportItem.updateMany({
        where: {
          tenantId,
          importJobId: importId,
          status: ProductImportItemStatus.PENDING,
        },
        data: { status: ProductImportItemStatus.CANCELLED },
      });
      return tx.productImportJob.update({
        where: { id: importId },
        data: {
          status: ProductImportStatus.CANCELLED,
          completedAt: new Date(),
        },
      });
    });
    await this.cleanupStagedFiles(tenantId, importId);
    return job;
  }

  private toImportItem(row: ProductImportRow) {
    return {
      rowNumber: row.rowNumber,
      sku: row.sku,
      rowData: JSON.parse(JSON.stringify(row)) as Prisma.InputJsonValue,
    };
  }

  private assertCanImport(user: AuthenticatedUser): void {
    if (
      user.platformRole !== PlatformRole.SUPER_ADMIN &&
      user.role !== TenantRole.TENANT_ADMIN
    ) {
      throw new ForbiddenException(
        'Only organization administrators can import products.',
      );
    }
  }

  private requireTenant(user: AuthenticatedUser): string {
    if (!user.tenantId) {
      throw new ForbiddenException(
        'Select an active organization to import products.',
      );
    }
    return user.tenantId;
  }

  private progressPercent(completed: number, total: number): number {
    return total === 0 ? 0 : Math.round((completed / total) * 100);
  }

  private csvField(value: string): string {
    const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${safe.replace(/"/g, '""')}"`;
  }

  private async cleanupStagedFiles(
    tenantId: string,
    importId: string,
  ): Promise<void> {
    const job = await this.prisma.productImportJob.findFirst({
      where: { id: importId, tenantId },
      select: { csvStorageKey: true, zipStorageKey: true },
    });
    if (!job) return;
    const results = await Promise.allSettled([
      this.storage.deleteObject(job.csvStorageKey),
      this.storage.deleteObject(job.zipStorageKey),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error(
          `Could not remove staged product import ${importId}.`,
          result.reason instanceof Error ? result.reason.stack : undefined,
        );
      }
    }
  }
}
