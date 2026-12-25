/**
 * API Endpoint: GET / PATCH / DELETE /api/cms/events/:id
 * Obtiene el detalle de un evento, actualiza sus campos editables (sin cambiar
 * el estado editorial) o elimina definitivamente el registro (solo `admin`).
 *
 * Medidas de seguridad:
 * - Validación UUID del parámetro `:id`
 * - Control estricto de `area_scope`
 * - Auditoría automática en `public.cms_audit_logs`
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { CmsError, cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../lib/cms/errors';
import {
  deleteCmsEvent,
  getCmsEventById,
  updateCmsEvent,
  type CmsEventsRepository,
} from '../../../../lib/cms/events-service';

export async function handleGetCmsEventById(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsEventsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del evento.', 400);
    const event = await getCmsEventById(actor, id, repository);
    return cmsJson({ data: event }, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handlePatchCmsEvent(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsEventsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del evento.', 400);
    const payload = await readCmsJsonBody(request);
    const updated = await updateCmsEvent(actor, id, payload, repository);
    return cmsJson({ data: updated }, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handleDeleteCmsEvent(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsEventsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del evento.', 400);
    const result = await deleteCmsEvent(actor, id, repository);
    return cmsJson(result, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export const GET: APIRoute = async ({ request, params, locals }) =>
  handleGetCmsEventById(request, params.id, locals as unknown as Record<string, unknown>);

export const PATCH: APIRoute = async ({ request, params, locals }) =>
  handlePatchCmsEvent(request, params.id, locals as unknown as Record<string, unknown>);

export const DELETE: APIRoute = async ({ request, params, locals }) =>
  handleDeleteCmsEvent(request, params.id, locals as unknown as Record<string, unknown>);
