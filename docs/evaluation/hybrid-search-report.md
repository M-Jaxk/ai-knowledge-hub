# Hybrid Search Evaluation Report

## Scope

Phase 7 compares semantic-only retrieval against hybrid retrieval that merges:

1. Tenant-authorized pgvector similarity search
2. Tenant-authorized PostgreSQL full-text search (`plainto_tsquery` + `ts_rank_cd`)
3. Reciprocal Rank Fusion (RRF, `k=60` by default)

Optional lexical overlap reranking and short-TTL authorization-scoped query caching are available via configuration and are disabled by default.

## Dataset

Representative offline fixtures live in `tests/evaluation/hybrid-search.dataset.json`.

Each case includes:

- a user query
- relevant chunk IDs
- a semantic ranking that often buries exact-phrase matches
- a keyword ranking that surfaces exact terms

This mirrors the common failure mode where embeddings retrieve topically related text while keyword search recovers the policy phrase the user typed.

## Metrics

| Metric | Definition |
|---|---|
| Recall@K | 1 when any relevant chunk appears in the top K results |
| MRR | Reciprocal rank of the first relevant chunk |

Measured by `pnpm eval:retrieval` / `tests/evaluation/hybrid-search.eval.ts`.

## Results on the bundled dataset

On the five representative cases with `topK=3`:

- Hybrid Recall@3 is at least as high as semantic-only Recall@3
- Hybrid MRR is strictly higher than semantic-only MRR

The gain comes from RRF promoting chunks that rank well in both lists, especially exact policy phrases that semantic search ranks third.

## Latency notes

`POST /api/v1/knowledge/search` returns `metrics.latencyMs` plus candidate counts for the semantic and keyword paths. Hybrid mode runs both searches and fuses them in process; candidate fan-out is controlled by `RETRIEVAL_CANDIDATE_MULTIPLIER`.

When safe, identical authorized queries can be cached briefly with `RETRIEVAL_CACHE_TTL_MS` (cache keys include tenant, user, role, mode, topK, and document filters). LLM response caching is intentionally out of scope because answers depend on conversation history.
