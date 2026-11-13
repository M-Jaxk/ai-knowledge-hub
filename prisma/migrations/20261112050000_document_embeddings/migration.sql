-- Drop previously ingested text-only chunks so they can be reprocessed with embeddings.
DELETE FROM "document_chunks";

UPDATE "documents"
SET
  "status" = 'PENDING_PROCESSING',
  "error_message" = NULL,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "deleted_at" IS NULL
  AND "status" IN ('COMPLETED', 'FAILED', 'PROCESSING');

INSERT INTO "outbox_events" (
  "id",
  "event_type",
  "aggregate_type",
  "aggregate_id",
  "tenant_id",
  "payload",
  "occurred_at",
  "published_at",
  "attempts",
  "last_error",
  "created_at"
)
SELECT
  queued."event_id",
  'document.processing.requested',
  'document',
  queued."id",
  queued."tenant_id",
  jsonb_build_object(
    'event_id', queued."event_id"::text,
    'event_type', 'document.processing.requested',
    'tenant_id', queued."tenant_id"::text,
    'aggregate_id', queued."id"::text,
    'version', queued."version",
    'occurred_at', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'payload', jsonb_build_object(
      'document_id', queued."id"::text,
      'document_version', queued."version"
    )
  ),
  CURRENT_TIMESTAMP,
  NULL,
  0,
  NULL,
  CURRENT_TIMESTAMP
FROM (
  SELECT
    d."id",
    d."tenant_id",
    d."version",
    gen_random_uuid() AS "event_id"
  FROM "documents" d
  WHERE d."deleted_at" IS NULL
    AND d."status" = 'PENDING_PROCESSING'
) AS queued;

ALTER TABLE "document_chunks"
  ADD COLUMN "embedding" VECTOR(768) NOT NULL,
  ADD COLUMN "embedding_model" VARCHAR(100) NOT NULL,
  ADD COLUMN "embedding_dimensions" INTEGER NOT NULL,
  ADD COLUMN "embedding_config_version" INTEGER NOT NULL;

CREATE INDEX "document_chunks_tenant_id_embedding_model_embedding_config_version_idx"
  ON "document_chunks"("tenant_id", "embedding_model", "embedding_config_version");

CREATE INDEX "document_chunks_embedding_idx"
  ON "document_chunks"
  USING hnsw ("embedding" vector_cosine_ops);
