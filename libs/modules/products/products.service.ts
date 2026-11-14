import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import {
  PlatformRole,
  Prisma,
  ProductStatus,
  TenantRole,
} from '@prisma/client';
import { imageSize } from 'image-size';
import { PrismaService } from '../../database/prisma.service';
import { ImageEmbeddingService } from '../../integrations/embeddings/image-embedding.service';
import { toSqlVectorLiteral } from '../../integrations/embeddings/embedding.validation';
import {
  DOCUMENT_STORAGE,
  type DocumentStorageProvider,
} from '../../integrations/storage/storage-provider';
import { AuthenticatedUser } from '../auth/auth.types';
import { CreateProductDto } from './dto/create-product.dto';
import { ListProductsDto } from './dto/list-products.dto';
import { ProductImageInputDto } from './dto/product-image-input.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { SearchProductsDto } from './dto/search-products.dto';
import {
  MemoryImageFile,
  validateImageFile,
} from '../images/image-file.validation';

const PRODUCT_INCLUDE = {
  images: {
    orderBy: [{ isPrimary: 'desc' as const }, { createdAt: 'asc' as const }],
    select: {
      id: true,
      imageUrl: true,
      caption: true,
      isPrimary: true,
      status: true,
      createdAt: true,
    },
  },
};
const MAX_SEARCH_IMAGE_PIXELS = 40_000_000;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCUMENT_STORAGE)
    private readonly storage: DocumentStorageProvider,
    private readonly imageEmbeddings: ImageEmbeddingService,
  ) {}

  async create(user: AuthenticatedUser, input: CreateProductDto) {
    const tenantId = this.requireTenant(user);
    this.assertCanManage(user);
    try {
      return await this.prisma.$transaction(async (tx) =>
        this.createForImport(tx, tenantId, input),
      );
    } catch (error) {
      this.rethrowKnownError(error);
    }
  }

  async createForImport(
    tx: Prisma.TransactionClient,
    tenantId: string,
    input: CreateProductDto,
  ) {
    const images = this.prepareImages(input.images);
    return tx.product.create({
      data: {
        tenantId,
        sku: input.sku.trim(),
        name: input.name.trim(),
        description: input.description.trim(),
        category: input.category.trim(),
        price: this.parsePrice(input.price),
        currency: input.currency.toUpperCase(),
        attributes: this.toJsonInput(input.attributes ?? {}),
        status: input.status ?? ProductStatus.DRAFT,
        images: { create: images },
      },
      include: PRODUCT_INCLUDE,
    });
  }

  async list(user: AuthenticatedUser, query: ListProductsDto) {
    const tenantId = this.requireTenant(user);
    const search = query.search?.trim();
    const where: Prisma.ProductWhereInput = {
      tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.category
        ? { category: { equals: query.category.trim(), mode: 'insensitive' } }
        : {}),
      ...(search
        ? {
            OR: [
              { sku: { contains: search, mode: 'insensitive' } },
              { name: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        include: PRODUCT_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.product.count({ where }),
    ]);
    return { items, page: query.page, limit: query.limit, total };
  }

  async get(user: AuthenticatedUser, id: string) {
    const tenantId = this.requireTenant(user);
    const product = await this.prisma.product.findFirst({
      where: { id, tenantId },
      include: PRODUCT_INCLUDE,
    });
    if (!product) throw new NotFoundException('Product not found.');
    return product;
  }

  async searchVisual(
    user: AuthenticatedUser,
    query: SearchProductsDto,
    file?: MemoryImageFile,
  ) {
    const tenantId = this.requireTenant(user);
    if (query.minPrice && query.maxPrice) {
      if (new Prisma.Decimal(query.minPrice).gt(query.maxPrice)) {
        throw new BadRequestException(
          'Minimum price cannot exceed maximum price.',
        );
      }
    }

    let vector: number[];
    if (file) {
      validateImageFile(file);
      if (file.size !== file.buffer.length) {
        throw new BadRequestException('The search image upload is invalid.');
      }
      let dimensions: ReturnType<typeof imageSize>;
      try {
        dimensions = imageSize(file.buffer);
      } catch {
        throw new BadRequestException('The search image is malformed.');
      }
      if (
        !dimensions.width ||
        !dimensions.height ||
        dimensions.width * dimensions.height > MAX_SEARCH_IMAGE_PIXELS
      ) {
        throw new BadRequestException(
          'The search image dimensions are unsupported.',
        );
      }
      vector = await this.imageEmbeddings.generateImageEmbedding(file.buffer);
    } else {
      const searchQuery = query.query?.trim();
      if (!searchQuery) {
        throw new BadRequestException(
          'Provide a text query or upload a search image.',
        );
      }
      vector =
        await this.imageEmbeddings.generateTextQueryEmbedding(searchQuery);
    }

    const model = this.imageEmbeddings.getModelConfig();
    const vectorSql = Prisma.raw(`'${toSqlVectorLiteral(vector)}'::vector`);
    const categoryFilter = query.category?.trim();
    const filters = [
      Prisma.sql`product.tenant_id = ${tenantId}::uuid`,
      Prisma.sql`product.status IN ('DRAFT', 'ACTIVE')`,
      Prisma.sql`image.embedding_status = 'COMPLETED'`,
      Prisma.sql`embedding.tenant_id = ${tenantId}::uuid`,
      Prisma.sql`embedding.embedding_type = 'IMAGE'`,
      Prisma.sql`embedding.model_name = ${model.model}`,
      Prisma.sql`embedding.config_version = ${model.configVersion}`,
      Prisma.sql`embedding.dimensions = ${model.dimensions}`,
      ...(categoryFilter
        ? [Prisma.sql`product.category ILIKE ${categoryFilter}`]
        : []),
      ...(query.minPrice
        ? [Prisma.sql`product.price >= ${new Prisma.Decimal(query.minPrice)}`]
        : []),
      ...(query.maxPrice
        ? [Prisma.sql`product.price <= ${new Prisma.Decimal(query.maxPrice)}`]
        : []),
    ];
    const offset = (query.page - 1) * query.limit;
    const [count] = await this.prisma.$queryRaw<Array<{ total_count: bigint }>>`
      SELECT COUNT(DISTINCT product.id)::bigint AS total_count
      FROM product_embeddings AS embedding
      INNER JOIN products AS product
        ON product.tenant_id = embedding.tenant_id
       AND product.id = embedding.product_id
      INNER JOIN product_images AS image
        ON image.tenant_id = embedding.tenant_id
       AND image.id = embedding.product_image_id
      WHERE ${Prisma.join(filters, ' AND ')}
    `;
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        sku: string;
        name: string;
        description: string;
        category: string;
        price: string;
        currency: string;
        image_id: string;
        image_caption: string | null;
        similarity: number;
        total_count: bigint;
      }>
    >`
      WITH ranked_images AS (
        SELECT
          product.id AS product_id,
          embedding.product_image_id AS image_id,
          image.caption AS image_caption,
          ROW_NUMBER() OVER (
            PARTITION BY product.id
            ORDER BY embedding.embedding <=> ${vectorSql}
          ) AS image_rank,
          (1 - (embedding.embedding <=> ${vectorSql}))::float8 AS similarity
        FROM product_embeddings AS embedding
        INNER JOIN products AS product
          ON product.tenant_id = embedding.tenant_id
         AND product.id = embedding.product_id
        INNER JOIN product_images AS image
          ON image.tenant_id = embedding.tenant_id
         AND image.id = embedding.product_image_id
        WHERE ${Prisma.join(filters, ' AND ')}
      ),
      best_matches AS (
        SELECT product_id, image_id, image_caption, similarity
        FROM ranked_images
        WHERE image_rank = 1
      )
      SELECT
        product.id,
        product.sku,
        product.name,
        product.description,
        product.category,
        product.price::text,
        product.currency,
        image.id AS image_id,
        best.image_caption,
        best.similarity,
        COUNT(*) OVER() AS total_count
      FROM best_matches AS best
      INNER JOIN products AS product
        ON product.id = best.product_id
       AND product.tenant_id = ${tenantId}::uuid
      INNER JOIN product_images AS image
        ON image.id = best.image_id
       AND image.tenant_id = ${tenantId}::uuid
      ORDER BY best.similarity DESC, product.created_at DESC, product.id
      LIMIT ${query.limit}
      OFFSET ${offset}
    `;

    return {
      items: rows.map((row) => ({
        id: row.id,
        sku: row.sku,
        name: row.name,
        description: row.description,
        category: row.category,
        price: row.price,
        currency: row.currency,
        matchingImageId: row.image_id,
        caption: row.image_caption,
        similarity: row.similarity,
      })),
      page: query.page,
      limit: query.limit,
      total: Number(count?.total_count ?? 0),
    };
  }

  async downloadImage(
    user: AuthenticatedUser,
    productId: string,
    imageId: string,
  ) {
    const tenantId = this.requireTenant(user);
    const image = await this.prisma.productImage.findFirst({
      where: {
        id: imageId,
        tenantId,
        productId,
        product: {
          is: { tenantId, status: { not: ProductStatus.ARCHIVED } },
        },
      },
      select: {
        storageKey: true,
        sourceFilename: true,
        mimeType: true,
      },
    });
    if (!image?.storageKey) {
      throw new NotFoundException('Product image not found.');
    }
    return {
      filename: image.sourceFilename ?? 'product-image',
      mimeType: image.mimeType ?? 'application/octet-stream',
      content: await this.storage.getObject(image.storageKey),
    };
  }

  async update(user: AuthenticatedUser, id: string, input: UpdateProductDto) {
    const tenantId = this.requireTenant(user);
    this.assertCanManage(user);
    if (Object.keys(input).length === 0) {
      throw new BadRequestException('At least one product field is required.');
    }
    const images =
      input.images === undefined ? undefined : this.prepareImages(input.images);
    const data: Prisma.ProductUpdateInput = {
      ...(input.sku === undefined ? {} : { sku: input.sku.trim() }),
      ...(input.name === undefined ? {} : { name: input.name.trim() }),
      ...(input.description === undefined
        ? {}
        : { description: input.description.trim() }),
      ...(input.category === undefined
        ? {}
        : { category: input.category.trim() }),
      ...(input.price === undefined
        ? {}
        : { price: this.parsePrice(input.price) }),
      ...(input.currency === undefined
        ? {}
        : { currency: input.currency.toUpperCase() }),
      ...(input.attributes === undefined
        ? {}
        : { attributes: this.toJsonInput(input.attributes) }),
      ...(input.status === undefined ? {} : { status: input.status }),
    };

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.product.findFirst({
          where: { id, tenantId },
          select: { id: true },
        });
        if (!existing) throw new NotFoundException('Product not found.');
        if (images !== undefined) {
          await tx.productImage.deleteMany({
            where: { tenantId, productId: id },
          });
        }
        return tx.product.update({
          where: { id },
          data: {
            ...data,
            ...(images === undefined ? {} : { images: { create: images } }),
          },
          include: PRODUCT_INCLUDE,
        });
      });
    } catch (error) {
      this.rethrowKnownError(error);
    }
  }

  async delete(user: AuthenticatedUser, id: string) {
    const tenantId = this.requireTenant(user);
    this.assertCanManage(user);
    const result = await this.prisma.product.deleteMany({
      where: { id, tenantId },
    });
    if (result.count !== 1) throw new NotFoundException('Product not found.');
    return { success: true };
  }

  private requireTenant(user: AuthenticatedUser): string {
    if (!user.tenantId) {
      throw new ForbiddenException(
        'Select an active organization to access products.',
      );
    }
    return user.tenantId;
  }

  private assertCanManage(user: AuthenticatedUser): void {
    if (
      user.platformRole !== PlatformRole.SUPER_ADMIN &&
      user.role !== TenantRole.TENANT_ADMIN
    ) {
      throw new ForbiddenException(
        'Only organization administrators can manage products.',
      );
    }
  }

  private prepareImages(
    images: ProductImageInputDto[] | undefined,
  ): Array<{ imageUrl: string; isPrimary: boolean }> {
    if (!images?.length) return [];
    if (images.filter((image) => image.isPrimary).length > 1) {
      throw new BadRequestException(
        'A product can have only one primary image.',
      );
    }
    return images.map((image, index) => ({
      imageUrl: image.imageUrl.trim(),
      isPrimary: image.isPrimary ?? index === 0,
    }));
  }

  private parsePrice(value: string): Prisma.Decimal {
    const price = new Prisma.Decimal(value);
    if (!price.isFinite() || price.lte(0)) {
      throw new BadRequestException('Product price must be greater than zero.');
    }
    return price;
  }

  private toJsonInput(value: Record<string, unknown>): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private rethrowKnownError(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(
        'A product with this SKU already exists in the organization.',
      );
    }
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2025'
    ) {
      throw new NotFoundException('Product not found.');
    }
    throw error;
  }
}
