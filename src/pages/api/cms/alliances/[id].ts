/**
 * API Endpoint: GET / PATCH / DELETE /api/cms/alliances/:id
 * Obtiene el detalle de una alianza, actualiza sus metadatos/orden/vigencia/calibración
 * (sin mutar el estado editorial) o elimina definitivamente el registro (solo `admin` global).
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import {
  deleteCmsAlliance,
  getCmsAllianceById,
  updateCmsAlliance,
  type CmsAlliancesRepository,
} from '../../../../lib/cms/alliances-service';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { CmsError, cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../lib/cms/errors';

export async function handleGetCmsAllianceById(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsAlliancesRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador de la alianza.', 400);
    const alliance = await getCmsAllianceById(actor, id, repository);
    return cmsJson({ data: alliance }, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handlePatchCmsAlliance(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsAlliancesRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador de la alianza.', 400);
    const payload = await readCmsJsonBody(request);
    const updated = await updateCmsAlliance(actor, id, payload, repository);
    return cmsJson({ data: updated }, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export async function handleDeleteCmsAlliance(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsAlliancesRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador de la alianza.', 400);
    const result = await deleteCmsAlliance(actor, id, repository);
    return cmsJson(result, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export const GET: APIRoute = async ({ request, params, locals }) =>
  handleGetCmsAllianceById(request, params.id, locals as unknown as Record<string, unknown>);

export const PATCH: APIRoute = async ({ request, params, locals }) =>
  handlePatchCmsAlliance(request, params.id, locals as unknown as Record<string, unknown>);

export const DELETE: APIRoute = async ({ request, params, locals }) =>
  handleDeleteCmsAlliance(request, params.id, locals as unknown as Record<string, unknown>);
