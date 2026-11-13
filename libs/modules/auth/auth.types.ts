import { PlatformRole, TenantRole } from '@prisma/client';
import type { Request } from 'express';

export interface AuthenticatedUser {
  userId: string;
  email: string;
  name: string;
  platformRole: PlatformRole;
  tenantId: string | null;
  role: TenantRole | PlatformRole;
}

export interface AccessTokenClaims {
  sub: string;
  tenantId: string | null;
  iat?: number;
  exp?: number;
  iss?: string;
  aud?: string | string[];
}

export type AuthenticatedRequest = Request & { user?: AuthenticatedUser };
