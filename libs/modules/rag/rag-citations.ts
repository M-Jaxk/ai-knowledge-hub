import type { NumberedContextChunk } from './rag-prompt';

export interface ValidatedCitation {
  documentId: string;
  chunkId: string;
  pageNumber: number | null;
  excerpt: string;
  sourceNumber: number;
  documentTitle: string;
}

const SOURCE_MARKER = /\[source:(\d+)\]/gi;
const MAX_EXCERPT_LENGTH = 500;

export function citationExcerpt(content: string): string {
  const excerpt = content.trim();
  if (excerpt.length <= MAX_EXCERPT_LENGTH) return excerpt;

  const candidate = excerpt.slice(0, MAX_EXCERPT_LENGTH);
  const lastSentenceEnd = Math.max(
    candidate.lastIndexOf('.'),
    candidate.lastIndexOf('!'),
    candidate.lastIndexOf('?'),
  );
  if (lastSentenceEnd > 0)
    return candidate.slice(0, lastSentenceEnd + 1).trimEnd();

  const lastWordBoundary = candidate.lastIndexOf(' ');
  const end = lastWordBoundary > 0 ? lastWordBoundary : MAX_EXCERPT_LENGTH - 1;
  return `${candidate.slice(0, end).trimEnd()}…`;
}

export function extractCitedSourceNumbers(answer: string): number[] {
  const numbers = new Set<number>();
  for (const match of answer.matchAll(SOURCE_MARKER)) {
    const value = Number.parseInt(match[1] ?? '', 10);
    if (Number.isInteger(value) && value > 0) numbers.add(value);
  }
  return [...numbers].sort((left, right) => left - right);
}

export function validateCitations(
  answer: string,
  numberedChunks: NumberedContextChunk[],
): { cleanedAnswer: string; citations: ValidatedCitation[] } {
  const byNumber = new Map(
    numberedChunks.map((item) => [item.sourceNumber, item]),
  );
  const citedNumbers = extractCitedSourceNumbers(answer);
  const citations: ValidatedCitation[] = [];

  for (const sourceNumber of citedNumbers) {
    const matched = byNumber.get(sourceNumber);
    if (!matched) continue;
    const page =
      typeof matched.chunk.metadata.page_number === 'number'
        ? matched.chunk.metadata.page_number
        : typeof matched.chunk.metadata.pageNumber === 'number'
          ? matched.chunk.metadata.pageNumber
          : null;
    citations.push({
      documentId: matched.chunk.documentId,
      chunkId: matched.chunk.chunkId,
      pageNumber: page,
      excerpt: citationExcerpt(matched.chunk.content),
      sourceNumber,
      documentTitle: matched.chunk.documentTitle,
    });
  }

  const cleanedAnswer = answer
    .replace(/\s*\[source:\d+\]/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { cleanedAnswer, citations };
}
