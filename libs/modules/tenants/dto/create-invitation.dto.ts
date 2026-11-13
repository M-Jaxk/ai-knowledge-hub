import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { TenantRole } from '@prisma/client';
import { IsEmail, IsEnum, MaxLength } from 'class-validator';

export class CreateInvitationDto {
  @ApiProperty({ example: 'teammate@example.com' })
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ enum: TenantRole })
  @IsEnum(TenantRole)
  role!: TenantRole;
}
