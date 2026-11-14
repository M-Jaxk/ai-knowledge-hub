CREATE TYPE "ImageAssetStatus" AS ENUM (
  'PENDING_PROCESSING',
  'PROCESSING',
  'COMPLETED',
  'FAILED'
);

CREATE TABLE "image_assets" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "uploaded_by_id" UUID NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "original_filename" VARCHAR(255) NOT NULL,
  "storage_key" VARCHAR(512) NOT NULL,
  "mime_type" VARCHAR(127) NOT NULL,
  "file_size" BIGINT NOT NULL,
  "checksum" CHAR(64) NOT NULL,
  "status" "ImageAssetStatus" NOT NULL DEFAULT 'PENDING_PROCESSING',
  "caption" TEXT,
  "error_message" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "image_assets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "image_assets_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "image_assets_uploaded_by_id_fkey"
    FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "image_assets_tenant_id_id_key" ON "image_assets"("tenant_id", "id");

CREATE TABLE "image_search_vectors" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "image_id" UUID NOT NULL,
  "caption" TEXT NOT NULL,
  "embedding" vector(768) NOT NULL,
  "embedding_model" VARCHAR(100) NOT NULL,
  "embedding_dimensions" INTEGER NOT NULL,
  "embedding_config_version" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "image_search_vectors_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "image_search_vectors_tenant_id_image_id_fkey"
    FOREIGN KEY ("tenant_id", "image_id")
    REFERENCES "image_assets"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "image_assets_storage_key_key" ON "image_assets"("storage_key");
CREATE UNIQUE INDEX "image_assets_tenant_id_checksum_key" ON "image_assets"("tenant_id", "checksum");
CREATE INDEX "image_assets_tenant_id_status_created_at_idx"
  ON "image_assets"("tenant_id", "status", "created_at");
CREATE UNIQUE INDEX "image_search_vectors_tenant_id_image_id_key"
  ON "image_search_vectors"("tenant_id", "image_id");
CREATE INDEX "image_search_vectors_tenant_model_version_idx"
  ON "image_search_vectors"("tenant_id", "embedding_model", "embedding_config_version");
CREATE INDEX "image_search_vectors_embedding_hnsw_idx"
  ON "image_search_vectors" USING hnsw ("embedding" vector_cosine_ops);
