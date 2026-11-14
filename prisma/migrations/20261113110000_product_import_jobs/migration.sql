CREATE TYPE "ProductImportStatus" AS ENUM (
  'UPLOADED',
  'VALIDATING',
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'FAILED',
  'CANCELLED'
);
CREATE TYPE "ProductImportItemStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'FAILED'
);

CREATE TABLE "product_import_jobs" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "created_by" UUID NOT NULL,
  "status" "ProductImportStatus" NOT NULL DEFAULT 'UPLOADED',
  "csv_filename" VARCHAR(255) NOT NULL,
  "zip_filename" VARCHAR(255) NOT NULL,
  "csv_storage_key" VARCHAR(512) NOT NULL,
  "zip_storage_key" VARCHAR(512) NOT NULL,
  "total_items" INTEGER NOT NULL DEFAULT 0,
  "processed_items" INTEGER NOT NULL DEFAULT 0,
  "failed_items" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "started_at" TIMESTAMPTZ(6),
  "completed_at" TIMESTAMPTZ(6),
  CONSTRAINT "product_import_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "product_import_jobs_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "product_import_jobs_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "product_import_jobs_counts_check"
    CHECK (
      "total_items" >= 0
      AND "processed_items" >= 0
      AND "failed_items" >= 0
      AND "processed_items" + "failed_items" <= "total_items"
    )
);

CREATE UNIQUE INDEX "product_import_jobs_tenant_id_id_key"
  ON "product_import_jobs"("tenant_id", "id");

CREATE TABLE "product_import_items" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "import_job_id" UUID NOT NULL,
  "row_number" INTEGER NOT NULL,
  "sku" VARCHAR(100) NOT NULL,
  "row_data" JSONB NOT NULL,
  "product_id" UUID,
  "status" "ProductImportItemStatus" NOT NULL DEFAULT 'PENDING',
  "error_message" TEXT,
  "retry_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "product_import_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "product_import_items_job_fkey"
    FOREIGN KEY ("tenant_id", "import_job_id")
    REFERENCES "product_import_jobs"("tenant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "product_import_items_product_fkey"
    FOREIGN KEY ("product_id")
    REFERENCES "products"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "product_import_items_row_positive_check"
    CHECK ("row_number" >= 2),
  CONSTRAINT "product_import_items_retry_nonnegative_check"
    CHECK ("retry_count" >= 0)
);

CREATE INDEX "product_import_jobs_tenant_id_status_created_at_idx"
  ON "product_import_jobs"("tenant_id", "status", "created_at");
CREATE UNIQUE INDEX "product_import_items_tenant_job_row_key"
  ON "product_import_items"("tenant_id", "import_job_id", "row_number");
CREATE INDEX "product_import_items_tenant_job_status_row_idx"
  ON "product_import_items"("tenant_id", "import_job_id", "status", "row_number");

CREATE INDEX "outbox_events_product_import_idx"
  ON "outbox_events"("published_at", "created_at")
  WHERE "event_type" = 'product.import.requested';
