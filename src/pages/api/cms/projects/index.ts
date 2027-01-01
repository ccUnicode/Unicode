/**
 * API Endpoint: GET / POST /api/cms/projects
 * Lista proyectos del CMS con filtros por estado editorial, estado operativo,
 * área, destacado y búsqueda, o crea un nuevo proyecto con validación estricta
 * y auditoría atómica en `public.cms_audit_logs`.
 *
 * Medidas de seguridad:
 * - Autenticación obligatoria vía Supabase Auth + `cms_user_permissions`
 * - Control de acceso por `area_scope` y rol (`admin`, `dcc`, `director`, `delegate`)
 * - Validación estricta de URLs, `team`, `screenshots`, `image_position` y `slug`
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../lib/cms/errors';
import {
  createCmsProject,
  listCmsProjects,
  type CmsProjectsRepository,
} from '../../../../lib/cms/projects-service';

export async function handleGetCmsProjects(
  request: Request,
  locals: Record<string, unknown>,
  repository?: CmsProjectsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    const url = new URL(request.url);
    const result = await listCmsProjects(actor, url.searchParams, repository);
    return cmsJson(result, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handlePostCmsProject(
  request: Request,
  locals: Record<string, unknown>,
  repository?: CmsProjectsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    const payload = await readCmsJsonBody(request);
    const created = await createCmsProject(actor, payload, repository);
    return cmsJson({ data: created }, 201);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export const GET: APIRoute = async ({ request, locals }) =>
  handleGetCmsProjects(request, locals as unknown as Record<string, unknown>);

export const POST: APIRoute = async ({ request, locals }) =>
  handlePostCmsProject(request, locals as unknown as Record<string, unknown>);
