import type { SupabaseClient } from '@supabase/supabase-js';
import type { APIRoute, AstroCookies } from 'astro';
import { verifyCmsSession } from '../../../../lib/cms/auth';
import { cmsError, cmsResponse } from '../../../../lib/cms/client';
import {
  CmsMediaValidationError,
  isCmsMediaBucket,
  uploadCmsMedia,
} from '../../../../lib/cms/media-service';
import { isGlobalScopeUser } from '../../../../lib/cms/navigation';
import { CMS_AREA_IDS, type CmsAreaScope, type CmsSessionUser } from '../../../../types/cms';

export const prerender = false;

const VALID_AREA_SCOPES: readonly CmsAreaScope[] = ['ALL', ...CMS_AREA_IDS];

export interface CmsMediaUploadHandlerOptions {
  storageClient?: Pick<SupabaseClient, 'storage'>;
}

export async function handlePostCmsMediaUpload(
  request: Request,
  locals: { user?: CmsSessionUser | null },
  cookies?: AstroCookies,
  options: CmsMediaUploadHandlerOptions = {},
): Promise<Response> {
  let user = locals.user ?? null;
  if (!user && cookies) {
    user = await verifyCmsSession(cookies);
  }

  if (!user) {
    return cmsError(
      'UNAUTHORIZED',
      'No autorizado. Inicia sesión en el CMS para subir archivos multimedia.',
      401,
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return cmsError(
      'INVALID_FORM_DATA',
      'La solicitud debe enviarse como multipart/form-data.',
      400,
    );
  }

  const fileEntry = formData.get('file');
  if (!(fileEntry instanceof Blob)) {
    return cmsError(
      'VALIDATION_ERROR',
      'Debes adjuntar un archivo de imagen PNG o WebP en el campo file.',
      400,
    );
  }

  const rawBucket = formData.get('bucket');
  const bucket =
    typeof rawBucket === 'string' && rawBucket.trim() ? rawBucket.trim() : 'events-media';
  if (!isCmsMediaBucket(bucket)) {
    return cmsError('INVALID_BUCKET', `El bucket '${bucket}' no está permitido.`, 400);
  }

  const rawArea = formData.get('area');
  const requestedArea =
    typeof rawArea === 'string' && rawArea.trim()
      ? rawArea.trim().toUpperCase()
      : user.areaScope;

  if (!(VALID_AREA_SCOPES as readonly string[]).includes(requestedArea)) {
    return cmsError('INVALID_AREA', `El área '${requestedArea}' no es válida.`, 400);
  }

  const isGlobal = isGlobalScopeUser(user);
  if (!isGlobal && requestedArea !== user.areaScope) {
    return cmsError(
      'FORBIDDEN',
      `Tu sesión (${user.areaScope}) no tiene permisos para subir archivos en el área ${requestedArea}.`,
      403,
    );
  }

  try {
    const fileName = 'name' in fileEntry && typeof fileEntry.name === 'string' ? fileEntry.name : undefined;
    const uploaded = await uploadCmsMedia({
      bucket,
      file: fileEntry,
      fileName,
      area: requestedArea,
      contentType: fileEntry.type || undefined,
      client: options.storageClient,
    });

    return cmsResponse(uploaded, 201);
  } catch (error) {
    if (error instanceof CmsMediaValidationError) {
      return cmsError(error.code, error.message, error.status);
    }
    return cmsError('UPLOAD_ERROR', 'Error interno al subir la imagen a Storage.', 500);
  }
}

export const POST: APIRoute = async ({ request, locals, cookies }) =>
  handlePostCmsMediaUpload(request, locals, cookies);
