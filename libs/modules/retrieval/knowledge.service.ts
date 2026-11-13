import { ForbiddenException, Injectable } from '@nestjs/common';
import { PlatformRole, TenantRole } from '@prisma/client';
import { AuthenticatedUser } from '../auth/auth.types';
import { SearchKnowledgeDto } from './dto/search-knowledge.dto';
import { RetrievalService } from './retrieval.service';

@Injectable()
export class KnowledgeService {
  constructor(private readonly retrieval: RetrievalService) {}

  async search(user: AuthenticatedUser, input: SearchKnowledgeDto) {
    const tenantId = user.tenantId;
    if (!tenantId) throw new ForbiddenException('Select an active organization to search knowledge.');

    const detailed = await this.retrieval.retrieveDetailed({
      tenantId,
      userId: user.userId,
      role: String(user.role),
      isTenantAdministrator:
        user.platformRole === PlatformRole.SUPER_ADMIN || user.role === TenantRole.TENANT_ADMIN,
      query: input.query,
      topK: input.topK,
      documentIds: input.documentIds,
      mode: input.mode,
    });

    return {
      query: input.query.trim(),
      topK: input.topK,
      mode: detailed.metrics.mode,
      metrics: detailed.metrics,
      results: detailed.chunks,
    };
  }
}
