-- Rebuild image vectors using the shared multimodal embedding model.
DELETE FROM "image_search_vectors";

UPDATE "image_assets"
SET
  "status" = 'PENDING_PROCESSING',
  "caption" = NULL,
  "error_message" = NULL,
  "updated_at" = CURRENT_TIMESTAMP;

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
  'image.processing.requested',
  'image',
  queued."id",
  queued."tenant_id",
  jsonb_build_object(
    'event_id', queued."event_id"::text,
    'event_type', 'image.processing.requested',
    'tenant_id', queued."tenant_id"::text,
    'aggregate_id', queued."id"::text,
    'version', 1,
    'occurred_at', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'payload', jsonb_build_object(
      'image_id', queued."id"::text,
      'image_version', 1
    )
  ),
  CURRENT_TIMESTAMP,
  NULL,
  0,
  NULL,
  CURRENT_TIMESTAMP
FROM (
  SELECT
    image."id",
    image."tenant_id",
    gen_random_uuid() AS "event_id"
  FROM "image_assets" image
) AS queued;
