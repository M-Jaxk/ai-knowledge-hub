Provider adapters for LLMs, embeddings, storage, and messaging are added here as their implementation phases begin.

Current adapters:

- `storage/` — MinIO-backed private document object storage
- `embeddings/` — `EmbeddingProvider` interface with an Ollama `/api/embed` adapter and validation helpers
- `llm/` — `LLMProvider` interface with an Ollama `/api/chat` adapter for RAG answers
