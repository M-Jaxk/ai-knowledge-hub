CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');
CREATE TYPE "ProductImageStatus" AS ENUM (
  'PENDING_PROCESSING',
  'PROCESSING',
  'COMPLETED',
  'FAILED'
);
CREATE TYPE "ProductEmbeddingType" AS ENUM ('TEXT', 'IMAGE');

CREATE TABLE "products" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "sku" VARCHAR(100) NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "description" TEXT NOT NULL,
  "category" VARCHAR(120) NOT NULL,
  "price" DECIMAL(12,2) NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "attributes" JSONB NOT NULL DEFAULT '{}',
  "status" "ProductStatus" NOT NULL DEFAULT 'DRAFT',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "products_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "products_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "products_price_positive_check" CHECK ("price" > 0)
);

CREATE UNIQUE INDEX "products_tenant_id_id_key"
  ON "products"("tenant_id", "id");

CREATE TABLE "product_images" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "image_url" TEXT NOT NULL,
  "caption" TEXT,
  "is_primary" BOOLEAN NOT NULL DEFAULT false,
  "status" "ProductImageStatus" NOT NULL DEFAULT 'PENDING_PROCESSING',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "product_images_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "product_images_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "product_images_tenant_id_product_id_fkey"
    FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "products"("tenant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "product_images_tenant_id_id_key"
  ON "product_images"("tenant_id", "id");

CREATE TABLE "product_embeddings" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "product_image_id" UUID,
  "embedding_type" "ProductEmbeddingType" NOT NULL,
  "embedding" vector(768) NOT NULL,
  "model_name" VARCHAR(100) NOT NULL,
  "model_version" VARCHAR(100) NOT NULL,
  "dimensions" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "product_embeddings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "product_embeddings_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "product_embeddings_tenant_id_product_id_fkey"
    FOREIGN KEY ("tenant_id", "product_id")
    REFERENCES "products"("tenant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "product_embeddings_tenant_id_product_image_id_fkey"
    FOREIGN KEY ("tenant_id", "product_image_id")
    REFERENCES "product_images"("tenant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "product_embeddings_type_image_check"
    CHECK (
      ("embedding_type" = 'TEXT' AND "product_image_id" IS NULL)
      OR ("embedding_type" = 'IMAGE' AND "product_image_id" IS NOT NULL)
    ),
  CONSTRAINT "product_embeddings_dimensions_check" CHECK ("dimensions" = 768)
);

CREATE UNIQUE INDEX "products_tenant_id_sku_key"
  ON "products"("tenant_id", "sku");
CREATE INDEX "products_tenant_id_status_created_at_idx"
  ON "products"("tenant_id", "status", "created_at");
CREATE INDEX "products_tenant_id_category_status_idx"
  ON "products"("tenant_id", "category", "status");

CREATE INDEX "product_images_tenant_id_product_id_is_primary_idx"
  ON "product_images"("tenant_id", "product_id", "is_primary");

CREATE INDEX "product_embeddings_tenant_id_product_id_embedding_type_idx"
  ON "product_embeddings"("tenant_id", "product_id", "embedding_type");
CREATE INDEX "product_embeddings_tenant_id_model_name_model_version_idx"
  ON "product_embeddings"("tenant_id", "model_name", "model_version");
CREATE INDEX "product_embeddings_embedding_hnsw_idx"
  ON "product_embeddings" USING hnsw ("embedding" vector_cosine_ops);
