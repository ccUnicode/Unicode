/**
 * Clientes Supabase perezosos y helpers de respuesta JSON unificados para el CMS Unicode.
 * Alineado con `#187` (CMS-10) sin instanciar clientes en tiempo de importación.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { CMS_CACHE_HEADERS, type CmsApiResponse } from '../../types/cms';
import { CmsError } from './errors';

let serviceClient: SupabaseClient | undefined;
let anonClient: SupabaseClient | undefined;

function readEnv(name: string): string | undefined {
  return import.meta.env[name] || process.env[name];
}

function getSupabaseUrl(): string {
  const url = readEnv('PUBLIC_SUPABASE_URL') || readEnv('SUPABASE_URL');
  if (!url) {
    throw new CmsError(
      'setup_required',
      'Falta configurar PUBLIC_SUPABASE_URL en el servidor.',
      503,
    );
  }
  return url;
}

export function getCmsServiceClient(): SupabaseClient {
  const url = getSupabaseUrl();
  const serviceKey = readEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!serviceKey) {
    throw new CmsError(
      'setup_required',
      'Falta configurar SUPABASE_SERVICE_ROLE_KEY en el servidor.',
      503,
    );
  }
  serviceClient ||= createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return serviceClient;
}

export function getCmsAnonClient(): SupabaseClient {
  const url = getSupabaseUrl();
  const anonKey = readEnv('PUBLIC_SUPABASE_ANON_KEY') || readEnv('SUPABASE_ANON_KEY');
  if (!anonKey) {
    throw new CmsError(
      'setup_required',
      'Falta configurar PUBLIC_SUPABASE_ANON_KEY en el servidor.',
      503,
    );
  }
  anonClient ||= createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return anonClient;
}

/** Alias compatible con CMS-10 (#187) */
export function getCmsAdminClient(): SupabaseClient {
  return getCmsServiceClient();
}

/** Alias compatible con CMS-10 (#187) */
export function getCmsPublicClient(): SupabaseClient {
  return getCmsAnonClient();
}

/** Construye una respuesta HTTP JSON estándar compatible con CMS-10 (#187). */
export function cmsResponse<T>(
  data: T,
  status = 200,
  extraHeaders?: Record<string, string>,
  meta?: CmsApiResponse<T>['meta'],
): Response {
  const body: CmsApiResponse<T> = {
    success: true,
    data,
    meta: {
      timestamp: new Date().toISOString(),
      ...meta,
    },
  };

  const headers = new Headers({
    'Content-Type': 'application/json',
    ...CMS_CACHE_HEADERS.ADMIN_PRIVATE,
    ...extraHeaders,
  });

  return new Response(JSON.stringify(body), {
    status,
    headers,
  });
}

/** Construye una respuesta HTTP JSON de error compatible con CMS-10 (#187). */
export function cmsError(
  code: string,
  message: string,
  status = 400,
  details?: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  const body: CmsApiResponse<never> = {
    success: false,
    error: {
      code,
      message,
      details,
    },
    meta: {
      timestamp: new Date().toISOString(),
    },
  };

  const headers = new Headers({
    'Content-Type': 'application/json',
    ...CMS_CACHE_HEADERS.ADMIN_PRIVATE,
    ...extraHeaders,
  });

  return new Response(JSON.stringify(body), {
    status,
    headers,
  });
}
