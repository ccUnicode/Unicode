/**
 * API Endpoint: PATCH /api/cms/alliances/:id/status
 * Ejecuta transiciones del ciclo de vida editorial (`draft`, `pending_review`,
 * `published`, `archived`) reutilizando `editorial-workflow.ts` y registrando
 * comentario de revisión opcional en `cms_audit_logs`.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import {
  transitionCmsAllianceStatus,
  type CmsAlliancesRepository,
} from '../../../../../lib/cms/alliances-service';
import { validateAllianceStatusTransitionInput } from '../../../../../lib/cms/alliances-validation';
import { resolveCmsActor } from '../../../../../lib/cms/auth';
import { CmsError, cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../../lib/cms/errors';

export async function handlePatchCmsAllianceStatus(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsAlliancesRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador de la alianza.', 400);
    const body = await readCmsJsonBody(request);
    const { status, review_comment } = validateAllianceStatusTransitionInput(body);
    const updated = await transitionCmsAllianceStatus(
      actor,
      id,
      status,
      review_comment,
      repository,
    );
    return cmsJson({ data: updated }, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export const PATCH: APIRoute = async ({ request, params, locals }) =>
  handlePatchCmsAllianceStatus(request, params.id, locals as unknown as Record<string, unknown>);
