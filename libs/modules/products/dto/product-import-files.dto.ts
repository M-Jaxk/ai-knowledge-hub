import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';

export const MAX_PRODUCT_IMPORT_CSV_SIZE = 5 * 1024 * 1024;
export const MAX_PRODUCT_IMPORT_ZIP_SIZE = 100 * 1024 * 1024;
export const MAX_PRODUCT_IMPORT_FILES = 500;
export const MAX_PRODUCT_IMPORT_IMAGE_SIZE = 10 * 1024 * 1024;
export const MAX_PRODUCT_IMPORT_TOTAL_IMAGE_SIZE = 200 * 1024 * 1024;
export const MAX_PRODUCT_IMAGE_PIXELS = 40_000_000;

export interface MemoryProductImportFile {
  buffer: Buffer;
  originalname: string;
  size: number;
  mimetype?: string;
}

export interface ProductImportFiles {
  csvFile?: MemoryProductImportFile;
  zipFile?: MemoryProductImportFile;
}

export type ProductImportRequest = Request & {
  files?: {
    csvFile?: MemoryProductImportFile[];
    zipFile?: MemoryProductImportFile[];
  };
};

export function requireProductImportFiles(
  files: ProductImportFiles | undefined,
): { csvFile: MemoryProductImportFile; zipFile: MemoryProductImportFile } {
  if (!files?.csvFile || !files.zipFile) {
    throw new BadRequestException(
      'Both csvFile and zipFile uploads are required.',
    );
  }
  return { csvFile: files.csvFile, zipFile: files.zipFile };
}

export function getProductImportFiles(
  request: ProductImportRequest,
): ProductImportFiles {
  return {
    csvFile: request.files?.csvFile?.[0],
    zipFile: request.files?.zipFile?.[0],
  };
}
