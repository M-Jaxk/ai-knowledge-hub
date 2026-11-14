import {
  BadRequestException,
  HttpException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { imageSize } from 'image-size';
import { extname, posix } from 'node:path';
import type { Entry, ZipFile } from 'yauzl';
import * as yauzl from 'yauzl';
import {
  validateImageFile,
  type ValidatedImageFile,
} from '../images/image-file.validation';
import type { MemoryProductImportFile } from './dto/product-import-files.dto';
import {
  MAX_PRODUCT_IMPORT_CSV_SIZE,
  MAX_PRODUCT_IMPORT_FILES,
  MAX_PRODUCT_IMPORT_IMAGE_SIZE,
  MAX_PRODUCT_IMPORT_TOTAL_IMAGE_SIZE,
  MAX_PRODUCT_IMPORT_ZIP_SIZE,
  MAX_PRODUCT_IMAGE_PIXELS,
} from './dto/product-import-files.dto';

const REQUIRED_COLUMNS = [
  'sku',
  'name',
  'description',
  'category',
  'price',
  'currency',
  'images',
] as const;
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PRICE_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;

export interface ProductImportRow {
  rowNumber: number;
  sku: string;
  name: string;
  description: string;
  category: string;
  price: string;
  currency: string;
  attributes: Record<string, string>;
  images: string[];
}

export interface ProductImportValidationError {
  row: number;
  sku?: string;
  message: string;
}

export interface ProductImportValidationResult {
  valid: boolean;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  errors: ProductImportValidationError[];
  warnings: string[];
  rows: ProductImportRow[];
}

export interface ValidatedZipImage {
  filename: string;
  bytes: number;
}

export interface ExtractedProductImportImage extends ValidatedImageFile {
  buffer: Buffer;
}

export interface ParsedProductImport {
  result: ProductImportValidationResult;
  csvFilename: string;
  zipFilename: string;
}

export function safeUploadFilename(name: string, fallback: string): string {
  const filename = name.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';
  if (
    !filename ||
    filename === '.' ||
    filename === '..' ||
    filename.includes('\0') ||
    Buffer.byteLength(filename, 'utf8') > 255
  ) {
    return fallback;
  }
  return filename;
}

export function extractProductImportSkus(buffer: Buffer): string[] {
  try {
    const records = parse(buffer.toString('utf8'), {
      bom: true,
      columns: (headers: string[]) =>
        headers.map((header) => header.trim().toLowerCase()),
      skip_empty_lines: true,
      trim: true,
      max_record_size: 100_000,
    }) as Array<Record<string, string>>;
    return records.map((record) => record.sku?.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export async function validateProductImportFiles(
  csvFile: MemoryProductImportFile,
  zipFile: MemoryProductImportFile,
  existingSkus: Set<string>,
): Promise<ParsedProductImport> {
  validateCsvUpload(csvFile);
  validateZipUpload(zipFile);
  const zipImages = await readAndValidateZip(zipFile.buffer);
  const csvFilename = safeUploadFilename(csvFile.originalname, 'products.csv');
  const zipFilename = safeUploadFilename(
    zipFile.originalname,
    'product-images.zip',
  );
  if (extname(csvFilename).toLowerCase() !== '.csv') {
    throw new BadRequestException(
      'The product data upload must be a CSV file.',
    );
  }
  if (extname(zipFilename).toLowerCase() !== '.zip') {
    throw new BadRequestException(
      'The product images upload must be a ZIP file.',
    );
  }

  const result = parseAndValidateCsv(csvFile.buffer, zipImages, existingSkus);
  return { result, csvFilename, zipFilename };
}

export async function extractProductImportImages(
  buffer: Buffer,
  requestedFilenames: string[],
): Promise<Map<string, ExtractedProductImportImage>> {
  const requested = new Set(
    requestedFilenames.map((filename) => filename.toLocaleLowerCase('en-US')),
  );
  const extracted = new Map<string, ExtractedProductImportImage>();
  const seen = new Set<string>();
  await new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(
      buffer,
      { lazyEntries: true, decodeStrings: true, validateEntrySizes: true },
      (error, zipFile) => {
        if (error || !zipFile) {
          reject(
            new BadRequestException('The staged image archive is malformed.'),
          );
          return;
        }
        let entryCount = 0;
        let totalSize = 0;
        let settled = false;
        const fail = (failure: Error) => {
          if (settled) return;
          settled = true;
          zipFile.close();
          reject(failure);
        };
        zipFile.on('error', fail);
        zipFile.on('entry', (entry: Entry) => {
          void (async () => {
            entryCount += 1;
            if (entryCount > MAX_PRODUCT_IMPORT_FILES) {
              throw new PayloadTooLargeException(
                `The ZIP archive cannot contain more than ${MAX_PRODUCT_IMPORT_FILES} files.`,
              );
            }
            const filename = validateZipEntryPath(entry.fileName);
            if (!filename) {
              zipFile.readEntry();
              return;
            }
            const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
            if ((unixMode & 0xf000) === 0xa000) {
              throw new BadRequestException(
                'Symbolic links are not allowed in ZIP files.',
              );
            }
            if (entry.uncompressedSize > MAX_PRODUCT_IMPORT_IMAGE_SIZE) {
              throw new PayloadTooLargeException(
                `ZIP image ${filename} exceeds the 10 MB per-image limit.`,
              );
            }
            totalSize += entry.uncompressedSize;
            if (totalSize > MAX_PRODUCT_IMPORT_TOTAL_IMAGE_SIZE) {
              throw new PayloadTooLargeException(
                'The uncompressed images cannot exceed 200 MB total.',
              );
            }
            const key = filename.toLocaleLowerCase('en-US');
            if (seen.has(key)) {
              throw new BadRequestException(
                `The staged ZIP archive contains duplicate filename ${filename}.`,
              );
            }
            seen.add(key);
            if (requested.has(key)) {
              const bytes = await readEntry(zipFile, entry);
              const validated = validateImageFile({
                buffer: bytes,
                size: bytes.length,
                originalname: filename,
              });
              if (extname(filename).toLowerCase() !== validated.extension) {
                throw new BadRequestException(
                  `ZIP image ${filename} has inconsistent file metadata.`,
                );
              }
              const dimensions = imageSize(bytes);
              if (
                !dimensions.width ||
                !dimensions.height ||
                dimensions.width * dimensions.height > MAX_PRODUCT_IMAGE_PIXELS
              ) {
                throw new BadRequestException(
                  `ZIP image ${filename} has unsupported dimensions.`,
                );
              }
              extracted.set(key, { ...validated, buffer: bytes });
            }
            zipFile.readEntry();
          })().catch((failure: unknown) => {
            fail(
              failure instanceof Error
                ? failure
                : new BadRequestException(
                    'The staged image archive is invalid.',
                  ),
            );
          });
        });
        zipFile.on('end', () => {
          if (settled) return;
          const missing = [...requested].filter(
            (filename) => !extracted.has(filename),
          );
          if (missing.length) {
            fail(
              new BadRequestException(
                `The staged archive is missing referenced images: ${missing.join(', ')}.`,
              ),
            );
            return;
          }
          settled = true;
          resolve();
        });
        zipFile.readEntry();
      },
    );
  });
  return extracted;
}

function validateCsvUpload(file: MemoryProductImportFile): void {
  if (!Buffer.isBuffer(file.buffer) || file.size !== file.buffer.length) {
    throw new BadRequestException('The CSV upload is invalid.');
  }
  if (!file.size) throw new BadRequestException('The CSV file is empty.');
  if (file.size > MAX_PRODUCT_IMPORT_CSV_SIZE) {
    throw new PayloadTooLargeException('The CSV file cannot exceed 5 MB.');
  }
}

function validateZipUpload(file: MemoryProductImportFile): void {
  if (!Buffer.isBuffer(file.buffer) || file.size !== file.buffer.length) {
    throw new BadRequestException('The ZIP upload is invalid.');
  }
  if (!file.size) throw new BadRequestException('The ZIP file is empty.');
  if (file.size > MAX_PRODUCT_IMPORT_ZIP_SIZE) {
    throw new PayloadTooLargeException('The ZIP file cannot exceed 100 MB.');
  }
  if (file.buffer.length < 4 || file.buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new BadRequestException('The image archive is not a valid ZIP file.');
  }
}

async function readAndValidateZip(
  buffer: Buffer,
): Promise<Map<string, ValidatedZipImage>> {
  return readZipImages(buffer);
}

function validateZipEntryPath(entryName: string): string | undefined {
  if (!entryName || entryName.includes('\0')) {
    throw new BadRequestException('The ZIP archive contains an invalid entry.');
  }
  const normalized = entryName.replace(/\\/g, '/');
  const segments = normalized.split('/');
  if (
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    segments.some((segment) => segment === '..' || segment === '.')
  ) {
    throw new BadRequestException(
      `Unsafe ZIP path rejected: ${entryName.slice(0, 200)}.`,
    );
  }
  if (normalized.endsWith('/')) return undefined;
  const filename = posix.basename(normalized);
  if (!filename) {
    throw new BadRequestException(
      'The ZIP archive contains an invalid filename.',
    );
  }
  return filename;
}

async function readZipImages(
  buffer: Buffer,
): Promise<Map<string, ValidatedZipImage>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      buffer,
      { lazyEntries: true, decodeStrings: true, validateEntrySizes: true },
      (error, zipFile) => {
        if (error || !zipFile) {
          reject(new BadRequestException('The image archive is malformed.'));
          return;
        }
        const images = new Map<string, ValidatedZipImage>();
        const duplicateNames = new Set<string>();
        let entryCount = 0;
        let totalSize = 0;
        let settled = false;
        const fail = (failure: Error) => {
          if (settled) return;
          settled = true;
          zipFile.close();
          const publicError =
            failure instanceof HttpException
              ? failure
              : /path|relative|absolute/i.test(failure.message)
                ? new BadRequestException('Unsafe ZIP path rejected.')
                : new BadRequestException('The image archive is malformed.');
          reject(publicError);
        };
        zipFile.on('error', fail);
        const processEntry = async (entry: Entry) => {
          entryCount += 1;
          if (entryCount > MAX_PRODUCT_IMPORT_FILES) {
            fail(
              new PayloadTooLargeException(
                `The ZIP archive cannot contain more than ${MAX_PRODUCT_IMPORT_FILES} files.`,
              ),
            );
            return;
          }
          const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
          if ((unixMode & 0xf000) === 0xa000) {
            fail(
              new BadRequestException(
                'Symbolic links are not allowed in ZIP files.',
              ),
            );
            return;
          }
          let filename: string | undefined;
          try {
            filename = validateZipEntryPath(entry.fileName);
            if (!filename) {
              zipFile.readEntry();
              return;
            }
            if (entry.uncompressedSize > MAX_PRODUCT_IMPORT_IMAGE_SIZE) {
              throw new PayloadTooLargeException(
                `ZIP image ${filename} exceeds the 10 MB per-image limit.`,
              );
            }
            totalSize += entry.uncompressedSize;
            if (totalSize > MAX_PRODUCT_IMPORT_TOTAL_IMAGE_SIZE) {
              throw new PayloadTooLargeException(
                'The uncompressed images cannot exceed 200 MB total.',
              );
            }
            const key = filename.toLocaleLowerCase('en-US');
            if (images.has(key) || duplicateNames.has(key)) {
              duplicateNames.add(key);
              zipFile.readEntry();
              return;
            }
            const bytes = await readEntry(zipFile, entry);
            const validated = validateImageFile({
              buffer: bytes,
              size: bytes.length,
              originalname: filename,
            });
            if (extname(filename).toLowerCase() !== validated.extension) {
              throw new BadRequestException(
                `ZIP image ${filename} has inconsistent file metadata.`,
              );
            }
            const dimensions = imageSize(bytes);
            if (
              !dimensions.width ||
              !dimensions.height ||
              dimensions.width * dimensions.height > MAX_PRODUCT_IMAGE_PIXELS
            ) {
              throw new BadRequestException(
                `ZIP image ${filename} has unsupported dimensions.`,
              );
            }
            images.set(key, { filename, bytes: bytes.length });
            zipFile.readEntry();
          } catch (error) {
            fail(
              error instanceof Error
                ? error
                : new BadRequestException(
                    `ZIP image ${filename ?? 'unknown'} is invalid.`,
                  ),
            );
          }
        };
        zipFile.on('entry', (entry: Entry) => {
          void processEntry(entry);
        });
        zipFile.on('end', () => {
          if (settled) return;
          if (duplicateNames.size) {
            fail(
              new BadRequestException(
                `The ZIP archive contains duplicate filenames: ${[...duplicateNames].join(', ')}.`,
              ),
            );
            return;
          }
          settled = true;
          resolve(images);
        });
        zipFile.readEntry();
      },
    );
  });
}

function readEntry(zipFile: ZipFile, entry: Entry): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(
          new BadRequestException(
            `Could not read ZIP image ${entry.fileName}.`,
          ),
        );
        return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      stream.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > MAX_PRODUCT_IMPORT_IMAGE_SIZE) {
          stream.destroy(
            new PayloadTooLargeException(
              `ZIP image ${entry.fileName} exceeds the 10 MB per-image limit.`,
            ),
          );
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', (streamError: Error) => reject(streamError));
      stream.on('end', () => {
        if (length !== entry.uncompressedSize) {
          reject(
            new BadRequestException(
              `ZIP image ${entry.fileName} is truncated.`,
            ),
          );
          return;
        }
        resolve(Buffer.concat(chunks, length));
      });
    });
  });
}

function parseAndValidateCsv(
  buffer: Buffer,
  zipImages: Map<string, ValidatedZipImage>,
  existingSkus: Set<string>,
): ProductImportValidationResult {
  const text = buffer.toString('utf8');
  if (text.includes('\uFFFD')) {
    return invalidCsvResult('CSV must use valid UTF-8 encoding.');
  }
  let parsed: Array<{
    record: Record<string, string>;
    info: { lines: number };
  }>;
  try {
    parsed = parse(text, {
      bom: true,
      columns: (headers: string[]) =>
        headers.map((header) => header.trim().toLowerCase()),
      skip_empty_lines: true,
      trim: true,
      info: true,
      max_record_size: 100_000,
    }) as typeof parsed;
  } catch (error) {
    return invalidCsvResult(
      error instanceof Error
        ? `Invalid CSV: ${error.message}`
        : 'Invalid CSV format.',
    );
  }
  if (!parsed.length)
    return invalidCsvResult(
      'CSV must include a header and at least one product row.',
    );
  const columns = Object.keys(parsed[0]?.record ?? {});
  const missing = REQUIRED_COLUMNS.filter(
    (column) => !columns.includes(column),
  );
  if (missing.length) {
    return invalidCsvResult(
      `Missing required CSV columns: ${missing.join(', ')}.`,
    );
  }

  const errors: ProductImportValidationError[] = [];
  const validRows: ProductImportRow[] = [];
  const seenSkus = new Set<string>();
  const referencedImages = new Set<string>();
  const rowValidity: boolean[] = [];
  for (const { record, info } of parsed) {
    const rowNumber = Math.max(2, info.lines);
    const sku = record.sku?.trim() ?? '';
    const rowErrors: string[] = [];
    if (!SKU_PATTERN.test(sku))
      rowErrors.push(
        'SKU is required and must be at most 100 valid characters.',
      );
    if (!record.name?.trim()) rowErrors.push('Name is required.');
    if (!record.description?.trim()) rowErrors.push('Description is required.');
    if (!record.category?.trim()) rowErrors.push('Category is required.');
    if (!PRICE_PATTERN.test(record.price ?? '') || Number(record.price) <= 0) {
      rowErrors.push(
        'Price must be greater than zero with at most two decimal places.',
      );
    }
    if (!CURRENCY_PATTERN.test(record.currency ?? '')) {
      rowErrors.push('Currency must be a three-letter ISO currency code.');
    }
    const normalizedSku = sku.toLocaleUpperCase('en-US');
    if (normalizedSku && seenSkus.has(normalizedSku)) {
      rowErrors.push(`Duplicate SKU ${sku} in this CSV.`);
    }
    if (normalizedSku) seenSkus.add(normalizedSku);
    if (normalizedSku && existingSkus.has(normalizedSku)) {
      rowErrors.push(`SKU ${sku} already exists in this organization.`);
    }

    const imageNames = (record.images ?? '')
      .split('|')
      .map((image) => image.trim())
      .filter(Boolean);
    const rowImageNames = new Set<string>();
    for (const imageName of imageNames) {
      if (
        imageName.includes('/') ||
        imageName.includes('\\') ||
        imageName === '.' ||
        imageName === '..'
      ) {
        rowErrors.push(`Image reference ${imageName} must be a filename only.`);
        continue;
      }
      const key = imageName.toLocaleLowerCase('en-US');
      if (rowImageNames.has(key)) {
        rowErrors.push(
          `Image ${imageName} is referenced more than once in this row.`,
        );
      }
      rowImageNames.add(key);
      referencedImages.add(key);
      if (!zipImages.has(key)) {
        rowErrors.push(`Image ${imageName} not found in ZIP archive.`);
      }
    }
    if (rowErrors.length) {
      rowValidity.push(false);
      errors.push(
        ...rowErrors.map((message) => ({ row: rowNumber, sku, message })),
      );
      continue;
    }
    rowValidity.push(true);
    const attributes = Object.fromEntries(
      columns
        .filter(
          (column) =>
            !REQUIRED_COLUMNS.includes(
              column as (typeof REQUIRED_COLUMNS)[number],
            ),
        )
        .map((column) => [column, record[column] ?? '']),
    );
    validRows.push({
      rowNumber,
      sku,
      name: record.name.trim(),
      description: record.description.trim(),
      category: record.category.trim(),
      price: record.price.trim(),
      currency: record.currency.toUpperCase(),
      attributes,
      images: imageNames,
    });
  }
  const warnings = [...zipImages.entries()]
    .filter(([key]) => !referencedImages.has(key))
    .map(([, image]) => `Unreferenced image ignored: ${image.filename}`);
  const totalRows = parsed.length;
  const invalidRows = rowValidity.filter((valid) => !valid).length;
  return {
    valid: invalidRows === 0,
    totalRows,
    validRows: validRows.length,
    invalidRows,
    errors,
    warnings,
    rows: validRows,
  };
}

function invalidCsvResult(message: string): ProductImportValidationResult {
  return {
    valid: false,
    totalRows: 0,
    validRows: 0,
    invalidRows: 0,
    errors: [{ row: 1, message }],
    warnings: [],
    rows: [],
  };
}
