import { Prisma } from '@prisma/client';

export interface AuthorizedSearchScope {
  tenantId: string;
  userId: string;
  role: string;
  isTenantAdministrator: boolean;
  documentIds?: string[];
}

export function documentIdFilter(documentIds?: string[]): Prisma.Sql {
  if (!documentIds?.length) return Prisma.empty;
  return Prisma.sql`AND c.document_id IN (${Prisma.join(documentIds.map((id) => Prisma.sql`${id}::uuid`))})`;
}

export function authorizationFilter(scope: AuthorizedSearchScope): Prisma.Sql {
  if (scope.isTenantAdministrator) return Prisma.empty;
  return Prisma.sql`
    AND (
      d.uploaded_by_id = ${scope.userId}::uuid
      OR EXISTS (
        SELECT 1
        FROM document_permissions p
        WHERE p.tenant_id = c.tenant_id
          AND p.document_id = c.document_id
          AND (
            (p.principal_type = 'USER' AND p.principal_id = ${scope.userId})
            OR (p.principal_type = 'ROLE' AND p.principal_id = ${scope.role})
          )
          AND p.permission IN ('READ', 'MANAGE')
      )
    )
  `;
}

/** Shared active-document predicates (excluding a leading WHERE). */
export function activeDocumentPredicates(scope: AuthorizedSearchScope): Prisma.Sql {
  return Prisma.sql`
    c.tenant_id = ${scope.tenantId}::uuid
    AND d.deleted_at IS NULL
    AND d.status = 'COMPLETED'
    AND c.document_version = d.version
    ${documentIdFilter(scope.documentIds)}
    ${authorizationFilter(scope)}
  `;
}
