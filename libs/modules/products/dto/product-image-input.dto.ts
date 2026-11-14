import { IsBoolean, IsOptional, IsUrl, MaxLength } from 'class-validator';

export class ProductImageInputDto {
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(2048)
  imageUrl!: string;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}
