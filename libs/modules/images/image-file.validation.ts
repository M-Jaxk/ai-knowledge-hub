import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { basename, extname } from 'node:path';

export const MAX_IMAGE_FILE_SIZE = 10 * 1024 * 1024;

export interface MemoryImageFile {
  buffer: Buffer;
  originalname: string;
  size: number;
  mimetype?: string;
}

export interface ValidatedImageFile {
  originalFilename: string;
  extension: '.jpg' | '.jpeg' | '.png' | '.webp';
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export function validateImageFile(
  file: MemoryImageFile | undefined,
): ValidatedImageFile {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    throw new BadRequestException('An image file is required.');
  }
  if (file.size < 1 || file.buffer.length < 1) {
    throw new BadRequestException('The image file is empty.');
  }
  if (
    file.size > MAX_IMAGE_FILE_SIZE ||
    file.buffer.length > MAX_IMAGE_FILE_SIZE
  ) {
    throw new PayloadTooLargeException('Images are limited to 10 MB.');
  }

  const originalFilename = Array.from(
    basename(file.originalname.replace(/\\/g, '/')),
  )
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint >= 0x20 && codePoint !== 0x7f;
    })
    .join('')
    .trim();
  if (!originalFilename || Buffer.byteLength(originalFilename, 'utf8') > 255) {
    throw new BadRequestException('The image filename is invalid.');
  }

  const extension = extname(originalFilename).toLowerCase();
  if (extension === '.jpg' || extension === '.jpeg') {
    if (
      file.buffer.length < 3 ||
      file.buffer[0] !== 0xff ||
      file.buffer[1] !== 0xd8 ||
      file.buffer[2] !== 0xff
    ) {
      throw new BadRequestException(
        'The uploaded file is not a valid JPEG image.',
      );
    }
    return { originalFilename, extension, mimeType: 'image/jpeg' };
  }
  if (extension === '.png') {
    if (
      !file.buffer
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ) {
      throw new BadRequestException(
        'The uploaded file is not a valid PNG image.',
      );
    }
    return { originalFilename, extension, mimeType: 'image/png' };
  }
  if (extension === '.webp') {
    if (
      file.buffer.toString('ascii', 0, 4) !== 'RIFF' ||
      file.buffer.toString('ascii', 8, 12) !== 'WEBP'
    ) {
      throw new BadRequestException(
        'The uploaded file is not a valid WebP image.',
      );
    }
    return { originalFilename, extension, mimeType: 'image/webp' };
  }
  throw new BadRequestException(
    'Only JPEG, PNG, and WebP images are supported.',
  );
}
