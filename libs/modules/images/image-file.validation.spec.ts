import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { validateImageFile } from './image-file.validation';

describe('validateImageFile', () => {
  it('accepts supported image types based on filename and file signature', () => {
    assert.equal(
      validateImageFile({
        originalname: 'product.jpg',
        size: 3,
        buffer: Buffer.from([0xff, 0xd8, 0xff]),
      }).mimeType,
      'image/jpeg',
    );
    assert.equal(
      validateImageFile({
        originalname: 'product.png',
        size: 8,
        buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      }).mimeType,
      'image/png',
    );
    assert.equal(
      validateImageFile({
        originalname: 'product.webp',
        size: 12,
        buffer: Buffer.from('RIFFxxxxWEBP'),
      }).mimeType,
      'image/webp',
    );
  });

  it('rejects unsupported, mismatched, and oversized uploads', () => {
    assert.throws(
      () =>
        validateImageFile({
          originalname: 'script.svg',
          size: 4,
          buffer: Buffer.from('<svg'),
        }),
      BadRequestException,
    );
    assert.throws(
      () =>
        validateImageFile({
          originalname: 'spoofed.jpg',
          size: 8,
          buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        }),
      BadRequestException,
    );
    assert.throws(
      () =>
        validateImageFile({
          originalname: 'large.png',
          size: 10 * 1024 * 1024 + 1,
          buffer: Buffer.alloc(8, 1),
        }),
      PayloadTooLargeException,
    );
  });
});
