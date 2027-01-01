/**
 * API Endpoint: POST /api/cms/review-queue/:id/decision
 * Ejecuta la aprobación en 1 clic (`decision = 'approve'`) o la devolución a borrador
 * con comentario obligatorio (`decision = 'reject'`) para Directores, DCC y Admin.
 *
 * Medidas de seguridad:
 * - Autenticación obligatoria vía `resolveCmsActor`
 * - Bloqueo `403` para rol `delegate` o áreas distintas a la del registro
 * - Transición atómica vía RPC con precondición `pending_review` y auditoría en `cms_audit_logs`
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../../lib/cms/auth';
import { CmsError, cmsJson, handleCmsApiError, readCmsJsonBody } from '../../../../../lib/cms/errors';
import {
  decideReviewItem,
  validateReviewDecisionInput,
} from '../../../../../lib/cms/review-queue-service';

export const POST: APIRoute = async ({ request, params, locals }) => {
  try {
    const actor = await resolveCmsActor(request, locals as unknown as Record<string, unknown>);
    if (!params.id) {
      throw new CmsError('invalid_id', 'Falta el identificador del registro en revisión.', 400);
    }

    const body = await readCmsJsonBody(request);
    const validated = validateReviewDecisionInput(body);

    const result = await decideReviewItem(
      actor,
      validated.entity_type,
      params.id,
      validated.decision,
      validated.review_comment,
    );

    return cmsJson(result, 200);
  } catch (error) {
    return handleCmsApiError(error);
  }
};
