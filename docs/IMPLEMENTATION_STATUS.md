> Phase numbers in this tracker differ from the detailed roadmap in `PROJECT_SPEC.md`: the spec calls Document Management Phase 3 and Document Ingestion Phase 4; this tracker lists Tenant Management separately.

| Phase | Module | Status |
|---|---|---|
| 1 | Project Foundation | IN_PROGRESS |
| 2 | Tenant Management | IN_PROGRESS |
| 3 | Authentication and RBAC | IN_PROGRESS |
| 4 | Document Management | IN_PROGRESS |
| 5 | Document Ingestion | IN_PROGRESS |
| 6 | Embedding Service | COMPLETED |
| 7 | Vector Database | COMPLETED |
| 8 | Retrieval Service | COMPLETED |
| 9 | RAG Orchestration | COMPLETED |
| 10 | Conversations | COMPLETED |
| 11 | RabbitMQ Reliability | PENDING |
| 12 | Usage and Audit | PENDING |
| 13 | Testing and Optimization | PENDING |
| 14 | Production Deployment | PENDING |

Phase 5 (spec roadmap: embeddings + vector storage + semantic retrieval) is implemented: Ollama embedding provider, pgvector persistence during ingestion, and `POST /api/v1/knowledge/search` with tenant and document-permission filtering.

Phase 6 (spec roadmap: RAG + LLM + conversations) is implemented: Ollama chat provider, retrieval-grounded answer generation with validated `[source:N]` citations, and tenant-owned conversation APIs under `/api/v1/conversations`.

Phase 7 (spec roadmap: hybrid search + optimization) is implemented: PostgreSQL full-text search on chunks, hybrid retrieval with Reciprocal Rank Fusion, configurable top-K / mode, optional lexical rerank, authorization-scoped query cache, retrieval latency metrics, and an offline evaluation dataset/report under `tests/evaluation` and `docs/evaluation`.
