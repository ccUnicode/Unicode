/**
 * Servicio Multimedia de Supabase Storage para el CMS de UNICODE.
 * Valida formato real (.webp y .png) mediante Magic Bytes, límites de tamaño por bucket,
 * sanitización de rutas por área y subida segura desde el servidor.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getCmsAdminClient } from './client';

export const CMS_MEDIA_BUCKETS = [
  'events-media',
  'projects-media',
  'alliances-logos',
  'institutional-media',
] as const;

export type CmsMediaBucket = (typeof CMS_MEDIA_BUCKETS)[number];
export type AllowedCmsImageMime = 'image/webp' | 'image/png';

export interface CmsBucketConfig {
  readonly id: CmsMediaBucket;
  readonly maxBytes: number;
  readonly label: string;
  readonly allowedMimeTypes: readonly AllowedCmsImageMime[];
}

export const CMS_BUCKET_CONFIGS: Record<CmsMediaBucket, CmsBucketConfig> = {
  'events-media': {
    id: 'events-media',
    maxBytes: 5 * 1024 * 1024,
    label: '5 MB',
    allowedMimeTypes: ['image/webp', 'image/png'],
  },
  'projects-media': {
    id: 'projects-media',
    maxBytes: 5 * 1024 * 1024,
    label: '5 MB',
    allowedMimeTypes: ['image/webp', 'image/png'],
  },
  'alliances-logos': {
    id: 'alliances-logos',
    maxBytes: 2 * 1024 * 1024,
    label: '2 MB',
    allowedMimeTypes: ['image/webp', 'image/png'],
  },
  'institutional-media': {
    id: 'institutional-media',
    maxBytes: 5 * 1024 * 1024,
    label: '5 MB',
    allowedMimeTypes: ['image/webp', 'image/png'],
  },
} as const;

export class CmsMediaValidationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'CmsMediaValidationError';
  }
}

export interface UploadCmsMediaOptions {
  bucket: CmsMediaBucket;
  file: Blob | Uint8Array;
  fileName?: string;
  area?: string;
  contentType?: string;
  upsert?: boolean;
  client?: Pick<SupabaseClient, 'storage'>;
}

export interface UploadCmsMediaResult {
  path: string;
  publicUrl: string;
  bucket: CmsMediaBucket;
  size: number;
  mimeType: AllowedCmsImageMime;
}

export function isCmsMediaBucket(value: unknown): value is CmsMediaBucket {
  return typeof value === 'string' && (CMS_MEDIA_BUCKETS as readonly string[]).includes(value);
}

export function inspectImageMagicBytes(bytes: Uint8Array): {
  mimeType: AllowedCmsImageMime;
  ext: 'webp' | 'png';
} {
  if (!bytes || bytes.byteLength < 12) {
    throw new CmsMediaValidationError(
      'INVALID_IMAGE',
      'El archivo es demasiado pequeño o está corrupto para ser una imagen PNG o WebP válida.',
      400,
    );
  }

  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;

  if (isPng) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  const isWebp =
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;

  if (isWebp) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  throw new CmsMediaValidationError(
    'UNSUPPORTED_MEDIA_TYPE',
    'Formato de imagen no permitido. Solo se aceptan archivos WebP (.webp) o PNG (.png).',
    400,
  );
}

export function generateMediaStoragePath(options: {
  area?: string;
  fileName?: string;
  ext: 'webp' | 'png';
}): string {
  const cleanArea = options.area
    ? options.area.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
    : '';
  const areaPrefix = cleanArea ? `${cleanArea}/` : '';
  const timestamp = Date.now();
  const suffix = Math.random().toString(36).slice(2, 9);

  if (options.fileName) {
    const base = options.fileName
      .replace(/\.[^/.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50);

    if (base) {
      return `${areaPrefix}${base}-${timestamp}-${suffix}.${options.ext}`;
    }
  }

  return `${areaPrefix}media-${timestamp}-${suffix}.${options.ext}`;
}

export async function uploadCmsMedia(
  options: UploadCmsMediaOptions,
): Promise<UploadCmsMediaResult> {
  const config = CMS_BUCKET_CONFIGS[options.bucket];
  if (!config) {
    throw new CmsMediaValidationError('INVALID_BUCKET', 'Bucket multimedia no válido.', 400);
  }

  const bytes =
    options.file instanceof Uint8Array
      ? options.file
      : new Uint8Array(await options.file.arrayBuffer());

  if (bytes.byteLength === 0) {
    throw new CmsMediaValidationError('EMPTY_FILE', 'El archivo adjunto está vacío.', 400);
  }

  if (bytes.byteLength > config.maxBytes) {
    throw new CmsMediaValidationError(
      'FILE_TOO_LARGE',
      `La imagen supera el tamaño máximo permitido de ${config.label} para ${options.bucket}.`,
      400,
    );
  }

  const inspected = inspectImageMagicBytes(bytes);
  const declared = options.contentType?.trim().toLowerCase();
  if (declared && declared !== 'application/octet-stream' && declared !== inspected.mimeType) {
    throw new CmsMediaValidationError(
      'MIME_MISMATCH',
      `El tipo MIME declarado (${declared}) no coincide con el contenido real (${inspected.mimeType}).`,
      400,
    );
  }

  const storagePath = generateMediaStoragePath({
    area: options.area,
    fileName: options.fileName,
    ext: inspected.ext,
  });

  const storageClient = options.client ?? getCmsAdminClient();
  const bucketApi = storageClient.storage.from(options.bucket);

  const { error: uploadError } = await bucketApi.upload(storagePath, bytes, {
    contentType: inspected.mimeType,
    upsert: Boolean(options.upsert),
    cacheControl: '31536000',
  });

  if (uploadError) {
    throw new CmsMediaValidationError(
      'STORAGE_UPLOAD_ERROR',
      uploadError.message || 'No se pudo subir la imagen a Supabase Storage.',
      502,
    );
  }

  const { data: publicUrlData } = bucketApi.getPublicUrl(storagePath);
  if (!publicUrlData?.publicUrl) {
    throw new CmsMediaValidationError(
      'STORAGE_URL_ERROR',
      'No se pudo resolver la URL pública de la imagen subida.',
      502,
    );
  }

  return {
    path: storagePath,
    publicUrl: publicUrlData.publicUrl,
    bucket: options.bucket,
    size: bytes.byteLength,
    mimeType: inspected.mimeType,
  };
}
