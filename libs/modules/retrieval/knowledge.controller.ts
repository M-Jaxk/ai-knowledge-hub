import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenantRole } from '@prisma/client';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { SearchKnowledgeDto } from './dto/search-knowledge.dto';
import { KnowledgeService } from './knowledge.service';

const ALL_TENANT_ROLES = [TenantRole.TENANT_ADMIN, TenantRole.MANAGER, TenantRole.EMPLOYEE, TenantRole.VIEWER] as const;

@ApiTags('knowledge')
@ApiBearerAuth()
@Controller('knowledge')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles(...ALL_TENANT_ROLES)
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Post('search')
  @ApiOkResponse({ description: 'Authorized document chunks ranked by semantic similarity' })
  @ApiOperation({ summary: 'Semantic search over the authenticated organization knowledge base' })
  search(@CurrentUser() user: AuthenticatedUser, @Body() input: SearchKnowledgeDto) {
    return this.knowledge.search(user, input);
  }
}
