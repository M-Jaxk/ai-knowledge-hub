import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PlatformRole, ProductStatus, TenantRole } from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CreateProductDto } from './dto/create-product.dto';
import { ListProductsDto } from './dto/list-products.dto';
import { ProductsService } from './products.service';
import type { DocumentStorageProvider } from '../../integrations/storage/storage-provider';
import type { ImageEmbeddingService } from '../../integrations/embeddings/image-embedding.service';
import { SearchProductsDto } from './dto/search-products.dto';

const storage = {} as DocumentStorageProvider;
const embeddings = {} as ImageEmbeddingService;

const admin: AuthenticatedUser = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'admin@example.com',
  name: 'Catalog Admin',
  platformRole: PlatformRole.USER,
  tenantId: '22222222-2222-4222-8222-222222222222',
  role: TenantRole.TENANT_ADMIN,
};

describe('ProductsService', () => {
  it('creates tenant-owned products with multiple images and one default primary', async () => {
    let createInput: Record<string, unknown> | undefined;
    const tx = {
      product: {
        create: async (input: Record<string, unknown>) => {
          createInput = input;
          return { id: 'product-id', ...input };
        },
      },
    };
    const prisma = {
      $transaction: async (operation: (value: typeof tx) => Promise<unknown>) =>
        operation(tx),
    } as unknown as PrismaService;
    const service = new ProductsService(prisma, storage, embeddings);
    const input: CreateProductDto = {
      sku: ' BAG001 ',
      name: ' Leather Bag ',
      description: ' A durable bag. ',
      category: ' Bags ',
      price: '59.99',
      currency: 'usd',
      images: [
        { imageUrl: 'https://cdn.example.com/bag-front.jpg' },
        { imageUrl: 'https://cdn.example.com/bag-side.jpg' },
      ],
    };

    await service.create(admin, input);

    assert.ok(createInput);
    assert.equal(
      createInput.data && (createInput.data as { tenantId: string }).tenantId,
      admin.tenantId,
    );
    assert.equal((createInput.data as { sku: string }).sku, 'BAG001');
    assert.equal((createInput.data as { currency: string }).currency, 'USD');
    const images = (
      createInput.data as { images: { create: Array<{ isPrimary: boolean }> } }
    ).images.create;
    assert.deepEqual(
      images.map((image) => image.isPrimary),
      [true, false],
    );
  });

  it('scopes product listing and pagination to the authenticated tenant', async () => {
    let findManyArgs: Record<string, unknown> | undefined;
    const prisma = {
      product: {
        findMany: async (args: Record<string, unknown>) => {
          findManyArgs = args;
          return [{ id: 'tenant-product' }];
        },
        count: async () => 1,
      },
      $transaction: async (operations: Promise<unknown>[]) =>
        Promise.all(operations),
    } as unknown as PrismaService;
    const service = new ProductsService(prisma, storage, embeddings);
    const query: ListProductsDto = Object.assign(new ListProductsDto(), {
      page: 2,
      limit: 10,
      status: ProductStatus.ACTIVE,
      search: 'leather',
    });

    const result = await service.list(admin, query);

    const where = findManyArgs?.where as {
      tenantId: string;
      status: ProductStatus;
      OR: unknown[];
    };
    assert.equal(where.tenantId, admin.tenantId);
    assert.equal(where.status, ProductStatus.ACTIVE);
    assert.equal(where.OR.length, 3);
    assert.equal(findManyArgs?.skip, 10);
    assert.equal(result.total, 1);
  });

  it('does not allow non-admin members to create products', async () => {
    let writeAttempted = false;
    const prisma = {
      $transaction: async () => {
        writeAttempted = true;
      },
    } as unknown as PrismaService;
    const service = new ProductsService(prisma, storage, embeddings);

    await assert.rejects(
      service.create(
        { ...admin, role: TenantRole.MANAGER },
        {
          sku: 'BAG001',
          name: 'Leather Bag',
          description: 'A durable bag.',
          category: 'Bags',
          price: '59.99',
          currency: 'USD',
        },
      ),
      /Only organization administrators/,
    );
    assert.equal(writeAttempted, false);
  });

  it('searches and groups product images with tenant, model, and filter scope', async () => {
    const rawSql: string[] = [];
    let searchQuery = '';
    let queryCount = 0;
    const queryValues: unknown[][] = [];
    const prisma = {
      $queryRaw: async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        assert.ok(values.length > 0);
        rawSql.push(strings.join(''));
        queryValues.push(values);
        queryCount += 1;
        if (queryCount === 1) return [{ total_count: 1n }];
        return [
          {
            id: 'product-id',
            sku: 'BAG001',
            name: 'Leather Bag',
            description: 'Durable handbag',
            category: 'Bags',
            price: '59.99',
            currency: 'USD',
            image_id: 'image-id',
            image_caption: 'Black leather bag',
            similarity: 0.91,
            total_count: 1n,
          },
        ];
      },
    } as unknown as PrismaService;
    const imageEmbeddings = {
      getModelConfig: () => ({
        model: 'embeddinggemma-2',
        dimensions: 768,
        configVersion: 1,
      }),
      generateTextQueryEmbedding: async (query: string) => {
        searchQuery = query;
        return Array(768).fill(0.1);
      },
    } as unknown as ImageEmbeddingService;
    const service = new ProductsService(prisma, storage, imageEmbeddings);
    const query = Object.assign(new SearchProductsDto(), {
      query: 'black leather handbag',
      category: 'Bags',
      minPrice: '20',
      maxPrice: '100',
      page: 1,
      limit: 10,
    });

    const result = await service.searchVisual(admin, query);

    assert.equal(searchQuery, 'black leather handbag');
    assert.equal(result.total, 1);
    assert.equal(result.items[0]?.matchingImageId, 'image-id');
    assert.equal(result.items[0]?.similarity, 0.91);
    assert.equal(queryCount, 2);
    const sql = `${rawSql.join('\n')}\n${JSON.stringify(queryValues)}`;
    assert.match(sql ?? '', /product_embeddings/);
    assert.match(sql ?? '', /ROW_NUMBER\(\) OVER/);
    assert.match(sql ?? '', /COUNT\(\*\) OVER/);
    assert.match(sql, /product\.status IN \('DRAFT', 'ACTIVE'\)/);
    assert.match(sql, /embedding\.model_name = /);
    assert.match(sql, /product\.category ILIKE /);
  });

  it('rejects reversed price ranges before generating query embeddings', async () => {
    let embedded = false;
    const service = new ProductsService({} as PrismaService, storage, {
      getModelConfig: () => ({
        model: 'embeddinggemma-2',
        dimensions: 768,
        configVersion: 1,
      }),
      generateTextQueryEmbedding: async () => {
        embedded = true;
        return [];
      },
    } as unknown as ImageEmbeddingService);

    await assert.rejects(
      service.searchVisual(
        admin,
        Object.assign(new SearchProductsDto(), {
          query: 'bag',
          minPrice: '100',
          maxPrice: '10',
        }),
      ),
      /Minimum price cannot exceed maximum price/,
    );
    assert.equal(embedded, false);
  });

  it('uses image vectors for uploaded-image queries without sending data to text search', async () => {
    let imageEmbeddingCalls = 0;
    let textEmbeddingCalls = 0;
    const prisma = {
      $queryRaw: async () => [{ total_count: 0n }],
    } as unknown as PrismaService;
    const imageEmbeddings = {
      getModelConfig: () => ({
        model: 'embeddinggemma-2',
        dimensions: 768,
        configVersion: 1,
      }),
      generateImageEmbedding: async (image: Buffer) => {
        imageEmbeddingCalls += 1;
        assert.ok(image.length > 0);
        return Array(768).fill(0.1);
      },
      generateTextQueryEmbedding: async () => {
        textEmbeddingCalls += 1;
        return Array(768).fill(0.1);
      },
    } as unknown as ImageEmbeddingService;
    const service = new ProductsService(prisma, storage, imageEmbeddings);
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT7sAAAAASUVORK5CYII=',
      'base64',
    );

    await service.searchVisual(admin, new SearchProductsDto(), {
      buffer: image,
      size: image.length,
      originalname: 'query.png',
      mimetype: 'image/png',
    });

    assert.equal(imageEmbeddingCalls, 1);
    assert.equal(textEmbeddingCalls, 0);
  });

  it('downloads only private product images belonging to the active tenant', async () => {
    let imageFilter: unknown;
    const prisma = {
      productImage: {
        findFirst: async ({ where }: { where: unknown }) => {
          imageFilter = where;
          return {
            storageKey: `${admin.tenantId}/products/product/image.png`,
            sourceFilename: 'image.png',
            mimeType: 'image/png',
          };
        },
      },
    } as unknown as PrismaService;
    const privateStorage = {
      getObject: async () => Buffer.from('image bytes'),
    } as unknown as DocumentStorageProvider;
    const service = new ProductsService(prisma, privateStorage, embeddings);

    const result = await service.downloadImage(admin, 'product-id', 'image-id');

    assert.deepEqual(result.content, Buffer.from('image bytes'));
    assert.deepEqual(imageFilter, {
      id: 'image-id',
      tenantId: admin.tenantId,
      productId: 'product-id',
      product: {
        is: {
          tenantId: admin.tenantId,
          status: { not: ProductStatus.ARCHIVED },
        },
      },
    });
  });
});
