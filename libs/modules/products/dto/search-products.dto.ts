import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const PRICE_PATTERN = /^\d{1,10}(?:\.\d{1,2})?$/;

export class SearchProductsDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  query?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  category?: string;

  @IsOptional()
  @Matches(PRICE_PATTERN)
  minPrice?: string;

  @IsOptional()
  @Matches(PRICE_PATTERN)
  maxPrice?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}
