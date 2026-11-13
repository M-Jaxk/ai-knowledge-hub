CREATE TYPE "DocumentStatus" AS ENUM (
  'PENDING_PROCESSING',
  'PROCESSING',
  'COMPLETED',
  'FAILED'
);

CREATE TYPE "DocumentPermissionPrincipalType" AS ENUM ('USER', 'ROLE');
CREATE TYPE "DocumentPermissionLevel" AS ENUM ('READ', 'MANAGE');

CREATE TABLE "documents" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "uploaded_by_id" UUID NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "original_filename" VARCHAR(255) NOT NULL,
  "storage_key" VARCHAR(512) NOT NULL,
  "mime_type" VARCHAR(127) NOT NULL,
  "file_size" BIGINT NOT NULL,
  "checksum" CHAR(64) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "status" "DocumentStatus" NOT NULL DEFAULT 'PENDING_PROCESSING',
  "error_message" TEXT,
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "document_permissions" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "principal_type" "DocumentPermissionPrincipalType" NOT NULL,
  "principal_id" VARCHAR(120) NOT NULL,
  "permission" "DocumentPermissionLevel" NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_permissions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "outbox_events" (
  "id" UUID NOT NULL,
  "event_type" VARCHAR(100) NOT NULL,
  "aggregate_type" VARCHAR(100) NOT NULL,
  "aggregate_id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "payload" JSONB NOT NULL,
  "occurred_at" TIMESTAMPTZ(6) NOT NULL,
  "published_at" TIMESTAMPTZ(6),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "documents_storage_key_key" ON "documents"("storage_key");
CREATE UNIQUE INDEX "documents_tenant_id_id_key" ON "documents"("tenant_id", "id");
CREATE UNIQUE INDEX "documents_tenant_id_checksum_key" ON "documents"("tenant_id", "checksum");
CREATE INDEX "documents_tenant_id_deleted_at_created_at_idx" ON "documents"("tenant_id", "deleted_at", "created_at");
CREATE INDEX "documents_tenant_id_status_idx" ON "documents"("tenant_id", "status");

CREATE UNIQUE INDEX "document_permissions_tenant_id_document_id_principal_type_principal_id_permission_key"
  ON "document_permissions"("tenant_id", "document_id", "principal_type", "principal_id", "permission");
CREATE INDEX "document_permissions_tenant_id_principal_type_principal_id_idx"
  ON "document_permissions"("tenant_id", "principal_type", "principal_id");

CREATE INDEX "outbox_events_published_at_created_at_idx" ON "outbox_events"("published_at", "created_at");
CREATE INDEX "outbox_events_tenant_id_aggregate_id_idx" ON "outbox_events"("tenant_id", "aggregate_id");

ALTER TABLE "documents" ADD CONSTRAINT "documents_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_id_fkey"
  FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "document_permissions" ADD CONSTRAINT "document_permissions_tenant_id_document_id_fkey"
  FOREIGN KEY ("tenant_id", "document_id") REFERENCES "documents"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
