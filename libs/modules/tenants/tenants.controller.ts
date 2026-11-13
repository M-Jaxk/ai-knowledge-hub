import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformRole, TenantRole } from '@prisma/client';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { CreateInvitationDto } from './dto/create-invitation.dto';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { TenantsService } from './tenants.service';

@ApiTags('tenants')
@ApiBearerAuth()
@Controller('tenants')
@UseGuards(AccessTokenGuard, RolesGuard)
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Get('current/usage')
  @Roles(TenantRole.TENANT_ADMIN, TenantRole.MANAGER, TenantRole.EMPLOYEE, TenantRole.VIEWER)
  @ApiOperation({ summary: 'Retrieve the authenticated user organization usage' })
  @ApiOkResponse({ description: 'Current organization usage' })
  currentUsage(@CurrentUser() user: AuthenticatedUser) {
    return this.tenants.getCurrentUsage(user);
  }

  @Get('current')
  @Roles(TenantRole.TENANT_ADMIN, TenantRole.MANAGER, TenantRole.EMPLOYEE, TenantRole.VIEWER)
  @ApiOperation({ summary: 'Retrieve the authenticated user organization' })
  @ApiOkResponse({ description: 'Current organization details' })
  current(@CurrentUser() user: AuthenticatedUser) {
    return this.tenants.getCurrent(user);
  }

  @Patch('current')
  @Roles(TenantRole.TENANT_ADMIN)
  @ApiOperation({ summary: 'Update the authenticated user organization' })
  @ApiOkResponse({ description: 'Current organization updated' })
  updateCurrent(@CurrentUser() user: AuthenticatedUser, @Body() input: UpdateTenantDto) {
    return this.tenants.updateCurrent(user, input);
  }

  @Post('current/invitations')
  @Roles(TenantRole.TENANT_ADMIN)
  @ApiOperation({ summary: 'Create an email-bound, single-use invitation for a tenant role' })
  @ApiCreatedResponse({ description: 'Invitation token and expiration' })
  createCurrentInvitation(@CurrentUser() user: AuthenticatedUser, @Body() input: CreateInvitationDto) {
    return this.tenants.createCurrentInvitation(user, input);
  }

  @Get()
  @Roles(PlatformRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'List the 100 most recently created tenants (platform admin)' })
  @ApiOkResponse({ description: 'Tenant list' })
  list() {
    return this.tenants.list();
  }

  @Post()
  @Roles(PlatformRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Create a tenant (platform admin)' })
  @ApiCreatedResponse({ description: 'Tenant created' })
  create(@Body() input: CreateTenantDto) {
    return this.tenants.create(input);
  }

  @Post(':id/invitations')
  @Roles(PlatformRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Invite a user to a tenant (platform admin)' })
  @ApiCreatedResponse({ description: 'Invitation token and expiration' })
  createInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CreateInvitationDto,
  ) {
    return this.tenants.createInvitation(user, id, input);
  }

  @Get(':id/usage')
  @Roles(PlatformRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Retrieve any tenant usage (platform admin)' })
  @ApiOkResponse({ description: 'Tenant usage' })
  usage(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenants.getUsage(id);
  }

  @Get(':id')
  @Roles(PlatformRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Retrieve a tenant by UUID (platform admin)' })
  @ApiOkResponse({ description: 'Tenant details' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenants.get(id);
  }

  @Patch(':id')
  @Roles(PlatformRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Update a tenant by UUID (platform admin)' })
  @ApiOkResponse({ description: 'Tenant updated' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateTenantDto) {
    return this.tenants.update(id, input);
  }
}
