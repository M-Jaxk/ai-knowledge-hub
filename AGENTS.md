# Repository guidance

- Read `PROJECT_SPEC.md` before implementing features.
- Implement one phase or module at a time; the repository tree is a target, not a request to build every feature at once.
- Use strict TypeScript, NestJS dependency injection, thin controllers, validated external input, and provider interfaces for integrations.
- Resolve tenant and user identity from authenticated server context. Enforce tenant and document permissions for every data operation.
- Keep AI and infrastructure calls out of controllers. Do not send unauthorized document content to an LLM.
- Use Prisma for relational persistence and parameterized SQL for pgvector operations.
- Add focused tests with feature work and run the relevant lint, compile, and tests before reporting completion.
- Do not commit secrets; `.env.example` contains development-only placeholders.
