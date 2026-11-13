# API documentation

The running API exposes Swagger at `/api/docs`.

## Authentication

- `POST /auth/register` creates a new organization and its first `TENANT_ADMIN` account.
- `POST /auth/accept-invitation` accepts a one-time invitation and creates a membership for the invited email.
- `POST /auth/login` authenticates an account. Supply `tenantSlug` if the account has more than one active membership.
- `POST /auth/refresh` rotates the HttpOnly refresh cookie and returns a new short-lived access token.
- `POST /auth/logout` revokes the refresh session and clears the cookie.
- `GET /auth/me` returns the bearer-token identity and its selected organization.

Passwords are hashed with Node's scrypt implementation. Refresh tokens are stored only as SHA-256 hashes and rotated on use. Access tokens expire after 15 minutes. Protected requests resolve active tenant membership and roles from the database, rather than trusting a client tenant header.

## Tenant management

Tenant endpoints are available under `/api/v1/tenants`:

- `GET /tenants/current`, `PATCH /tenants/current`, and `GET /tenants/current/usage` operate only on the authenticated user's active tenant membership.
- `POST /tenants/current/invitations` lets a tenant admin invite a manager, employee, or viewer.
- `GET /tenants`, `POST /tenants`, and `/tenants/:id` routes are restricted to `SUPER_ADMIN`.
- `POST /tenants/:id/invitations` lets a platform admin invite a tenant administrator.

Usage counters include active documents and their stored bytes. Tenant status changes and platform-wide tenant administration require `SUPER_ADMIN`.

## Document management

Document routes are available under `/api/v1/documents` and always use the tenant resolved by the access token. The API never accepts a tenant ID from the client for document operations.

- `POST /documents` uploads one PDF, DOCX, TXT, or Markdown file as `multipart/form-data`. Uploads are limited to 25 MB, checked against file contents, hashed with SHA-256, and stored privately in MinIO.
- `GET /documents` lists only documents the current user can read. It accepts `search`, `page`, and `limit` query parameters.
- `GET /documents/:id` returns authorized metadata; `GET /documents/:id/download` returns the original file after the same permission check; `GET /documents/:id/chunks` returns up to 100 extracted chunks from its current version.
- `POST /documents/:id/replace` creates the next document version. `DELETE /documents/:id` removes the document and its stored object.
- `GET/POST /documents/:id/permissions` lists and grants `READ` or `MANAGE` access to an active organization member or role. `DELETE /documents/:id/permissions/:permissionId` revokes a grant.

The uploader and tenant administrators can manage a document. Other members need an explicit user or role grant, and viewers remain read-only. New grants are rejected when the tenant's `allowDocumentSharing` setting is disabled. Tenant settings enforce document-count and storage quotas. Upload, replacement, and deletion events are written transactionally to `outbox_events`; the worker relays these events to RabbitMQ, extracts supported text, generates Ollama embeddings, stores versioned chunk vectors in pgvector, and updates document processing status. PDF text extraction does not perform OCR on scanned pages.

## Knowledge search

- `POST /knowledge/search` retrieves authorized chunks for the caller's organization.
- Request body: `{ "query": string, "topK"?: number, "mode"?: "semantic" | "keyword" | "hybrid", "documentIds"?: string[] }`.
- Default mode is `hybrid` (`RETRIEVAL_MODE`): semantic pgvector search and PostgreSQL full-text search are fused with Reciprocal Rank Fusion.
- Response includes `metrics` (`latencyMs`, candidate counts, `cacheHit`, `reranked`) plus ranked `results`.
- Results exclude deleted documents, non-current versions, and documents the caller cannot read.
- Semantic scores use cosine distance (`1 - <=>`); keyword scores use `ts_rank_cd`; hybrid `similarity` is the RRF score.
- Optional lexical rerank: `RETRIEVAL_RERANK_ENABLED=true`. Optional short-TTL cache: `RETRIEVAL_CACHE_TTL_MS` (keys include tenant/user/role/mode).
- The API and worker both require `OLLAMA_BASE_URL`, `OLLAMA_EMBEDDING_MODEL`, and `EMBEDDING_DIMENSIONS` (768 for `nomic-embed-text`).

## Conversations and RAG

- `POST /conversations` creates a tenant-owned conversation for the authenticated user.
- `GET /conversations`, `GET /conversations/:id`, `PATCH /conversations/:id`, and `DELETE /conversations/:id` manage the caller's own conversations only.
- `POST /conversations/:id/messages` runs retrieval + Ollama chat, validates citations against retrieved chunks, and persists the user/assistant messages with citation rows.
- `GET /conversations/:id/messages` returns message history and citations.
- Request body for messages: `{ "message": string, "topK"?: number, "documentIds"?: string[] }`.
- Chat uses `OLLAMA_BASE_URL` and `OLLAMA_CHAT_MODEL` (default `qwen3.5:9b`). With local `ollama serve`, keep `OLLAMA_BASE_URL=http://localhost:11434`; if the API runs in Docker, use `http://host.docker.internal:11434`.
- `OLLAMA_CHAT_NUM_CTX` sets the Ollama context window (default `12288`) and `OLLAMA_CHAT_NUM_PREDICT` caps generated tokens per answer (default `1024`). Increase the context window if server logs show prompt truncation, keeping in mind that larger windows require more model memory.
- Chat requests time out after `OLLAMA_CHAT_TIMEOUT_MS` (default `120000` ms); adjust it for slower local hardware if requests still time out.

## Initial platform administrator

Invitations are bound to a normalized email, expire after seven days, and may only be accepted once. The raw token is shown in the returned invite link; the database stores only its hash.

After applying migrations, run `pnpm auth:create-super-admin`. The command reads `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_NAME`, and `SUPER_ADMIN_PASSWORD` from the root `.env`; it is one-time and never promotes an existing account. Keep `.env` local and do not commit it.
