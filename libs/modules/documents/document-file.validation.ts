import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { basename, extname } from 'node:path';

export const MAX_DOCUMENT_FILE_SIZE = 25 * 1024 * 1024;

export interface MemoryDocumentFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

export interface ValidatedDocumentFile {
  originalFilename: string;
  extension: '.pdf' | '.docx' | '.txt' | '.md' | '.markdown';
  mimeType: string;
}

export function validateDocumentFile(file: MemoryDocumentFile | undefined): ValidatedDocumentFile {
  if (!file || !Buffer.isBuffer(file.buffer)) throw new BadRequestException('A document file is required.');
  if (file.size < 1 || file.buffer.length < 1) throw new BadRequestException('The document is empty.');
  if (file.size > MAX_DOCUMENT_FILE_SIZE || file.buffer.length > MAX_DOCUMENT_FILE_SIZE) {
    throw new PayloadTooLargeException('Documents are limited to 25 MB.');
  }

  const originalFilename = Array.from(basename(file.originalname.replace(/\\/g, '/')))
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint >= 0x20 && codePoint !== 0x7f;
    })
    .join('')
    .trim();
  if (!originalFilename || Buffer.byteLength(originalFilename, 'utf8') > 255) {
    throw new BadRequestException('The document filename is invalid.');
  }

  const extension = extname(originalFilename).toLowerCase();
  if (extension === '.pdf') {
    validatePdf(file.buffer);
    return { originalFilename, extension, mimeType: 'application/pdf' };
  }
  if (extension === '.docx') {
    validateDocx(file.buffer);
    return {
      originalFilename,
      extension,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  if (extension === '.txt' || extension === '.md' || extension === '.markdown') {
    validateText(file.buffer);
    return { originalFilename, extension, mimeType: extension === '.txt' ? 'text/plain' : 'text/markdown' };
  }
  throw new BadRequestException('Only PDF, DOCX, TXT, and Markdown documents are supported.');
}

function validatePdf(buffer: Buffer): void {
  if (buffer.length < 12 || buffer.toString('ascii', 0, 5) !== '%PDF-') {
    throw new BadRequestException('The uploaded file is not a valid PDF.');
  }
  const tail = buffer.toString('latin1', Math.max(0, buffer.length - 2048));
  if (!tail.includes('%%EOF')) throw new BadRequestException('The uploaded PDF is incomplete.');
}

function validateDocx(buffer: Buffer): void {
  if (
    buffer.length < 22 ||
    buffer.readUInt32LE(0) !== 0x04034b50 ||
    !buffer.includes(Buffer.from('[Content_Types].xml')) ||
    !buffer.includes(Buffer.from('word/document.xml')) ||
    !buffer.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  ) {
    throw new BadRequestException('The uploaded file is not a valid DOCX document.');
  }
}

function validateText(buffer: Buffer): void {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new BadRequestException('Text documents must contain valid UTF-8 text.');
  }
  if (!text.trim() || Array.from(text).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x08 || codePoint === 0x0b || codePoint === 0x0c || (codePoint >= 0x0e && codePoint <= 0x1f);
  })) {
    throw new BadRequestException('The uploaded text document is empty or contains invalid control characters.');
  }
}
