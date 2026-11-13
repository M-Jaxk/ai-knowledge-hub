import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConfigService } from '@nestjs/config';
import type { LLMProvider } from '../../integrations/llm/llm-provider';
import type { RetrievalService } from '../retrieval/retrieval.service';
import { RagService } from './rag.service';

describe('RagService', () => {
  it('retrieves authorized chunks, calls the LLM, and validates citations', async () => {
    const retrieval = {
      retrieve: async (options) => {
        assert.equal(options.tenantId, 'tenant-1');
        assert.equal(options.query, 'What is the leave policy?');
        assert.equal(options.topK, 3);
        return [
          {
            chunkId: 'chunk-1',
            documentId: 'doc-1',
            documentVersion: 1,
            documentTitle: 'HR Policy',
            chunkIndex: 0,
            content: 'Employees receive 20 days of annual leave.',
            similarity: 0.93,
            metadata: { pageNumber: 2 },
          },
        ];
      },
    } as unknown as RetrievalService;

    const llm = {
      generateResponse: async (request) => {
        assert.equal(request.messages[0]?.role, 'system');
        assert.match(request.messages[0]?.content ?? '', /\[source:1]/);
        assert.equal(request.messages.at(-1)?.content, 'What is the leave policy?');
        return {
          content: 'Employees receive 20 days of annual leave. [source:1]',
          model: 'qwen3.5:9b',
          usage: { inputTokens: 120, outputTokens: 40 },
        };
      },
    } as unknown as LLMProvider;

    const config = {
      get: (_key: string, fallback: number) => fallback,
    } as unknown as ConfigService;

    const service = new RagService(retrieval, llm, config);
    const result = await service.answer({
      tenantId: 'tenant-1',
      userId: 'user-1',
      role: 'EMPLOYEE',
      isTenantAdministrator: false,
      question: ' What is the leave policy? ',
      topK: 3,
    });

    assert.equal(result.model, 'qwen3.5:9b');
    assert.equal(result.retrievedChunkCount, 1);
    assert.equal(result.citations.length, 1);
    assert.equal(result.citations[0]?.chunkId, 'chunk-1');
    assert.match(result.answer, /20 days/);
  });
});
