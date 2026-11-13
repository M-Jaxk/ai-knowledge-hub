import { SetMetadata } from '@nestjs/common';
import { PlatformRole, TenantRole } from '@prisma/client';

export const AUTH_ROLES_KEY = 'auth:roles';
export const Roles = (...roles: Array<TenantRole | PlatformRole>) => SetMetadata(AUTH_ROLES_KEY, roles);
