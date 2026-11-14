CREATE TYPE "ProductAiStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'FAILED'
);

ALTER TYPE "ProductImportItemStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

ALTER TABLE "product_images"
  ADD COLUMN "storage_key" VARCHAR(512),
  ADD COLUMN "source_filename" VARCHAR(255),
  ADD COLUMN "mime_type" VARCHAR(100),
  ADD COLUMN "caption_status" "ProductAiStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "caption_error" TEXT,
  ADD COLUMN "embedding_status" "ProductAiStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "embedding_error" TEXT;

ALTER TABLE "product_embeddings"
  ADD COLUMN "config_version" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "product_import_items"
  ADD COLUMN "text_embedding_status" "ProductAiStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "text_embedding_error" TEXT,
  ADD COLUMN "retry_after" TIMESTAMPTZ(6);

CREATE UNIQUE INDEX "product_images_tenant_product_source_filename_key"
  ON "product_images"("tenant_id", "product_id", "source_filename");
CREATE UNIQUE INDEX "product_images_tenant_storage_key_key"
  ON "product_images"("tenant_id", "storage_key")
  WHERE "storage_key" IS NOT NULL;
CREATE UNIQUE INDEX "product_embeddings_text_unique"
  ON "product_embeddings"("tenant_id", "product_id")
  WHERE "embedding_type" = 'TEXT';
CREATE UNIQUE INDEX "product_embeddings_image_unique"
  ON "product_embeddings"("tenant_id", "product_image_id")
  WHERE "embedding_type" = 'IMAGE';
