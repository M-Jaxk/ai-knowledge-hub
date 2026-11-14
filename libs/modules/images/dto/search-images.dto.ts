import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class SearchImagesDto {
  @ApiProperty({ example: 'red bicycle parked outside', maxLength: 1000 })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  query!: string;

  @ApiProperty({ default: 10, minimum: 1, maximum: 50 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  topK = 10;
}
