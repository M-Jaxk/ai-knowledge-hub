import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertNonEmptyText,
  InvalidEmbeddingError,
  toSqlVectorLiteral,
  validateEmbeddingVector,
} from './embedding.validation';

describe('embedding.validation', () => {
  it('rejects blank embedding input', () => {
    assert.throws(() => assertNonEmptyText('   '), (error: unknown) => error instanceof InvalidEmbeddingError);
  });

  it('rejects vectors with the wrong dimensions', () => {
    assert.throws(
      () => validateEmbeddingVector([1, 2, 3], 2),
      (error: unknown) => error instanceof InvalidEmbeddingError,
    );
  });

  it('rejects non-finite embedding values', () => {
    assert.throws(
      () => validateEmbeddingVector([1, Number.NaN], 2),
      (error: unknown) => error instanceof InvalidEmbeddingError,
    );
  });

  it('formats validated vectors for pgvector literals', () => {
    assert.equal(toSqlVectorLiteral([0.1, -0.25, 3]), '[0.1,-0.25,3]');
  });
});
