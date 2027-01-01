/**
 * API Endpoint: PATCH /api/cms/events/:id/status
 * Ejecuta transiciones del ciclo de vida editorial (`draft`, `pending_review`,
 * `published`, `archived`) aplicando el flujo dual por rol/área y registrando
 * comentario de revisión opcional en `cms_audit_logs`.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../../lib/cms/auth';
import { CmsError, cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../../lib/cms/errors';
import {
  transitionCmsEventStatus,
  type CmsEventsRepository,
} from '../../../../../lib/cms/events-service';
import { validateStatusTransitionInput } from '../../../../../lib/cms/events-validation';

export async function handlePatchCmsEventStatus(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsEventsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del evento.', 400);
    const body = await readCmsJsonBody(request);
    const { status, review_comment } = validateStatusTransitionInput(body);
    const updated = await transitionCmsEventStatus(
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
  handlePatchCmsEventStatus(request, params.id, locals as unknown as Record<string, unknown>);
