export interface ChunkOptions {
  maxCharacters: number;
  overlapCharacters: number;
}

export interface TextChunk {
  chunkIndex: number;
  content: string;
  metadata: { section?: string };
}

const DEFAULT_OPTIONS: ChunkOptions = { maxCharacters: 3200, overlapCharacters: 400 };

export function normalizeExtractedText(text: string): string {
  const cleanText = Array.from(text.normalize('NFC'))
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0c || codePoint === 0x0d || (codePoint >= 0x20 && codePoint !== 0x7f);
    })
    .join('');
  return cleanText
    .replace(/\r\n?/g, '\n')
    .replace(/\f/g, '\n\n')
    .replace(/[\t ]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function chunkDocumentText(text: string, options: ChunkOptions = DEFAULT_OPTIONS): TextChunk[] {
  const maxCharacters = Math.max(500, options.maxCharacters);
  const overlapCharacters = Math.min(Math.max(0, options.overlapCharacters), Math.floor(maxCharacters / 2));
  const chunks: TextChunk[] = [];
  let current = '';
  let section: string | undefined;
  let activeSection: string | undefined;

  const flush = () => {
    const content = current.trim();
    if (content) chunks.push({ chunkIndex: chunks.length, content, metadata: activeSection ? { section: activeSection } : {} });
  };

  const appendParagraph = (paragraph: string, paragraphSection?: string) => {
    const combined = current ? `${current}\n\n${paragraph}` : paragraph;
    if (combined.length <= maxCharacters) {
      current = combined;
      activeSection = paragraphSection ?? activeSection;
      return;
    }

    if (current) {
      flush();
      const overlap = current.slice(Math.max(0, current.length - overlapCharacters)).trim();
      current = overlap;
      activeSection = paragraphSection ?? activeSection;
    }

    if (paragraph.length <= maxCharacters) {
      current = current ? `${current}\n\n${paragraph}`.slice(-maxCharacters) : paragraph;
      activeSection = paragraphSection ?? activeSection;
      return;
    }

    let remaining = current ? `${current}\n${paragraph}` : paragraph;
    current = '';
    while (remaining.length > maxCharacters) {
      const boundary = findBoundary(remaining, maxCharacters);
      const piece = remaining.slice(0, boundary).trim();
      if (piece) chunks.push({ chunkIndex: chunks.length, content: piece, metadata: paragraphSection ? { section: paragraphSection } : {} });
      const tail = remaining.slice(Math.max(0, boundary - overlapCharacters), boundary).trim();
      remaining = `${tail}\n${remaining.slice(boundary).trimStart()}`;
    }
    current = remaining.trim();
    activeSection = paragraphSection ?? activeSection;
  };

  for (const rawParagraph of text.split(/\n{2,}/)) {
    const paragraph = rawParagraph.trim();
    if (!paragraph) continue;
    const heading = paragraph.match(/^#{1,6}\s+(.+)$/m);
    if (heading) section = heading[1].trim();
    appendParagraph(paragraph, section);
  }
  flush();

  return chunks.map((chunk, index) => ({ ...chunk, chunkIndex: index }));
}

function findBoundary(text: string, maxCharacters: number): number {
  const minimum = Math.floor(maxCharacters * 0.6);
  const candidates = ['\n\n', '\n', '. ', '? ', '! ', '; ', ', ', ' '];
  for (const candidate of candidates) {
    const boundary = text.lastIndexOf(candidate, maxCharacters);
    if (boundary >= minimum) return boundary + candidate.length;
  }
  return maxCharacters;
}
