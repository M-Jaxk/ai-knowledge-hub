import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PlatformRole, TenantStatus, UserStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AccessTokenClaims, AuthenticatedRequest } from './auth.types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    const parts = authorization?.trim().split(/\s+/) ?? [];
    const [scheme, token] = parts;
    if (parts.length !== 2 || scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedException();
    }

    let claims: AccessTokenClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessTokenClaims>(token, {
        secret: this.config.getOrThrow<string>('JWT_SECRET'),
        issuer: 'ai-knowledge-hub',
        audience: 'ai-knowledge-hub-api',
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException();
    }
    if (
      !claims ||
      typeof claims !== 'object' ||
      typeof claims.sub !== 'string' ||
      !(claims.tenantId === null || typeof claims.tenantId === 'string') ||
      !UUID_PATTERN.test(claims.sub) ||
      (claims.tenantId !== null && !UUID_PATTERN.test(claims.tenantId))
    ) {
      throw new UnauthorizedException();
    }

    const user = await this.prisma.user.findUnique({ where: { id: claims.sub } });
    if (!user || user.status !== UserStatus.ACTIVE) throw new UnauthorizedException();

    if (user.platformRole === PlatformRole.SUPER_ADMIN && !claims.tenantId) {
      request.user = {
        userId: user.id,
        email: user.email,
        name: user.name,
        platformRole: user.platformRole,
        tenantId: null,
        role: PlatformRole.SUPER_ADMIN,
      };
      return true;
    }
    if (!claims.tenantId) throw new UnauthorizedException();

    const membership = await this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: claims.tenantId, userId: user.id } },
      include: { tenant: true },
    });
    if (!membership || membership.tenant.status !== TenantStatus.ACTIVE) {
      throw new UnauthorizedException();
    }

    request.user = {
      userId: user.id,
      email: user.email,
      name: user.name,
      platformRole: user.platformRole,
      tenantId: membership.tenantId,
      role: user.platformRole === PlatformRole.SUPER_ADMIN ? PlatformRole.SUPER_ADMIN : membership.role,
    };
    return true;
  }
}
