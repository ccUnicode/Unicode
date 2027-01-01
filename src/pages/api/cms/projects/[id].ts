/**
 * API Endpoint: GET / PATCH / DELETE /api/cms/projects/:id
 * Obtiene el detalle de un proyecto, actualiza sus campos editables (sin cambiar
 * el estado editorial) o elimina definitivamente el registro (exclusivo `admin`).
 *
 * Medidas de seguridad:
 * - Validación UUID del parámetro `:id`
 * - Control estricto de `area_scope` y bloqueo de edición para delegados en `pending_review`
 * - Auditoría automática en `public.cms_audit_logs`
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { CmsError, cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../lib/cms/errors';
import {
  deleteCmsProject,
  getCmsProjectById,
  updateCmsProject,
  type CmsProjectsRepository,
} from '../../../../lib/cms/projects-service';

export async function handleGetCmsProjectById(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsProjectsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del proyecto.', 400);
    const project = await getCmsProjectById(actor, id, repository);
    return cmsJson({ data: project }, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handlePatchCmsProject(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsProjectsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del proyecto.', 400);
    const payload = await readCmsJsonBody(request);
    const updated = await updateCmsProject(actor, id, payload, repository);
    return cmsJson({ data: updated }, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handleDeleteCmsProject(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsProjectsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del proyecto.', 400);
    const result = await deleteCmsProject(actor, id, repository);
    return cmsJson(result, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export const GET: APIRoute = async ({ request, params, locals }) =>
  handleGetCmsProjectById(request, params.id, locals as unknown as Record<string, unknown>);

export const PATCH: APIRoute = async ({ request, params, locals }) =>
  handlePatchCmsProject(request, params.id, locals as unknown as Record<string, unknown>);

export const DELETE: APIRoute = async ({ request, params, locals }) =>
  handleDeleteCmsProject(request, params.id, locals as unknown as Record<string, unknown>);
