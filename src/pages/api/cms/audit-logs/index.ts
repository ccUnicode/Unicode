/**
 * API Endpoint: GET /api/cms/audit-logs
 * Consulta paginada de trazabilidad editorial en `public.cms_audit_logs`,
 * filtrable por `entity_type`, `entity_id`, `action` y `area_scope`.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { listCmsAuditLogs } from '../../../../lib/cms/audit-service';
import { cmsJson, handleCmsApiError } from '../../../../lib/cms/errors';

export const GET: APIRoute = async ({ request, locals }) => {
  try {
    const actor = await resolveCmsActor(request, locals as unknown as Record<string, unknown>);
    const url = new URL(request.url);
    const result = await listCmsAuditLogs(actor, url.searchParams);
    return cmsJson(result, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
};
