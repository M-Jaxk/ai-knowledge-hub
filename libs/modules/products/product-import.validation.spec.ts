import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import {
  extractProductImportImages,
  validateProductImportFiles,
} from './product-import.validation';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT7sAAAAASUVORK5CYII=',
  'base64',
);

function createZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localRecords: Buffer[] = [];
  const centralRecords: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    localRecords.push(local, entry.data);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    name.copy(central, 46);
    centralRecords.push(central);
    localOffset += local.length + entry.data.length;
  }
  const centralDirectory = Buffer.concat(centralRecords);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localRecords, centralDirectory, end]);
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function files(
  csv: string,
  zipEntries: Array<{ name: string; data: Buffer }> = [
    { name: 'bag-front.png', data: PNG },
  ],
) {
  const csvBuffer = Buffer.from(csv);
  const zipBuffer = createZip(zipEntries);
  return {
    csvFile: {
      buffer: csvBuffer,
      size: csvBuffer.length,
      originalname: 'products.csv',
    },
    zipFile: {
      buffer: zipBuffer,
      size: zipBuffer.length,
      originalname: 'images.zip',
    },
  };
}

const header = 'sku,name,description,category,price,currency,color,images\n';

describe('product import validation', () => {
  it('extracts referenced images while preserving basename-based matching', async () => {
    const extracted = await extractProductImportImages(
      createZip([{ name: 'catalog/bag-front.png', data: PNG }]),
      ['bag-front.png'],
    );

    assert.equal(extracted.get('bag-front.png')?.mimeType, 'image/png');
    assert.deepEqual(extracted.get('bag-front.png')?.buffer, PNG);
  });

  it('validates CSV rows against ZIP images without creating products', async () => {
    const upload = files(
      `${header}BAG001,"Leather Handbag","Classic, durable bag",Bags,59.99,USD,Black,bag-front.png\n`,
    );
    const result = await validateProductImportFiles(
      upload.csvFile,
      upload.zipFile,
      new Set(),
    );

    assert.equal(result.result.valid, true);
    assert.equal(result.result.totalRows, 1);
    assert.equal(result.result.validRows, 1);
    assert.equal(result.result.rows[0]?.rowNumber, 2);
    assert.equal(result.result.rows[0]?.attributes.color, 'Black');
    assert.deepEqual(result.result.rows[0]?.images, ['bag-front.png']);
  });

  it('reports duplicate SKUs, existing SKUs, invalid values, and missing images per row', async () => {
    const upload = files(
      `${header}BAG001,Leather Bag,Description,Bags,59.99,USD,Black,missing.png\n` +
        'BAG001,Another Bag,Description,Bags,59.99,USD,Blue,bag-front.png\n' +
        'OLD001,Old Bag,Description,Bags,0,US,Red,bag-front.png\n',
    );
    const result = await validateProductImportFiles(
      upload.csvFile,
      upload.zipFile,
      new Set(['OLD001']),
    );

    assert.equal(result.result.valid, false);
    assert.equal(result.result.invalidRows, 3);
    assert.ok(
      result.result.errors.some(
        (error) => error.row === 2 && error.message.includes('not found'),
      ),
    );
    assert.ok(
      result.result.errors.some(
        (error) => error.row === 3 && error.message.includes('Duplicate SKU'),
      ),
    );
    assert.ok(
      result.result.errors.some(
        (error) => error.row === 4 && error.message.includes('already exists'),
      ),
    );
    assert.ok(
      result.result.errors.some(
        (error) => error.row === 4 && error.message.includes('Price'),
      ),
    );
  });

  it('rejects unsafe ZIP paths and duplicate image basenames', async () => {
    const unsafe = files(
      `${header}BAG001,Leather Bag,Description,Bags,59.99,USD,Black,bag-front.png\n`,
      [{ name: '../bag-front.png', data: PNG }],
    );
    await assert.rejects(
      validateProductImportFiles(unsafe.csvFile, unsafe.zipFile, new Set()),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes('Unsafe ZIP path'),
    );

    const duplicate = files(
      `${header}BAG001,Leather Bag,Description,Bags,59.99,USD,Black,bag-front.png\n`,
      [
        { name: 'front/bag-front.png', data: PNG },
        { name: 'side/bag-front.png', data: PNG },
      ],
    );
    await assert.rejects(
      validateProductImportFiles(
        duplicate.csvFile,
        duplicate.zipFile,
        new Set(),
      ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes('duplicate filenames'),
    );
  });
});
