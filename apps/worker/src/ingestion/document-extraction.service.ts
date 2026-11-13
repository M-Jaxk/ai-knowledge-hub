import { BadRequestException, Injectable } from '@nestjs/common';
import { DocxExtractor, MarkdownExtractor, PdfExtractor, TextExtractor } from './document-extractors';

@Injectable()
export class DocumentExtractionService {
  private readonly extractors = [
    new PdfExtractor(),
    new DocxExtractor(),
    new MarkdownExtractor(),
    new TextExtractor(),
  ];

  extract(mimeType: string, content: Buffer): Promise<string> {
    const extractor = this.extractors.find((candidate) => candidate.supports(mimeType));
    if (!extractor) throw new BadRequestException(`No document extractor supports ${mimeType}.`);
    return extractor.extract(content);
  }
}
