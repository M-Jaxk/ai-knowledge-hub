Provider adapters for LLMs, embeddings, storage, and messaging are added here as their implementation phases begin.

Current adapters:

- `storage/` — MinIO-backed private document object storage
- `embeddings/` — text-only `EmbeddingProvider` for document RAG plus an independent multimodal image/text embedding provider
- `llm/` — `LLMProvider` interface with an Ollama `/api/chat` adapter for RAG answers
- `vision/` — Ollama vision adapter for image captioning; captions are metadata, while native image vectors use a separate image vector table

Pull both configured models into the Ollama instance reachable by the worker:
the vision model (default `ollama pull llava`) and image embedding model
(`ollama pull embeddinggemma-2`). The image embedding model and Ollama runtime
must accept multimodal `/api/embed` inputs and produce matching text/image
vectors; document RAG continues using `nomic-embed-text`.
