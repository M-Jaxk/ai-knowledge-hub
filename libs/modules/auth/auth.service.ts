import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  PlatformRole,
  Prisma,
  TenantRole,
  TenantStatus,
  UserStatus,
} from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { AuthenticatedUser } from './auth.types';
import { PasswordHasherService } from './password-hasher.service';

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_DAYS = 30;

type SessionResult = {
  refreshToken: string;
  auth: {
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    user: { id: string; email: string; name: string; platformRole: PlatformRole };
    tenant: { id: string; name: string; slug: string; role: TenantRole } | null;
  };
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly passwordHasher: PasswordHasherService,
    private readonly config: ConfigService,
  ) {}

  async register(input: RegisterDto): Promise<SessionResult> {
    const passwordHash = await this.passwordHasher.hash(input.password);
    const slug = input.tenantSlug ?? this.slugify(input.tenantName);
    const refreshToken = randomBytes(48).toString('base64url');
    const now = new Date();

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const tenant = await tx.tenant.create({
          data: {
            name: input.tenantName,
            slug,
            status: TenantStatus.ACTIVE,
            settings: {
              limits: { maxUsers: 50, maxDocuments: 1000, maxStorageMb: 10240 },
              timezone: 'UTC',
              allowDocumentSharing: true,
            },
            memberships: {
              create: {
                role: TenantRole.TENANT_ADMIN,
                user: {
                  create: {
                    email: input.email,
                    name: input.name,
                    passwordHash,
                  },
                },
              },
            },
          },
          include: { memberships: { include: { user: true } } },
        });
        const user = tenant.memberships[0].user;
        await tx.refreshToken.create({
          data: {
            tokenHash: this.hashRefreshToken(refreshToken),
            userId: user.id,
            tenantId: tenant.id,
            expiresAt: this.refreshExpiry(now),
          },
        });
        return { tenant, membership: tenant.memberships[0], user };
      });

      return this.makeSession(
        result.user,
        result.tenant.id,
        { id: result.tenant.id, name: result.tenant.name, slug: result.tenant.slug, role: result.membership.role },
        refreshToken,
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('An account or organization with those details already exists');
      }
      throw error;
    }
  }

  async login(input: LoginDto): Promise<SessionResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      include: { memberships: { include: { tenant: true } } },
    });
    if (
      !user ||
      user.status !== UserStatus.ACTIVE ||
      !(await this.passwordHasher.verify(input.password, user.passwordHash))
    ) {
      throw new UnauthorizedException('Invalid email or password');
    }

    let tenant: { id: string; name: string; slug: string; role: TenantRole } | null = null;
    let tenantId: string | null = null;
    if (user.platformRole !== PlatformRole.SUPER_ADMIN) {
      const memberships = user.memberships.filter((membership) => membership.tenant.status === TenantStatus.ACTIVE);
      const membership = input.tenantSlug
        ? memberships.find((entry) => entry.tenant.slug === input.tenantSlug)
        : memberships.length === 1
          ? memberships[0]
          : undefined;
      if (memberships.length > 1 && !input.tenantSlug) {
        throw new BadRequestException('tenantSlug is required for accounts in multiple organizations');
      }
      if (!membership) throw new UnauthorizedException('Invalid email or password');
      tenantId = membership.tenantId;
      tenant = {
        id: membership.tenant.id,
        name: membership.tenant.name,
        slug: membership.tenant.slug,
        role: membership.role,
      };
    }

    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        tokenHash: this.hashRefreshToken(refreshToken),
        userId: user.id,
        tenantId,
        expiresAt: this.refreshExpiry(new Date()),
      },
    });
    return this.makeSession(user, tenantId, tenant, refreshToken);
  }

  async acceptInvitation(input: AcceptInvitationDto): Promise<SessionResult> {
    const invitation = await this.prisma.tenantInvitation.findUnique({
      where: { tokenHash: this.hashRefreshToken(input.invitationToken) },
      include: { tenant: true },
    });
    const now = new Date();
    if (
      !invitation || invitation.acceptedAt || invitation.expiresAt <= now ||
      invitation.tenant.status !== TenantStatus.ACTIVE
    ) {
      throw new UnauthorizedException('Invitation is invalid or expired');
    }
    const tenantSettings = invitation.tenant.settings as unknown as { limits?: { maxUsers?: number } };
    if (tenantSettings.limits?.maxUsers !== undefined) {
      const memberCount = await this.prisma.tenantMembership.count({
        where: { tenantId: invitation.tenantId },
      });
      if (memberCount >= tenantSettings.limits.maxUsers) {
        throw new ConflictException('The organization has reached its user limit');
      }
    }

    const passwordHash = await this.passwordHasher.hash(input.password);
    const refreshToken = randomBytes(48).toString('base64url');
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.tenantInvitation.updateMany({
          where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: now } },
          data: { acceptedAt: now },
        });
        if (claimed.count !== 1) throw new UnauthorizedException('Invitation is invalid or expired');
        if (tenantSettings.limits?.maxUsers !== undefined) {
          const memberCount = await tx.tenantMembership.count({
            where: { tenantId: invitation.tenantId },
          });
          if (memberCount >= tenantSettings.limits.maxUsers) {
            throw new ConflictException('The organization has reached its user limit');
          }
        }

        const createdUser = await tx.user.create({
          data: {
            email: invitation.email,
            name: input.name.trim(),
            passwordHash,
            memberships: {
              create: {
                role: invitation.role,
                tenant: { connect: { id: invitation.tenantId } },
              },
            },
          },
        });
        await tx.refreshToken.create({
          data: {
            tokenHash: this.hashRefreshToken(refreshToken),
            userId: createdUser.id,
            tenantId: invitation.tenantId,
            expiresAt: this.refreshExpiry(now),
          },
        });
        return createdUser;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      return this.makeSession(
        user,
        invitation.tenantId,
        {
          id: invitation.tenant.id,
          name: invitation.tenant.name,
          slug: invitation.tenant.slug,
          role: invitation.role,
        },
        refreshToken,
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('An account already exists for this invitation email');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException('Organization membership changed; accept the invitation again');
      }
      throw error;
    }
  }

  async refresh(rawToken: string): Promise<SessionResult> {
    if (!rawToken) throw new UnauthorizedException();
    const tokenHash = this.hashRefreshToken(rawToken);
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true, tenant: true },
    });
    if (!record) throw new UnauthorizedException();
    if (record.revokedAt) {
      await this.prisma.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException();
    }
    if (record.expiresAt <= new Date() || record.user.status !== UserStatus.ACTIVE) {
      await this.prisma.refreshToken.update({ where: { id: record.id }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException();
    }

    let tenant: { id: string; name: string; slug: string; role: TenantRole } | null = null;
    if (record.tenantId) {
      const membership = await this.prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: record.tenantId, userId: record.userId } },
        include: { tenant: true },
      });
      if (!membership || membership.tenant.status !== TenantStatus.ACTIVE) {
        await this.prisma.refreshToken.update({ where: { id: record.id }, data: { revokedAt: new Date() } });
        throw new UnauthorizedException();
      }
      tenant = {
        id: membership.tenant.id,
        name: membership.tenant.name,
        slug: membership.tenant.slug,
        role: membership.role,
      };
    } else if (record.user.platformRole !== PlatformRole.SUPER_ADMIN) {
      throw new UnauthorizedException();
    }

    const nextRefreshToken = randomBytes(48).toString('base64url');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const revoked = await tx.refreshToken.updateMany({
        where: { id: record.id, revokedAt: null },
        data: { revokedAt: now },
      });
      if (revoked.count !== 1) throw new UnauthorizedException();
      await tx.refreshToken.create({
        data: {
          tokenHash: this.hashRefreshToken(nextRefreshToken),
          userId: record.userId,
          tenantId: record.tenantId,
          expiresAt: this.refreshExpiry(now),
        },
      });
    });
    return this.makeSession(record.user, record.tenantId, tenant, nextRefreshToken);
  }

  async logout(rawToken?: string): Promise<void> {
    if (!rawToken) return;
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: this.hashRefreshToken(rawToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async current(user: AuthenticatedUser) {
    if (!user.tenantId) return { user: this.publicUser(user), tenant: null, role: user.role };
    const membership = await this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.userId } },
      include: { tenant: true },
    });
    if (!membership || membership.tenant.status !== TenantStatus.ACTIVE) throw new UnauthorizedException();
    return {
      user: this.publicUser(user),
      tenant: {
        id: membership.tenant.id,
        name: membership.tenant.name,
        slug: membership.tenant.slug,
        status: membership.tenant.status,
        settings: membership.tenant.settings,
        createdAt: membership.tenant.createdAt,
        updatedAt: membership.tenant.updatedAt,
      },
      role: membership.role,
    };
  }

  private async makeSession(
    user: { id: string; email: string; name: string; platformRole: PlatformRole },
    tenantId: string | null,
    tenant: { id: string; name: string; slug: string; role: TenantRole } | null,
    refreshToken: string,
  ): Promise<SessionResult> {
    const accessToken = await this.jwt.signAsync({ sub: user.id, tenantId });
    return {
      refreshToken,
      auth: {
        accessToken,
        tokenType: 'Bearer',
        expiresIn: ACCESS_TTL_SECONDS,
        user: { id: user.id, email: user.email, name: user.name, platformRole: user.platformRole },
        tenant,
      },
    };
  }

  private publicUser(user: AuthenticatedUser) {
    return { id: user.userId, email: user.email, name: user.name, platformRole: user.platformRole };
  }

  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private refreshExpiry(from: Date): Date {
    const configuredDays = this.config.get<number>('JWT_REFRESH_TTL_DAYS', REFRESH_TTL_DAYS);
    return new Date(from.getTime() + configuredDays * 24 * 60 * 60 * 1000);
  }

  private slugify(value: string): string {
    const slug = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80).replace(/-$/g, '');
    if (slug.length < 2) throw new BadRequestException('Organization name cannot be converted to a valid slug');
    return slug;
  }
}
