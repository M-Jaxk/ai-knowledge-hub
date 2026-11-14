import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { AuthenticatedUser } from '../auth/auth.types';
import {
  ProductImportFiles,
  requireProductImportFiles,
} from './dto/product-import-files.dto';
import {
  extractProductImportSkus,
  ParsedProductImport,
  ProductImportValidationResult,
  validateProductImportFiles,
} from './product-import.validation';

@Injectable()
export class ProductImportValidationService {
  constructor(private readonly prisma: PrismaService) {}

  async validate(
    user: AuthenticatedUser,
    input: ProductImportFiles | undefined,
  ): Promise<ProductImportValidationResult> {
    return (await this.validateDetailed(user, input)).result;
  }

  async validateDetailed(
    user: AuthenticatedUser,
    input: ProductImportFiles | undefined,
  ): Promise<ParsedProductImport> {
    const tenantId = this.requireTenant(user);
    const { csvFile, zipFile } = requireProductImportFiles(input);
    const skuTokens = extractProductImportSkus(csvFile.buffer);
    const existing = skuTokens.length
      ? await this.prisma.product.findMany({
          where: { tenantId, sku: { in: [...new Set(skuTokens)] } },
          select: { sku: true },
        })
      : [];
    return validateProductImportFiles(
      csvFile,
      zipFile,
      new Set(
        existing.map((product) => product.sku.toLocaleUpperCase('en-US')),
      ),
    );
  }

  private requireTenant(user: AuthenticatedUser): string {
    if (!user.tenantId) {
      throw new ForbiddenException(
        'Select an active organization to validate product imports.',
      );
    }
    return user.tenantId;
  }
}
