/**
 * API Endpoint: GET / POST /api/cms/alliances
 * Lista organizaciones aliadas del CMS con filtros por estado, vigencia y búsqueda,
 * o crea una nueva alianza aplicando calibración visual (`logo_scale`, `logo_brightness`),
 * permisos (`admin`, `dcc`, `director` y `delegate` de `RRPP`) y auditoría en `cms_audit_logs`.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import {
  createCmsAlliance,
  listCmsAlliances,
  type CmsAlliancesRepository,
} from '../../../../lib/cms/alliances-service';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../lib/cms/errors';

export async function handleGetCmsAlliances(
  request: Request,
  locals: Record<string, unknown>,
  repository?: CmsAlliancesRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    const url = new URL(request.url);
    const result = await listCmsAlliances(actor, url.searchParams, repository);
    return cmsJson(result, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handlePostCmsAlliance(
  request: Request,
  locals: Record<string, unknown>,
  repository?: CmsAlliancesRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    const payload = await readCmsJsonBody(request);
    const created = await createCmsAlliance(actor, payload, repository);
    return cmsJson({ data: created }, 201);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export const GET: APIRoute = async ({ request, locals }) =>
  handleGetCmsAlliances(request, locals as unknown as Record<string, unknown>);

export const POST: APIRoute = async ({ request, locals }) =>
  handlePostCmsAlliance(request, locals as unknown as Record<string, unknown>);
