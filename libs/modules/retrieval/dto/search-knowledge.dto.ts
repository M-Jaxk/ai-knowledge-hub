import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class SearchKnowledgeDto {
  @ApiProperty({ example: 'How does our deployment process work?' })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  query!: string;

  @ApiPropertyOptional({ default: 5, minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  topK = 5;

  @ApiPropertyOptional({
    enum: ['semantic', 'keyword', 'hybrid'],
    default: 'hybrid',
    description: 'Retrieval strategy. Defaults to server RETRIEVAL_MODE when omitted.',
  })
  @IsOptional()
  @IsIn(['semantic', 'keyword', 'hybrid'])
  mode?: 'semantic' | 'keyword' | 'hybrid';

  @ApiPropertyOptional({ type: [String], description: 'Optional document ID filter' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  documentIds?: string[];
}
