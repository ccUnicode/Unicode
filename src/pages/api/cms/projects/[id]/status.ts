/**
 * API Endpoint: PATCH /api/cms/projects/:id/status
 * Ejecuta transiciones del ciclo de vida editorial (`draft`, `pending_review`,
 * `published`, `archived`) sobre `public.cms_projects`, aplicando el flujo dual
 * por rol/área y registrando `review_comment` en `public.cms_audit_logs`.
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../../lib/cms/auth';
import { CmsError, cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../../lib/cms/errors';
import {
  transitionCmsProjectStatus,
  type CmsProjectsRepository,
} from '../../../../../lib/cms/projects-service';
import { validateStatusTransitionInput } from '../../../../../lib/cms/projects-validation';

export async function handlePatchCmsProjectStatus(
  request: Request,
  id: string | undefined,
  locals: Record<string, unknown>,
  repository?: CmsProjectsRepository,
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);
    if (!id) throw new CmsError('invalid_id', 'Falta el identificador del proyecto.', 400);
    const body = await readCmsJsonBody(request);
    const { status, review_comment } = validateStatusTransitionInput(body);
    const updated = await transitionCmsProjectStatus(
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
  handlePatchCmsProjectStatus(request, params.id, locals as unknown as Record<string, unknown>);
