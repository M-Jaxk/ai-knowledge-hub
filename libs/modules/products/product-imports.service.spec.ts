import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PlatformRole,
  ProductImportItemStatus,
  ProductImportStatus,
  TenantRole,
} from '@prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { DocumentStorageProvider } from '../../integrations/storage/storage-provider';
import type { PrismaService } from '../../database/prisma.service';
import type { ProductImportValidationService } from './product-import-validation.service';
import { ProductImportsService } from './product-imports.service';
import { ListProductImportsDto } from './dto/list-product-imports.dto';

const user: AuthenticatedUser = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'admin@example.test',
  name: 'Organization Admin',
  platformRole: PlatformRole.USER,
  tenantId: '22222222-2222-4222-8222-222222222222',
  role: TenantRole.TENANT_ADMIN,
};

const files = {
  csvFile: {
    buffer: Buffer.from('csv'),
    originalname: 'products.csv',
    size: 3,
  },
  zipFile: {
    buffer: Buffer.from('zip'),
    originalname: 'images.zip',
    size: 3,
  },
};

const parsedImport = {
  csvFilename: 'products.csv',
  zipFilename: 'images.zip',
  result: {
    valid: true,
    totalRows: 1,
    validRows: 1,
    invalidRows: 0,
    errors: [],
    warnings: [],
    rows: [
      {
        rowNumber: 2,
        sku: 'BAG001',
        name: 'Leather Bag',
        description: 'Durable handbag',
        category: 'Bags',
        price: '59.99',
        currency: 'USD',
        attributes: { color: 'Black' },
        images: ['bag-front.png'],
      },
    ],
  },
};

describe('ProductImportsService', () => {
  it('lists only the active tenant imports and exposes safe progress summaries', async () => {
    let receivedJobWhere: unknown;
    const prisma = {
      $transaction: async (operations: Promise<unknown>[]) =>
        Promise.all(operations),
      productImportJob: {
        findMany: async ({ where }: { where: unknown }) => {
          receivedJobWhere = where;
          return [
            {
              id: 'import-id',
              status: ProductImportStatus.PROCESSING,
              csvFilename: 'items.csv',
              zipFilename: 'images.zip',
              totalItems: 4,
              processedItems: 2,
              failedItems: 1,
              createdAt: new Date(),
              startedAt: new Date(),
              completedAt: null,
              _count: { items: 4 },
            },
          ];
        },
        count: async () => 1,
      },
    } as unknown as PrismaService;
    const service = new ProductImportsService(
      prisma,
      {} as DocumentStorageProvider,
      {} as ProductImportValidationService,
    );
    const query = Object.assign(new ListProductImportsDto(), {
      page: 1,
      limit: 20,
    });

    const result = await service.list(user, query);

    assert.deepEqual(receivedJobWhere, { tenantId: user.tenantId });
    assert.equal(result.items[0]?.progressPercent, 75);
    assert.equal(result.total, 1);
  });

  it('escapes spreadsheet formula values in the CSV error report', async () => {
    const service = new ProductImportsService(
      {} as PrismaService,
      {} as DocumentStorageProvider,
      {} as ProductImportValidationService,
    );
    const job = {
      items: [
        {
          rowNumber: 8,
          sku: '=CMD()',
          status: 'FAILED',
          retryCount: 2,
          errorMessage: 'invalid row',
          textEmbeddingError: null,
          product: { images: [] },
        },
      ],
    };
    (service as unknown as { get: () => Promise<unknown> }).get = async () =>
      job;

    const report = await service.errors(user, 'import-id');

    assert.match(report.content, /"'=CMD\(\)"/);
    assert.match(report.content, /"invalid row"/);
  });

  it('requeues only retryable failed rows and writes an outbox event', async () => {
    const updatedItems: Array<Record<string, unknown>> = [];
    let updatedJob: Record<string, unknown> | undefined;
    let createdEvent = false;
    const tx = {
      productImportJob: {
        findFirst: async () => ({
          id: 'import-id',
          status: ProductImportStatus.PARTIALLY_COMPLETED,
        }),
        update: async ({ data }: { data: Record<string, unknown> }) => {
          updatedJob = data;
        },
      },
      productImportItem: {
        findMany: async () => [{ id: 'item-id', productId: 'product-id' }],
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          updatedItems.push(data);
          return { count: 1 };
        },
        count: async () => 1,
      },
      productImage: {
        updateMany: async () => ({ count: 1 }),
      },
      outboxEvent: {
        create: async () => {
          createdEvent = true;
        },
      },
    };
    const prisma = {
      $transaction: async (
        operation: (transaction: typeof tx) => Promise<unknown>,
      ) => operation(tx),
    } as unknown as PrismaService;
    const service = new ProductImportsService(
      prisma,
      {} as DocumentStorageProvider,
      {} as ProductImportValidationService,
    );

    const result = await service.retry(user, 'import-id');

    assert.equal(result.retriedItems, 1);
    assert.equal(result.status, ProductImportStatus.QUEUED);
    assert.equal(updatedItems.length, 2);
    assert.equal(updatedJob?.status, ProductImportStatus.QUEUED);
    assert.equal(createdEvent, true);
  });

  it('cancels pending rows and removes staged files for the tenant-owned job', async () => {
    const cancelledRows: Record<string, unknown>[] = [];
    const deleted: string[] = [];
    const tx = {
      productImportJob: {
        findFirst: async () => ({
          id: 'import-id',
          status: ProductImportStatus.PROCESSING,
        }),
        update: async ({ data }: { data: Record<string, unknown> }) => data,
      },
      productImportItem: {
        updateMany: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          cancelledRows.push({ where, data });
          return { count: 1 };
        },
      },
    };
    const prisma = {
      $transaction: async (
        operation: (transaction: typeof tx) => Promise<unknown>,
      ) => operation(tx),
      productImportJob: {
        findFirst: async () => ({
          csvStorageKey: 'tenant/import/products.csv',
          zipStorageKey: 'tenant/import/images.zip',
        }),
      },
    } as unknown as PrismaService;
    const storage = {
      deleteObject: async (key: string) => {
        deleted.push(key);
      },
    } as unknown as DocumentStorageProvider;
    const service = new ProductImportsService(
      prisma,
      storage,
      {} as ProductImportValidationService,
    );

    const result = await service.cancel(user, 'import-id');

    assert.equal(result.status, ProductImportStatus.CANCELLED);
    assert.equal(
      cancelledRows[0]?.data &&
        (cancelledRows[0].data as { status: string }).status,
      ProductImportItemStatus.CANCELLED,
    );
    assert.deepEqual(deleted, [
      'tenant/import/products.csv',
      'tenant/import/images.zip',
    ]);
  });

  it('stages files and atomically creates the job, items, and outbox event', async () => {
    const storedKeys: string[] = [];
    const jobCreates: Array<Record<string, unknown>> = [];
    const eventCreates: Array<Record<string, unknown>> = [];
    const storage = {
      putObject: async (key: string) => {
        storedKeys.push(key);
      },
      deleteObject: async () => {},
    } as unknown as DocumentStorageProvider;
    const validation = {
      validateDetailed: async () => parsedImport,
    } as unknown as ProductImportValidationService;
    const prisma = {
      $transaction: async (
        operation: (tx: {
          productImportJob: { create: (args: unknown) => Promise<void> };
          outboxEvent: { create: (args: unknown) => Promise<void> };
        }) => Promise<void>,
      ) =>
        operation({
          productImportJob: {
            create: async (args) => {
              jobCreates.push(args as Record<string, unknown>);
            },
          },
          outboxEvent: {
            create: async (args) => {
              eventCreates.push(args as Record<string, unknown>);
            },
          },
        }),
    } as unknown as PrismaService;
    const service = new ProductImportsService(prisma, storage, validation);

    const result = await service.upload(user, files);

    assert.equal(result.status, ProductImportStatus.QUEUED);
    assert.equal(result.totalItems, 1);
    assert.equal(storedKeys.length, 2);
    assert.equal(jobCreates.length, 1);
    assert.equal(eventCreates.length, 1);
    const job = jobCreates[0] as {
      data: {
        tenantId: string;
        createdById: string;
        items: { create: Array<{ sku: string; rowData: { sku: string } }> };
      };
    };
    assert.equal(job.data.tenantId, user.tenantId);
    assert.equal(job.data.createdById, user.userId);
    assert.equal(job.data.items.create[0].sku, 'BAG001');
    assert.equal(job.data.items.create[0].rowData.sku, 'BAG001');
    assert.match(
      storedKeys[0],
      new RegExp(`^${user.tenantId}/product-imports/`),
    );
  });

  it('cleans up already-staged files when job creation fails', async () => {
    const storedKeys: string[] = [];
    const deletedKeys: string[] = [];
    const storage = {
      putObject: async (key: string) => {
        storedKeys.push(key);
      },
      deleteObject: async (key: string) => {
        deletedKeys.push(key);
      },
    } as unknown as DocumentStorageProvider;
    const validation = {
      validateDetailed: async () => parsedImport,
    } as unknown as ProductImportValidationService;
    const prisma = {
      $transaction: async () => {
        throw new Error('database unavailable');
      },
    } as unknown as PrismaService;
    const service = new ProductImportsService(prisma, storage, validation);

    await assert.rejects(service.upload(user, files), /database unavailable/);
    assert.equal(storedKeys.length, 2);
    assert.deepEqual(deletedKeys, storedKeys);
  });

  it('does not stage or create a job for invalid import files', async () => {
    let staged = false;
    let transactionStarted = false;
    const storage = {
      putObject: async () => {
        staged = true;
      },
      deleteObject: async () => {},
    } as unknown as DocumentStorageProvider;
    const validation = {
      validateDetailed: async () => ({
        ...parsedImport,
        result: {
          ...parsedImport.result,
          valid: false,
          invalidRows: 1,
          validRows: 0,
          errors: [{ row: 2, message: 'Invalid price.' }],
        },
      }),
    } as unknown as ProductImportValidationService;
    const prisma = {
      $transaction: async () => {
        transactionStarted = true;
      },
    } as unknown as PrismaService;
    const service = new ProductImportsService(prisma, storage, validation);

    await assert.rejects(service.upload(user, files), {
      message: 'Product import files contain validation errors.',
    });
    assert.equal(staged, false);
    assert.equal(transactionStarted, false);
  });
});
