import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RetrievedChunk } from '../retrieval/retrieval.types';
import { citationExcerpt, validateCitations } from './rag-citations';
import { numberRetrievedChunks } from './rag-prompt';

function chunk(
  overrides: Partial<RetrievedChunk> &
    Pick<RetrievedChunk, 'chunkId' | 'documentId'>,
): RetrievedChunk {
  return {
    documentTitle: 'Policy Handbook',
    documentVersion: 1,
    chunkIndex: 0,
    content: 'Employees receive 20 days of annual leave.',
    similarity: 0.9,
    metadata: { pageNumber: 3 },
    ...overrides,
  };
}

describe('validateCitations', () => {
  it('ends long source excerpts at a complete sentence', () => {
    const text = `${'First complete sentence. '.repeat(20)}An incomplete final sentence that`;
    const excerpt = citationExcerpt(text);

    assert.ok(excerpt.length <= 500);
    assert.match(excerpt, /\.$/);
    assert.doesNotMatch(excerpt, /incomplete final/);
  });

  it('uses an ellipsis when no complete sentence fits in an excerpt', () => {
    const text = 'readable words '.repeat(50);
    const excerpt = citationExcerpt(text);

    assert.ok(excerpt.length <= 500);
    assert.match(excerpt, /…$/);
  });

  it('keeps only citations that match retrieved source numbers', () => {
    const numbered = numberRetrievedChunks([
      chunk({ chunkId: 'chunk-1', documentId: 'doc-1' }),
      chunk({
        chunkId: 'chunk-2',
        documentId: 'doc-2',
        content: 'Remote work requires manager approval.',
        metadata: { page_number: 7 },
      }),
    ]);

    const result = validateCitations(
      'Leave is 20 days [source:1]. Remote work needs approval [source:2]. Ignore [source:9].',
      numbered,
    );

    assert.equal(result.cleanedAnswer.includes('[source:9]'), false);
    assert.equal(result.cleanedAnswer.includes('[source:1]'), false);
    assert.equal(result.cleanedAnswer.includes('[source:2]'), false);
    assert.match(result.cleanedAnswer, /Leave is 20 days\./);
    assert.deepEqual(
      result.citations.map((citation) => ({
        chunkId: citation.chunkId,
        documentId: citation.documentId,
        pageNumber: citation.pageNumber,
        sourceNumber: citation.sourceNumber,
      })),
      [
        {
          chunkId: 'chunk-1',
          documentId: 'doc-1',
          pageNumber: 3,
          sourceNumber: 1,
        },
        {
          chunkId: 'chunk-2',
          documentId: 'doc-2',
          pageNumber: 7,
          sourceNumber: 2,
        },
      ],
    );
  });

  it('returns no citations when the model invents every source marker', () => {
    const numbered = numberRetrievedChunks([
      chunk({ chunkId: 'chunk-1', documentId: 'doc-1' }),
    ]);
    const result = validateCitations(
      'Answer with fake evidence [source:42].',
      numbered,
    );
    assert.equal(result.citations.length, 0);
    assert.equal(result.cleanedAnswer.includes('[source:42]'), false);
  });
});
