/**
 * API Endpoint: GET /api/cms/review-queue
 * Lista elementos en estado `pending_review` filtrados automáticamente por el
 * `area_scope` del actor autenticado, incluyendo sus capacidades editoriales.
 *
 * Medidas de seguridad:
 * - Autenticación obligatoria vía Supabase Auth + `cms_user_permissions`
 * - Aislamiento estricto por `area_scope` (`director` y `delegate` solo ven su área)
 */

export const prerender = false;

import type { APIRoute } from 'astro';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { getCmsEditorialCapabilities } from '../../../../lib/cms/editorial-workflow';
import { cmsJson, handleCmsApiError } from '../../../../lib/cms/errors';
import { listPendingReviewItems } from '../../../../lib/cms/review-queue-service';

export const GET: APIRoute = async ({ request, locals }) => {
  try {
    const actor = await resolveCmsActor(request, locals as unknown as Record<string, unknown>);
    const url = new URL(request.url);
    const result = await listPendingReviewItems(actor, url.searchParams);
    const capabilities = getCmsEditorialCapabilities(actor);

    return cmsJson(
      {
        ...result,
        capabilities,
        actor: {
          userId: actor.userId,
          email: actor.email,
          role: actor.role,
          area_scope: actor.area_scope,
        },
      },
      200,
    );
  } catch (error) {
    return handleCmsApiError(error);
  }
};
