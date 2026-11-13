import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class TenantLimitsDto {
  @ApiProperty({ minimum: 1, maximum: 100000 })
  @IsInt()
  @Min(1)
  @Max(100000)
  maxUsers = 50;

  @ApiProperty({ minimum: 1, maximum: 1000000 })
  @IsInt()
  @Min(1)
  @Max(1000000)
  maxDocuments = 1000;

  @ApiProperty({ minimum: 1, maximum: 1048576 })
  @IsInt()
  @Min(1)
  @Max(1048576)
  maxStorageMb = 10240;
}

export class TenantSettingsDto {
  @ApiProperty({ type: TenantLimitsDto })
  @ValidateNested()
  @Type(() => TenantLimitsDto)
  limits = new TenantLimitsDto();

  @ApiPropertyOptional({ default: 'UTC', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  allowDocumentSharing?: boolean;
}
