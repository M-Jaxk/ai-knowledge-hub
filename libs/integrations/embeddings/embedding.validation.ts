export class InvalidEmbeddingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidEmbeddingError';
  }
}

export function assertNonEmptyText(text: string): string {
  const normalized = text.trim();
  if (!normalized) throw new InvalidEmbeddingError('Embedding input text must not be empty.');
  return normalized;
}

export function validateEmbeddingVector(vector: unknown, expectedDimensions: number): number[] {
  if (!Array.isArray(vector)) {
    throw new InvalidEmbeddingError('Embedding response must be an array of numbers.');
  }
  if (vector.length !== expectedDimensions) {
    throw new InvalidEmbeddingError(
      `Embedding dimension mismatch: expected ${expectedDimensions}, received ${vector.length}.`,
    );
  }

  const values: number[] = [];
  for (const value of vector) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new InvalidEmbeddingError('Embedding vectors must contain only finite numbers.');
    }
    values.push(value);
  }
  return values;
}

export function toSqlVectorLiteral(vector: number[]): string {
  validateEmbeddingVector(vector, vector.length);
  return `[${vector.join(',')}]`;
}
