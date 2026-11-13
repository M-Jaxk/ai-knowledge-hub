import { BadRequestException } from '@nestjs/common';
import { inflateRawSync } from 'node:zlib';

export interface DocumentExtractor {
  supports(mimeType: string): boolean;
  extract(file: Buffer): Promise<string>;
}

export class TextExtractor implements DocumentExtractor {
  supports(mimeType: string): boolean {
    return mimeType === 'text/plain';
  }

  async extract(file: Buffer): Promise<string> {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(file);
    } catch {
      throw new BadRequestException('Text document is not valid UTF-8.');
    }
  }
}

export class MarkdownExtractor extends TextExtractor {
  override supports(mimeType: string): boolean {
    return mimeType === 'text/markdown';
  }
}

export class DocxExtractor implements DocumentExtractor {
  private static readonly DOCUMENT_XML = 'word/document.xml';
  private static readonly MAX_EXPANDED_BYTES = 50 * 1024 * 1024;

  supports(mimeType: string): boolean {
    return (
      mimeType ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
  }

  async extract(file: Buffer): Promise<string> {
    const documentXml = this.readDocumentXml(file).toString('utf8');
    const text = documentXml
      .replace(/<w:tab\b[^>]*\/?\s*>/gi, '\t')
      .replace(/<w:br\b[^>]*\/?\s*>/gi, '\n')
      .replace(/<\/w:p\s*>/gi, '\n\n')
      .replace(/<\/w:tr\s*>/gi, '\n')
      .replace(/<\/w:tc\s*>/gi, '\t')
      .replace(/<[^>]+>/g, '');
    return decodeXmlEntities(text);
  }

  private readDocumentXml(file: Buffer): Buffer {
    const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
    const endOffset = file.lastIndexOf(
      endSignature,
      Math.max(0, file.length - 22),
    );
    if (endOffset < 0 || endOffset + 22 > file.length) {
      throw new BadRequestException('The DOCX archive is incomplete.');
    }

    const entries = file.readUInt16LE(endOffset + 10);
    let directoryOffset = file.readUInt32LE(endOffset + 16);
    for (let index = 0; index < entries; index += 1) {
      if (
        directoryOffset + 46 > file.length ||
        file.readUInt32LE(directoryOffset) !== 0x02014b50
      ) {
        throw new BadRequestException('The DOCX archive is malformed.');
      }
      const flags = file.readUInt16LE(directoryOffset + 8);
      const method = file.readUInt16LE(directoryOffset + 10);
      const compressedSize = file.readUInt32LE(directoryOffset + 20);
      const nameLength = file.readUInt16LE(directoryOffset + 28);
      const extraLength = file.readUInt16LE(directoryOffset + 30);
      const commentLength = file.readUInt16LE(directoryOffset + 32);
      const localOffset = file.readUInt32LE(directoryOffset + 42);
      const name = file.toString(
        'utf8',
        directoryOffset + 46,
        directoryOffset + 46 + nameLength,
      );

      if (name === DocxExtractor.DOCUMENT_XML) {
        if (flags & 0x1)
          throw new BadRequestException(
            'Encrypted DOCX files are not supported.',
          );
        if (
          localOffset + 30 > file.length ||
          file.readUInt32LE(localOffset) !== 0x04034b50
        ) {
          throw new BadRequestException(
            'The DOCX document entry is malformed.',
          );
        }
        const localNameLength = file.readUInt16LE(localOffset + 26);
        const localExtraLength = file.readUInt16LE(localOffset + 28);
        const dataOffset =
          localOffset + 30 + localNameLength + localExtraLength;
        const dataEnd = dataOffset + compressedSize;
        if (dataEnd > file.length)
          throw new BadRequestException(
            'The DOCX document entry is truncated.',
          );
        const compressed = file.subarray(dataOffset, dataEnd);
        try {
          if (method === 0) return compressed;
          if (method === 8) {
            return inflateRawSync(compressed, {
              maxOutputLength: DocxExtractor.MAX_EXPANDED_BYTES,
            });
          }
        } catch {
          throw new BadRequestException(
            'The DOCX document could not be decompressed.',
          );
        }
        throw new BadRequestException(
          'This DOCX compression method is not supported.',
        );
      }

      directoryOffset += 46 + nameLength + extraLength + commentLength;
    }
    throw new BadRequestException(
      'The DOCX archive does not contain its document body.',
    );
  }
}

export class PdfExtractor implements DocumentExtractor {
  supports(mimeType: string): boolean {
    return mimeType === 'application/pdf';
  }

  async extract(file: Buffer): Promise<string> {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = getDocument({
      data: new Uint8Array(file),
      useSystemFonts: true,
    });

    try {
      const document = await loadingTask.promise;
      const pages: string[] = [];
      for (
        let pageNumber = 1;
        pageNumber <= document.numPages;
        pageNumber += 1
      ) {
        const page = await document.getPage(pageNumber);
        const content = await page.getTextContent();
        const text = content.items
          .flatMap((item) => {
            if (!('str' in item) || !item.str) return [];
            return [`${item.str}${item.hasEOL ? '\n' : ' '}`];
          })
          .join('')
          .replace(/[ \t]+\n/g, '\n')
          .trim();
        if (text) pages.push(text);
        page.cleanup();
      }

      const extracted = pages.join('\n\n').trim();
      if (!extracted) {
        throw new BadRequestException(
          'No readable text was found in this PDF. Scanned PDFs need OCR, which is not enabled.',
        );
      }
      return extracted;
    } finally {
      await loadingTask.destroy();
    }
  }
}

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (entity, name: string) => {
      if (name === 'amp') return '&';
      if (name === 'lt') return '<';
      if (name === 'gt') return '>';
      if (name === 'quot') return '"';
      if (name === 'apos') return "'";
      const codePoint = name.toLowerCase().startsWith('#x')
        ? Number.parseInt(name.slice(2), 16)
        : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(codePoint) && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : entity;
    },
  );
}
