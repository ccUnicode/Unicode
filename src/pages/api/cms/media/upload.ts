/**
 * API Endpoint: POST /api/cms/media/upload
 * Valida y sube imágenes PNG/WebP a Supabase Storage respetando límites por bucket,
 * verificación de magic bytes y control RBAC por `area_scope`.
 */

export const prerender = false;

import type { SupabaseClient } from '@supabase/supabase-js';
import type { APIRoute } from 'astro';
import { CMS_AREA_SCOPES, type CmsAreaScope } from '../../../../types/cms';
import { resolveCmsActor } from '../../../../lib/cms/auth';
import { cmsResponse } from '../../../../lib/cms/client';
import { assertCmsAreaAccess } from '../../../../lib/cms/editorial-workflow';
import { CmsError, handleCmsApiError } from '../../../../lib/cms/errors';
import { isCmsBucket, uploadMedia } from '../../../../lib/cms/media-service';

export interface CmsMediaUploadHandlerOptions {
  storageClient?: SupabaseClient;
}

export async function handlePostCmsMediaUpload(
  request: Request,
  locals: Record<string, unknown>,
  options: CmsMediaUploadHandlerOptions = {},
): Promise<Response> {
  try {
    const actor = await resolveCmsActor(request, locals);

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new CmsError(
        'invalid_body',
        'El cuerpo de la petición debe enviarse como multipart/form-data.',
        400,
      );
    }

    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof Blob)) {
      throw new CmsError(
        'validation_error',
        'Debes adjuntar un archivo de imagen en el campo file.',
        400,
        { file: 'Archivo obligatorio.' },
      );
    }

    const rawBucket = formData.get('bucket');
    const bucketValue =
      typeof rawBucket === 'string' && rawBucket.trim() ? rawBucket.trim() : 'events-media';
    if (!isCmsBucket(bucketValue)) {
      throw new CmsError(
        'validation_error',
        `El bucket '${bucketValue}' no es válido.`,
        400,
        { bucket: 'Bucket no permitido.' },
      );
    }

    const rawArea = formData.get('area');
    const normalizedArea =
      typeof rawArea === 'string' && rawArea.trim()
        ? rawArea.trim().toUpperCase()
        : actor.area_scope;
    if (!(CMS_AREA_SCOPES as readonly string[]).includes(normalizedArea)) {
      throw new CmsError(
        'validation_error',
        `Área inválida (${normalizedArea}). Valores permitidos: ${CMS_AREA_SCOPES.join(', ')}.`,
        400,
        { area: 'Sigla de área no reconocida.' },
      );
    }

    assertCmsAreaAccess(actor, normalizedArea as CmsAreaScope, 'archivos multimedia');

    const fileName = fileEntry instanceof File ? fileEntry.name : undefined;
    const result = await uploadMedia({
      bucket: bucketValue,
      file: fileEntry,
      fileName,
      area: normalizedArea,
      contentType: fileEntry.type || undefined,
      client: options.storageClient,
    });

    return cmsResponse(result, 201);
  } catch (error) {
    return handleCmsApiError(error);
  }
}

export const POST: APIRoute = async ({ request, locals }) =>
  handlePostCmsMediaUpload(request, locals as unknown as Record<string, unknown>);
