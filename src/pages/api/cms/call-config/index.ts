import type { APIRoute } from 'astro';
import {
  getCallAdminConfig,
  updateCallPublicConfig,
  CmsCallServiceError,
} from '../../../../lib/cms/call-service';
import { cmsError, cmsResponse } from '../../../../lib/cms/client';
import type { UpdateCmsCallPublicSettingsInput } from '../../../../types/cms';

export const prerender = false;

/**
 * GET /api/cms/call-config
 * Lectura administrativa estricta: si la BD falla, devuelve error HTTP (503/500)
 * para que el editor distinga una falla real de una configuración guardada.
 */
export const GET: APIRoute = async ({ locals }) => {
  try {
    const user = locals.user;
    if (!user) {
      return cmsError(
        'UNAUTHORIZED',
        'Se requiere inicio de sesión para consultar la configuración administrativa de convocatoria.',
        401
      );
    }

    const canReadAdmin =
      user.role === 'admin' ||
      user.areaScope === 'ALL' ||
      user.areaScope === 'GTH';

    if (!canReadAdmin) {
      return cmsError(
        'FORBIDDEN_AREA',
        'No tienes permisos para acceder a la configuración administrativa de Convocatoria.',
        403
      );
    }

    const data = await getCallAdminConfig();
    return cmsResponse(data, 200);
  } catch (err: unknown) {
    if (err instanceof CmsCallServiceError) {
      return cmsError(err.code, err.message, err.status, err.details);
    }
    const message = err instanceof Error ? err.message : 'Error al obtener la configuración de convocatoria.';
    return cmsError('DATABASE_ERROR', message, 503);
  }
};

/**
 * PUT /api/cms/call-config
 * Actualiza atómicamente los parámetros públicos de Convocatoria con control de concurrencia optimista y auditoría.
 */
export const PUT: APIRoute = async ({ request, locals }) => {
  try {
    const user = locals.user;
    if (!user) {
      return cmsError(
        'UNAUTHORIZED',
        'Se requiere inicio de sesión para modificar la configuración de convocatoria.',
        401
      );
    }

    const contentType = request.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return cmsError('INVALID_CONTENT_TYPE', 'El cuerpo de la petición debe ser JSON.', 400);
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return cmsError('INVALID_BODY', 'El cuerpo de la petición no es un objeto válido.', 400);
    }

    const { expectedRevision, settings, reason } = body as {
      expectedRevision?: number;
      settings?: Record<string, unknown>;
      reason?: string;
    };

    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      return cmsError(
        'VALIDATION_ERROR',
        'El campo `reason` (motivo del cambio) es obligatorio para la auditoría.',
        422,
        { field: 'reason' }
      );
    }

    if (!settings || typeof settings !== 'object') {
      return cmsError(
        'VALIDATION_ERROR',
        'El campo `settings` debe ser un objeto con los parámetros a actualizar.',
        422,
        { field: 'settings' }
      );
    }

    const input: UpdateCmsCallPublicSettingsInput = {
      expectedRevision: typeof expectedRevision === 'number' ? expectedRevision : undefined,
      settings,
      reason: reason.trim(),
    };

    const result = await updateCallPublicConfig(input, user);
    return cmsResponse(result, 200);
  } catch (err: unknown) {
    if (err instanceof CmsCallServiceError) {
      return cmsError(err.code, err.message, err.status, err.details);
    }
    const message = err instanceof Error ? err.message : 'Error al actualizar la configuración de convocatoria.';
    return cmsError('DATABASE_ERROR', message, 500);
  }
};
