import { DocumentPermissionLevel, DocumentPermissionPrincipalType } from '@prisma/client';
import { IsEnum, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateDocumentPermissionDto {
  @IsEnum(DocumentPermissionPrincipalType)
  principalType!: DocumentPermissionPrincipalType;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  principalId!: string;

  @IsEnum(DocumentPermissionLevel)
  permission!: DocumentPermissionLevel;
}
