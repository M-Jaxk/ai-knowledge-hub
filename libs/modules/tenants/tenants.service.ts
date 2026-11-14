import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TenantRole, TenantStatus } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { CreateInvitationDto } from './dto/create-invitation.dto';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { TenantSettingsDto } from './dto/tenant-settings.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';

const DEFAULT_SETTINGS: TenantSettingsDto = {
  limits: { maxUsers: 50, maxDocuments: 1000, maxStorageMb: 10240 },
  timezone: 'UTC',
  allowDocumentSharing: true,
};

@Injectable()
export class TenantsService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async create(input: CreateTenantDto) {
    const slug = input.slug ?? this.slugify(input.name);
    try {
      return await this.prisma.tenant.create({
        data: {
          name: input.name.trim(),
          slug,
          status: input.status ?? TenantStatus.ACTIVE,
          settings: this.toJson(input.settings ?? DEFAULT_SETTINGS),
        },
      });
    } catch (error) {
      this.rethrowKnownError(error);
    }
  }

  async get(id: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');
    return tenant;
  }

  async getCurrent(user: AuthenticatedUser) {
    if (!user.tenantId)
      throw new ForbiddenException('No organization is selected');
    return this.get(user.tenantId);
  }

  async updateCurrent(user: AuthenticatedUser, input: UpdateTenantDto) {
    if (!user.tenantId)
      throw new ForbiddenException('No organization is selected');
    if (input.status !== undefined)
      throw new ForbiddenException(
        'Only platform administrators can change tenant status',
      );
    return this.update(user.tenantId, input);
  }

  async getCurrentUsage(user: AuthenticatedUser) {
    if (!user.tenantId)
      throw new ForbiddenException('No organization is selected');
    return this.getUsage(user.tenantId);
  }

  async createCurrentInvitation(
    user: AuthenticatedUser,
    input: CreateInvitationDto,
  ) {
    if (!user.tenantId)
      throw new ForbiddenException('No organization is selected');
    if (input.role === TenantRole.TENANT_ADMIN) {
      throw new ForbiddenException(
        'Tenant administrators cannot invite another tenant administrator',
      );
    }
    return this.createInvitation(user, user.tenantId, input);
  }

  async createInvitation(
    user: AuthenticatedUser,
    tenantId: string,
    input: CreateInvitationDto,
  ) {
    const tenant = await this.get(tenantId);
    if (tenant.status !== TenantStatus.ACTIVE)
      throw new ForbiddenException('Disabled organizations cannot be invited');
    const existingUser = await this.prisma.user.findUnique({
      where: { email: input.email },
    });
    if (existingUser)
      throw new ConflictException('An account already exists for this email');

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const invitation = await this.prisma.tenantInvitation.create({
      data: {
        tokenHash: createHash('sha256').update(token).digest('hex'),
        email: input.email,
        tenantId,
        role: input.role,
        createdById: user.userId,
        expiresAt,
      },
    });
    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      token,
      expiresAt: invitation.expiresAt,
    };
  }

  async update(id: string, input: UpdateTenantDto) {
    await this.get(id);
    const data: Prisma.TenantUpdateInput = {};
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.slug !== undefined) data.slug = input.slug;
    if (input.status !== undefined) data.status = input.status;
    if (input.settings !== undefined) {
      data.settings = this.toJson(this.mergeSettings(input.settings));
    }

    try {
      return await this.prisma.tenant.update({ where: { id }, data });
    } catch (error) {
      this.rethrowKnownError(error);
    }
  }

  async getUsage(id: string) {
    const tenant = await this.get(id);
    const settings = tenant.settings as unknown as TenantSettingsDto;
    const users = await this.prisma.tenantMembership.count({
      where: { tenantId: tenant.id },
    });
    const [documents, images, storage, imageStorage] = await Promise.all([
      this.prisma.document.count({
        where: { tenantId: tenant.id, deletedAt: null },
      }),
      this.prisma.imageAsset.count({ where: { tenantId: tenant.id } }),
      this.prisma.document.aggregate({
        where: { tenantId: tenant.id, deletedAt: null },
        _sum: { fileSize: true },
      }),
      this.prisma.imageAsset.aggregate({
        where: { tenantId: tenant.id },
        _sum: { fileSize: true },
      }),
    ]);
    return {
      tenantId: tenant.id,
      status: tenant.status,
      usage: {
        users,
        documents,
        images,
        storageBytes: Number(
          (storage._sum.fileSize ?? 0n) + (imageStorage._sum.fileSize ?? 0n),
        ),
      },
      limits: settings.limits,
      usageTracking:
        'Document, image, and combined storage usage are calculated from active organization assets.',
    };
  }

  private mergeSettings(input: Partial<TenantSettingsDto>): TenantSettingsDto {
    return {
      ...DEFAULT_SETTINGS,
      ...input,
      limits: { ...DEFAULT_SETTINGS.limits, ...input.limits },
    };
  }

  private slugify(value: string): string {
    const slug = value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80)
      .replace(/-$/g, '');
    if (slug.length < 2)
      throw new BadRequestException(
        'Tenant name cannot be converted to a valid slug',
      );
    return slug;
  }

  private toJson(value: object): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private rethrowKnownError(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException('A tenant with this slug already exists');
    }
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2025'
    ) {
      throw new NotFoundException('Tenant not found');
    }
    throw error;
  }
}
