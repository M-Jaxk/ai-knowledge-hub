# Bulk Product Import — Phase-by-Phase Implementation Roadmap

## Project Objective

Implement a standalone Bulk Product Import module inside the existing Multi-Tenant AI Knowledge Hub.

Administrators should be able to upload:

- A CSV file containing product information.
- A ZIP file containing corresponding product images.

The system validates the files, creates product records, uploads images to MinIO, generates embeddings using EmbeddingGemma 2, and generates optional image captions using LLaVA.

This is a standalone project. Do not integrate with external ecommerce platforms, product APIs, or product-created/product-updated events.

## Target Architecture

```text
Admin
  |
  v
Upload CSV + ZIP
  |
  v
Product Import API
  |
  v
CSV + ZIP Validation
  |
  v
Create Import Job
  |
  v
Transactional Outbox
  |
  v
RabbitMQ
  |
  v
Background Import Worker
  |
  +--------------------------+
  |                          |
  v                          v
Product Creation       Image Processing
  |                          |
  v                          v
PostgreSQL                 MinIO
  |                          |
  +-------------+------------+
                |
                v
       AI Processing Pipeline
                |
        +-------+-------+
        |               |
        v               v
 EmbeddingGemma 2      LLaVA
        |               |
        v               v
 Image/Text Vectors   Captions
        |               |
        +-------+-------+
                |
                v
       PostgreSQL + pgvector
                |
                v
        AI Visual Search
```

## Existing Infrastructure

Reuse existing components:

- NestJS + TypeScript
- PostgreSQL + pgvector
- Prisma
- Ollama
- EmbeddingGemma 2
- LLaVA
- Nomic Embed Text
- MinIO
- RabbitMQ
- Existing frontend framework
- Existing authentication and tenant management

Keep document RAG on `nomic-embed-text`. Do not modify its existing implementation.

---

# Phase 0 — Existing Project Inspection

### Goal

Understand the current implementation and identify reusable components before developing bulk import.

### Tasks

1. Inspect `PROJECT_SPEC.md`.
2. Review the existing NestJS module structure.
3. Review Prisma schema and migration conventions.
4. Inspect existing image ingestion.
5. Inspect EmbeddingGemma 2 integration.
6. Inspect LLaVA caption generation.
7. Inspect MinIO storage implementation.
8. Inspect RabbitMQ configuration and consumers.
9. Review authentication and tenant isolation.
10. Review existing frontend structure.

### Deliverables

- Architecture assessment.
- List of reusable services.
- List of missing components.
- Implementation plan.

### Acceptance Criteria

- No code changes required.
- Existing reusable services are identified.
- No duplicate embedding or storage infrastructure is proposed.

### Phase 0 Assessment

Reusable infrastructure identified:

- `ImagesModule` and `ImageIngestionService` provide tenant-scoped image
  handling, storage, RabbitMQ/outbox processing, and optional LLaVA captions.
- `ImageEmbeddingService` and its Ollama provider keep EmbeddingGemma 2
  isolated from the document `EmbeddingService` and `nomic-embed-text`.
- `StorageModule`, `DatabaseModule`, `AuthModule`, and existing tenant roles
  provide the persistence, private object storage, and authorization patterns.
- The API and worker already use NestJS modules with Joi environment
  validation; Prisma migrations are SQL files under `prisma/migrations`.
- The React frontend is under `frontend/src`; the current image library is
  separate from document RAG.

Phase 1 gaps identified before implementation:

- There was no product or product-image catalog model or CRUD API.
- There was no tenant-scoped SKU uniqueness or product status lifecycle.
- There was no product-embedding persistence model.
- Existing customer image search is independent and is not an ecommerce product
  catalog or bulk-import workflow.

---

# Phase 1 — Product Catalog Database and CRUD

### Goal

Create an independent product catalog that can be populated through bulk import.

### Database Models

#### products

| Field       | Type      |
| ----------- | --------- |
| id          | UUID      |
| tenant_id   | UUID      |
| sku         | VARCHAR   |
| name        | VARCHAR   |
| description | TEXT      |
| category    | VARCHAR   |
| price       | DECIMAL   |
| currency    | VARCHAR   |
| attributes  | JSONB     |
| status      | VARCHAR   |
| created_at  | TIMESTAMP |
| updated_at  | TIMESTAMP |

#### product_images

| Field      | Type      |
| ---------- | --------- |
| id         | UUID      |
| product_id | UUID      |
| image_url  | TEXT      |
| caption    | TEXT      |
| is_primary | BOOLEAN   |
| status     | VARCHAR   |
| created_at | TIMESTAMP |

#### product_embeddings

| Field            | Type          |
| ---------------- | ------------- |
| id               | UUID          |
| tenant_id        | UUID          |
| product_id       | UUID          |
| product_image_id | UUID nullable |
| embedding_type   | VARCHAR       |
| embedding        | VECTOR        |
| model_name       | VARCHAR       |
| model_version    | VARCHAR       |
| created_at       | TIMESTAMP     |

Use the verified embedding dimension from the installed model. Do not assume it without checking.

### API Endpoints

```http
POST   /api/v1/products
GET    /api/v1/products
GET    /api/v1/products/:id
PATCH  /api/v1/products/:id
DELETE /api/v1/products/:id
```

### Tasks

1. Create database models and migrations.
2. Implement product creation.
3. Implement product listing with pagination.
4. Implement product detail.
5. Implement product updates.
6. Implement product deletion or archiving.
7. Support multiple images per product.
8. Implement tenant-scoped SKU uniqueness.
9. Implement product status management.

### Acceptance Criteria

- Admin can create and manage products.
- Multiple images can be associated with a product.
- Tenant isolation is enforced.
- Database migrations pass.
- CRUD unit and integration tests pass.

### Phase 1 Implementation Status

Implemented in the product catalog module:

- Tenant-scoped products with unique tenant/SKU pairs, decimal price, currency,
  JSON attributes, and `DRAFT`, `ACTIVE`, and `ARCHIVED` status.
- Product create/list/detail/update/delete endpoints, with pagination, search,
  category/status filtering, and administrator-only writes.
- Multiple HTTP(S) image references per product with one primary image.
- A separate product embedding table for the verified 768-dimensional
  EmbeddingGemma 2 vector space; document RAG remains unchanged.
- Product creation is exposed through `ProductsService` for reuse by a future
  import workflow.

The Phase 1 Prisma migration must be applied to a target database before the
catalog API can be used. Image binary upload/storage and embedding generation
remain in later phases.

**Important:** Implement a shared product creation service. Manual uploads and bulk imports must reuse this service.

---

# Phase 2 — CSV and ZIP Validation

### Goal

Accept product data and image archives and validate them before importing.

### CSV Validation

1. Validate required columns.
2. Validate required field values.
3. Validate price and currency formats.
4. Detect duplicate SKUs within the CSV.
5. Detect existing SKUs in the tenant catalog.
6. Validate image references.
7. Return row-level validation errors.

### ZIP Validation

1. Support JPEG, PNG, and WebP.
2. Validate image file signatures.
3. Validate image dimensions.
4. Detect missing image references.
5. Detect duplicate filenames.
6. Enforce file count and size limits.
7. Prevent ZIP Slip and path traversal attacks.
8. Ignore or report unreferenced images.

### CSV Example

```csv
sku,name,description,category,price,currency,color,material,brand,images
BAG001,Leather Handbag,Classic leather handbag,Bags,59.99,USD,Black,Leather,Brand A,handbag-01.jpg|handbag-02.jpg
SHO001,Running Shoes,Lightweight running shoes,Shoes,79.99,USD,White,Mesh,Brand B,shoes-01.jpg
JAC001,Denim Jacket,Casual denim jacket,Clothing,89.99,USD,Blue,Denim,Brand C,jacket-01.jpg
```

### API Endpoints

```http
GET  /api/v1/product-imports/template
POST /api/v1/product-imports/validate
```

### Example Validation Response

```json
{
  "valid": false,
  "totalRows": 100,
  "validRows": 97,
  "invalidRows": 3,
  "errors": [
    {
      "row": 12,
      "sku": "BAG012",
      "message": "Image handbag-12.jpg not found"
    }
  ]
}
```

### Acceptance Criteria

- Valid files pass validation.
- Invalid files return meaningful errors.
- CSV row numbers are included in errors.
- No product records are created during validation.
- Unsafe ZIP entries are rejected.

### Phase 2 Implementation Status

Implemented:

- Admin-only CSV template, validation, and upload endpoints accept a CSV and
  ZIP pair.
- Validation checks the required CSV columns and row values, tenant SKU
  conflicts, duplicate SKUs, references, price/currency, image signatures and
  dimensions, archive paths, duplicate image basenames, and configured size,
  count, and pixel limits.
- Validation returns row-level errors and never creates products.
- ZIP contents are inspected from memory; filenames are treated as references,
  not storage paths.

---

# Phase 3 — Import Jobs and File Staging

### Goal

Create persistent import jobs and safely store uploaded files for background processing.

### Database Models

#### product_import_jobs

| Field           | Type      |
| --------------- | --------- |
| id              | UUID      |
| tenant_id       | UUID      |
| status          | VARCHAR   |
| csv_filename    | VARCHAR   |
| zip_filename    | VARCHAR   |
| total_items     | INT       |
| processed_items | INT       |
| failed_items    | INT       |
| created_by      | UUID      |
| created_at      | TIMESTAMP |
| started_at      | TIMESTAMP |
| completed_at    | TIMESTAMP |

#### product_import_items

| Field         | Type          |
| ------------- | ------------- |
| id            | UUID          |
| import_job_id | UUID          |
| row_number    | INT           |
| sku           | VARCHAR       |
| product_id    | UUID nullable |
| status        | VARCHAR       |
| error_message | TEXT          |
| retry_count   | INT           |
| created_at    | TIMESTAMP     |
| updated_at    | TIMESTAMP     |

### API Endpoint

```http
POST /api/v1/product-imports
```

Request:

```text
csvFile: products.csv
zipFile: product-images.zip
```

Example response:

```json
{
  "importId": "uuid",
  "status": "UPLOADED",
  "totalItems": 100,
  "message": "Import uploaded successfully"
}
```

### Import Job Statuses

```text
UPLOADED
VALIDATING
QUEUED
PROCESSING
COMPLETED
PARTIALLY_COMPLETED
FAILED
CANCELLED
```

### Tasks

1. Implement multipart CSV and ZIP uploads.
2. Create import job records.
3. Create import item records for valid CSV rows.
4. Store uploaded files in durable staging storage.
5. Implement job status transitions.
6. Implement temporary file cleanup.
7. Enforce file size limits.

### Acceptance Criteria

- Upload creates a persistent import job.
- CSV rows are represented by import items.
- Files remain accessible to background workers.
- Failed uploads do not leave incomplete jobs or orphaned files.

### Phase 3 Implementation Status

Implemented:

- Tenant-scoped import job and item records persist the validated row data,
  creator, source filenames, staged object keys, counters, statuses, and
  timestamps.
- Both files are staged under generated tenant/job-scoped MinIO keys before a
  transaction creates the job, items, and outbox event.
- If database creation fails, staged objects are deleted; cleanup failures are
  logged explicitly.
- File buffers are bounded by CSV/ZIP validation limits. The validated ZIP
  remains staged for the later image-processing phase.

---

# Phase 4 — RabbitMQ Background Import Worker

### Goal

Process imported products asynchronously.

### Architecture

```text
Import API
    |
    v
Create Import Job
    |
    v
Transactional Outbox
    |
    v
RabbitMQ
    |
    v
Import Worker
    |
    v
Process Individual Import Items
    |
    v
Update Job Progress
```

### Tasks

1. Publish import-processing events reliably.
2. Implement RabbitMQ consumer.
3. Load pending import items.
4. Process each product independently.
5. Update item processing status.
6. Update overall import progress.
7. Implement idempotent event handling.
8. Implement graceful worker shutdown.
9. Implement retry and DLQ policies.

### Acceptance Criteria

- Imports run in the background.
- HTTP requests do not wait for embedding generation.
- Worker restarts do not duplicate completed products.
- RabbitMQ redelivery is handled safely.
- One failed item does not stop unrelated items.

### Phase 4 Implementation Status

Implemented:

- The transactional outbox relays `product.import.requested` to the existing
  durable RabbitMQ queue and retry/DLQ flow.
- The worker processes rows independently, creates products through the
  shared product service, and updates item/job progress.
- Item writes and product creation share a transaction; completed jobs and
  items are skipped on redelivery.
- Row-level validation/unique-conflict failures are recorded while later rows
  continue; infrastructure failures use the queue retry/DLQ policy.
- Phase 4 creates product records only. Unpacking and associating image files,
  MinIO image uploads, embeddings, and captions are Phase 5 and later.

---

# Phase 5 — Product Creation and MinIO Image Storage

### Goal

Create product records and store product images.

### Processing Sequence

For each valid import item:

1. Read CSV data.
2. Create product using the shared product service.
3. Locate referenced images in the staged ZIP.
4. Upload images to MinIO.
5. Create product image records.
6. Select primary image.
7. Update image processing status.

### Suggested MinIO Structure

```text
product-catalog/
└── tenant-{tenantId}/
    └── products/
        └── {productId}/
            ├── image-001.jpg
            ├── image-002.jpg
            └── image-003.jpg
```

### Tasks

- Generate safe storage keys.
- Upload multiple images per product.
- Persist image storage keys.
- Handle image upload failures.
- Support idempotent image uploads.
- Implement cleanup for orphaned staged files.

### Acceptance Criteria

- Products are created correctly.
- Multiple images are uploaded successfully.
- Image records reference the correct products.
- Image upload failures can be retried.
- Redelivery does not create duplicate images.

### Phase 5 Implementation Status

Implemented in the import worker:

- The staged ZIP is safely re-opened and only CSV-referenced images are
  extracted. Archive traversal, symlinks, oversized content, duplicate
  basenames, invalid signatures, and unsupported dimensions remain rejected.
- Referenced files are stored under generated tenant/product-scoped MinIO
  keys. `ProductImage` rows use the private storage key and source filename;
  the first CSV image is primary.
- Product and image rows are idempotently resumed after partial storage or
  database failures. The same product/image records are reused on retries.
- Staged CSV and ZIP files are removed after complete imports. They are retained
  for failed/partial imports so an administrator can retry; cancellation also
  removes them.

---

# Phase 6 — AI Embedding and Caption Generation

### Goal

Make imported products searchable using the existing AI infrastructure.

### Model Responsibilities

| Task                     | Model            |
| ------------------------ | ---------------- |
| Product image embedding  | EmbeddingGemma 2 |
| Product text embedding   | EmbeddingGemma 2 |
| Image caption generation | LLaVA            |
| Document RAG             | Nomic Embed Text |

### Product Text Example

```text
Product: Classic Leather Handbag
Category: Bags
Description: Premium leather handbag.
Color: Black
Material: Genuine leather
Brand: Brand A
```

### Text Embedding Workflow

1. Build structured product text.
2. Generate text embedding with EmbeddingGemma 2.
3. Save the vector.
4. Store model name, version, and dimensions.

### Image Embedding Workflow

1. Load image from MinIO.
2. Generate image embedding using EmbeddingGemma 2.
3. Save vector with product and image IDs.
4. Store model metadata.

### Caption Workflow

1. Send product image to LLaVA.
2. Generate image description.
3. Save caption in product_images.
4. Treat captions as metadata, not as primary visual-search vectors.

### Important Requirements

- Verify actual embedding dimensions.
- Verify image-to-image retrieval.
- Verify text-to-image retrieval.
- Use the same compatible model and configuration for catalog and query embeddings.
- Limit concurrent Ollama requests.
- Track failures independently for text, image, and caption processing.
- Do not modify document RAG.

### Acceptance Criteria

- Product text embeddings are generated.
- Product image embeddings are generated.
- Captions are saved.
- Failed AI operations can be retried.
- Existing document RAG continues working.

### Phase 6 Implementation Status

Implemented:

- The worker generates structured product text vectors and native product
  image vectors through the separate EmbeddingGemma 2 service and persists
  them only in `product_embeddings`.
- Image captions are generated by the configured vision provider and stored as
  metadata. Caption and embedding states/errors are persisted independently
  for each product image; text embedding state/error is persisted per import
  row.
- AI operations run sequentially through the worker's existing single-message
  consumer flow. Successful operations are not repeated when a sibling
  caption/embedding operation fails.
- Model name, config version, and vector dimensions are stored with embeddings.
- Document ingestion, its Nomic provider, and `document_chunks` are unchanged.

---

# Phase 7 — Import Progress, Errors and Retry

### Goal

Allow administrators to monitor imports and recover from individual failures.

### API Endpoints

```http
GET  /api/v1/product-imports
GET  /api/v1/product-imports/:id
GET  /api/v1/product-imports/:id/errors
POST /api/v1/product-imports/:id/retry
POST /api/v1/product-imports/:id/cancel
```

### Tasks

1. Implement import progress tracking.
2. Track individual item status.
3. Track image processing status.
4. Store failure messages.
5. Implement retry failed records.
6. Implement retry failed embedding operations.
7. Implement cancellation of pending items.
8. Generate failed-record CSV reports.
9. Implement retry limits and backoff.

### Acceptance Criteria

- Successful records are not unnecessarily reprocessed.
- Failed records can be retried independently.
- Progress counters remain accurate.
- Cancelled jobs do not start new pending items.
- Error reports identify CSV row number and SKU.

### Phase 7 Implementation Status

Implemented:

- Tenant-admin APIs provide paginated job summaries, job/item details,
  per-image and text/caption/embedding states, row-level errors, and progress
  counters.
- A CSV error report includes row number, SKU, status, retry count, and
  recorded failures; spreadsheet formula prefixes are escaped.
- Retry requeues only failed rows below the three-attempt cap and honors
  exponential retry delays. It resets only failed AI operations; completed
  product creation and successful AI work are retained.
- Cancellation is tenant-scoped, marks pending rows cancelled, stops the
  worker from starting subsequent rows, and cleans staged files.
- RabbitMQ retryable failures release the job back to the queue. Stale
  processing leases are recoverable after worker restarts.
- Row completion/failure counters update transactionally with item transitions.

---

# Phase 8 — Admin Frontend

### Goal

Allow administrators to manage bulk imports through the UI.

### Screens

#### 1. Product Import

Features:

- CSV upload.
- ZIP upload.
- Download CSV template.
- Validate files.
- Start import.

#### 2. Validation Preview

Display:

- Total rows.
- Valid rows.
- Invalid rows.
- Duplicate SKUs.
- Missing images.
- Row-level errors and warnings.

#### 3. Import Monitoring

Display:

- Import job status.
- Progress percentage.
- Successful records.
- Failed records.
- Pending records.
- Retry action.
- Cancel action.
- Download error report.

### Acceptance Criteria

- Admin can upload and validate files.
- Admin can start imports.
- Admin can monitor progress.
- Admin can view and retry failed records.
- Frontend follows existing UI conventions.

Use polling for initial progress updates. Do not introduce WebSockets solely for this feature.

### Phase 8 Implementation Status

Implemented in the tenant admin frontend:

- The Product Imports navigation entry is restricted to tenant/platform
  administrators.
- Admins can download the CSV template, select CSV/ZIP uploads, validate
  files, review row errors/warnings, and queue valid imports.
- Import history and detail show job status, progress counters, row status,
  text embedding state, image caption/embedding state, retry eligibility,
  errors, cancellation, and a downloadable CSV error report.
- Active imports are polled every five seconds; no WebSocket infrastructure
  was added.
- Product Imports uses the existing dark workspace styles and authenticated
  fetch/session-refresh pattern.

---

# Phase 9 — Connect Imported Catalog to Visual Search

### Goal

Make imported products searchable using images and text.

### Image-to-Image Search

```text
Customer uploads image
        |
        v
EmbeddingGemma 2
        |
        v
Generate query image vector
        |
        v
pgvector similarity search
        |
        v
Find matching product images
        |
        v
Group results by product
        |
        v
Return top matching products
```

### Text-to-Image Search

```text
Customer enters text query
        |
        v
EmbeddingGemma 2
        |
        v
Generate text query vector
        |
        v
Search product image vectors
        |
        v
Return relevant products
```

### Tasks

1. Verify image-to-image search.
2. Verify text-to-image search.
3. Group image matches by product.
4. Rank products by best matching image.
5. Apply tenant filters.
6. Apply product visibility filters.
7. Support category and price filters.
8. Support pagination.
9. Avoid duplicate product cards.

### Acceptance Criteria

- Imported products appear in image search.
- Imported products appear in text-to-image search.
- Archived and unauthorized products are excluded.
- Results are evaluated against a sample catalog.

### Phase 9 Implementation Status

Implemented:

- Tenant catalog roles can search products by text description or uploaded
  JPEG/PNG/WebP reference image. Both queries use the same EmbeddingGemma
  image/text vector space used to index imported products.
- Product image vectors are ranked by cosine distance and grouped by product;
  each product appears once using its highest-ranked image.
- Queries are scoped to the authenticated tenant, current model/configuration,
  and non-archived products, with optional category and price filters and
  pagination.
- Search results include product metadata, the matching image identifier,
  caption metadata, and similarity. A tenant-scoped download endpoint streams
  private product image content.
- Product visual search is available within the existing Image Search page;
  the document search and RAG endpoints/ranking remain unchanged.
- Focused service tests cover tenant/model/filter constraints, grouped ranking,
  pagination metadata, image-to-image query embeddings, and private image
  download scoping.
- Retrieval quality against a representative populated catalog still needs
  deployment-time evaluation with the configured embedding model; mocked service
  tests do not establish relevance quality.

---

# Phase 10 — Production Hardening and Final Testing

### Goal

Verify security, reliability, performance, and maintainability.

### Test Scenarios

- Import 50–100 products.
- Multiple images per product.
- Duplicate SKU scenarios.
- Missing image references.
- Invalid image formats.
- Unsafe ZIP archives.
- RabbitMQ redelivery.
- Worker crashes.
- Ollama unavailable.
- MinIO unavailable.
- Partial import failures.
- Retry failed records.
- Import cancellation.
- Tenant isolation.
- Document RAG regression.

### Production Considerations

- Database indexes.
- Vector index performance.
- Temporary file cleanup.
- Structured logging.
- Queue retry and DLQ policies.
- Import job retention.
- Memory and CPU consumption.
- Ollama concurrency limits.
- Storage lifecycle policies.

### Acceptance Criteria

- Imports are reliable.
- Failures are recoverable.
- Tenant isolation is enforced.
- No duplicate records are created by retries.
- Visual search works with imported products.
- Document RAG remains unaffected.

---

# Development Milestones

| Milestone             | Phases | Expected Deliverable              |
| --------------------- | ------ | --------------------------------- |
| Database foundation   | 0–1    | Working product catalog           |
| Import foundation     | 2–3    | Validated CSV and ZIP upload      |
| Background processing | 4–5    | Products and images imported      |
| AI processing         | 6      | Embeddings and captions generated |
| Reliability           | 7      | Progress, failures and retry      |
| User interface        | 8      | Admin import management           |
| Visual search         | 9      | Imported products searchable      |
| Final verification    | 10     | Stable end-to-end implementation  |

# Coding Agent Execution Instructions

Implement one phase at a time.

For each phase:

1. Review PROJECT_SPEC.md and existing code.
2. Identify reusable services and existing conventions.
3. Check dependencies from completed phases.
4. Provide a short implementation plan.
5. Implement only the current phase.
6. Avoid unnecessary refactoring of unrelated modules.
7. Add database migrations where required.
8. Write unit and integration tests.
9. Run relevant tests and fix failures.
10. Update PROJECT_SPEC.md.
11. List files created or modified.
12. Report completed functionality and remaining issues.

Do not start the next phase until the current phase is approved.

Do not mark a phase complete unless its acceptance criteria pass.

## Final Definition of Done

An administrator can:

1. Upload a CSV and ZIP archive.
2. Validate product information and image references.
3. Start a background import.
4. Monitor import progress.
5. Inspect failed records.
6. Retry failed records.
7. View imported products.

Successfully imported products must have:

- Product records in PostgreSQL.
- Images stored in MinIO.
- Product text embeddings.
- Product image embeddings.
- Optional LLaVA-generated captions.

Customers must be able to search the imported catalog using:

- An uploaded image.
- A natural-language text query.

The existing document RAG pipeline must continue working independently.
