# AI Knowledge Hub

Multi-tenant knowledge platform built as a NestJS modular monolith with separate API and worker processes.

## Prerequisites

- Node.js 22 or newer
- pnpm 10 or newer
- Docker Compose

## Local setup

1. Copy `.env.example` to `.env` and adjust values if needed.
2. Install backend dependencies with `pnpm install`.
3. Start local infrastructure with `docker compose up -d postgres`.
4. Generate Prisma client and apply migrations with `pnpm prisma:generate && pnpm prisma:migrate`.
5. Start the API with `pnpm start:api`.
6. Start the full stack with `docker compose up -d --build`; this includes the frontend on port 5173. To run the UI outside Docker, install dependencies in `frontend/` with `pnpm install`, then run `pnpm dev` from that directory.

The API listens on the configured port (3000 by default); Swagger is at `/api/docs` and the database-backed health endpoint is `/api/v1/health`. The tenant administration UI is at `http://localhost:5173` and proxies API calls to the API container. Set `API_PROXY_TARGET` in the root `.env` to override that target when running the UI outside Docker.

The database starts with pgvector enabled. New users register by creating an organization; the first account receives the `TENANT_ADMIN` role. Authenticated tenant routes use the tenant membership in the access token and recheck that membership in PostgreSQL on every request. Access tokens last 15 minutes; rotating refresh tokens are sent as HttpOnly cookies and stored hashed in the database. Document ingestion embeds chunks with Ollama (`nomic-embed-text` by default) and stores them in pgvector. Hybrid knowledge search (semantic + keyword + RRF) is available at `POST /api/v1/knowledge/search`. Conversational RAG answers are available at `POST /api/v1/conversations/:id/messages` and require a local Ollama chat model (`OLLAMA_CHAT_MODEL`, default `qwen3.5:9b`). Pull models with `ollama pull nomic-embed-text` and `ollama pull qwen3.5:9b`, then run `ollama serve`. Tenant routes are described in `docs/api/README.md`.

To create the initial platform administrator, apply migrations, then run `pnpm auth:create-super-admin`. The script reads the generated credentials in `.env` and only creates a super admin when none exists. Keep `.env` local and do not commit it. The MinIO service uses the community-maintained `pgsty/minio` image. Ollama is expected to run locally and is not started by Compose.
