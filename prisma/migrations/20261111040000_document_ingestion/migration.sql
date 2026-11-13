CREATE TABLE "document_chunks" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "document_version" INTEGER NOT NULL,
  "chunk_index" INTEGER NOT NULL,
  "content" TEXT NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_chunks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "document_chunks_tenant_id_document_id_document_version_chunk_index_key"
  ON "document_chunks"("tenant_id", "document_id", "document_version", "chunk_index");
CREATE INDEX "document_chunks_tenant_id_document_id_document_version_idx"
  ON "document_chunks"("tenant_id", "document_id", "document_version");

ALTER TABLE "document_chunks" ADD CONSTRAINT "document_chunks_tenant_id_document_id_fkey"
  FOREIGN KEY ("tenant_id", "document_id") REFERENCES "documents"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
