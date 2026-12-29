/**
 * Autenticación y resolución de sesión unificada del CMS Unicode.
 * Unifica `#187` (CMS-10: cliente Auth aislado por petición, redirección segura a `/admin/dashboard`,
 * cookies HTTP-Only y `locals.user`) con la resolución de actor de dominio (`resolveCmsActor`).
 */
import type { AstroCookies } from 'astro';
import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  CMS_AREA_SCOPES,
  CMS_DB_ROLES,
  type CmsActor,
  type CmsAreaScope,
  type CmsDbRole,
  type CmsRole,
  type CmsSessionUser,
  type CmsUserPermissions,
} from '../../types/cms';
import { getCmsServiceClient } from './client';
import { CmsError } from './errors';

interface PermissionRow {
  user_id: string;
  email: string;
  role: string;
  area_scope: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

/** Nombres estandarizados de las cookies HTTP-Only de Supabase Auth */
export const CMS_AUTH_COOKIES = {
  ACCESS_TOKEN: 'sb-access-token',
  REFRESH_TOKEN: 'sb-refresh-token',
} as const;

/** Ruta por defecto del dashboard administrativo del CMS (sin segmento /cms) */
export const CMS_DEFAULT_DASHBOARD_PATH = '/admin/dashboard';

const CMS_ALLOWED_REDIRECT_PREFIXES = [
  '/admin/dashboard',
  '/admin/events',
  '/admin/projects',
  '/admin/call',
  '/admin/reviews',
] as const;

/**
 * Valida que el parámetro `redirect` apunte exclusivamente a una ruta interna del CMS.
 * Evita redirecciones abiertas y evita redirigir al panel de postulaciones (`/admin`).
 */
export function resolveSafeCmsRedirect(rawRedirect?: string | null): string {
  if (!rawRedirect || typeof rawRedirect !== 'string') {
    return CMS_DEFAULT_DASHBOARD_PATH;
  }

  const trimmed = rawRedirect.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return CMS_DEFAULT_DASHBOARD_PATH;
  }

  const pathOnly = trimmed.split(/[?#]/)[0];
  if (pathOnly === '/admin/login') {
    return CMS_DEFAULT_DASHBOARD_PATH;
  }

  const isCmsRoute = CMS_ALLOWED_REDIRECT_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`),
  );

  return isCmsRoute ? trimmed : CMS_DEFAULT_DASHBOARD_PATH;
}

/**
 * Crea un cliente Supabase Auth aislado por petición (sin persistencia ni estado compartido).
 * Si se provee `accessToken`, lo adjunta en la cabecera Authorization de esa instancia.
 */
export function createRequestAuthClient(accessToken?: string): SupabaseClient {
  const url =
    import.meta.env.PUBLIC_SUPABASE_URL ||
    process.env.PUBLIC_SUPABASE_URL ||
    'https://mock-project.supabase.co';
  const anonKey =
    import.meta.env.PUBLIC_SUPABASE_ANON_KEY ||
    process.env.PUBLIC_SUPABASE_ANON_KEY ||
    'mock-anon-key';

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    ...(accessToken
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        }
      : {}),
  });
}

/** Configuración de seguridad para cookies HTTP-Only de sesión */
export function getAuthCookieOptions() {
  const isProd = import.meta.env.PROD || process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 60 * 60 * 24 * 7, // 7 días de persistencia
  };
}

/**
 * Traduce el rol físico de la base de datos (`cms_user_permissions.role`)
 * a la capa lógica de la aplicación (`CmsRole` y `canPublish`).
 */
export function mapDbRoleToAppRole(dbRole: CmsDbRole): { role: CmsRole; canPublish: boolean } {
  switch (dbRole) {
    case 'admin':
      return { role: 'admin', canPublish: true };
    case 'dcc':
      return { role: 'approver', canPublish: true };
    case 'director':
      return { role: 'approver', canPublish: true };
    case 'delegate':
      return { role: 'editor', canPublish: true };
    default:
      return { role: 'editor', canPublish: false };
  }
}

/**
 * Setea las cookies HTTP-Only de acceso y refresco de forma segura.
 */
export function setAuthCookies(
  cookies: AstroCookies,
  accessToken: string,
  refreshToken?: string,
): void {
  const options = getAuthCookieOptions();
  cookies.set(CMS_AUTH_COOKIES.ACCESS_TOKEN, accessToken, options);
  if (refreshToken) {
    cookies.set(CMS_AUTH_COOKIES.REFRESH_TOKEN, refreshToken, options);
  }
}

/**
 * Elimina las cookies de autenticación de la sesión del usuario.
 */
export function clearAuthCookies(cookies: AstroCookies): void {
  const options = { path: '/' };
  cookies.delete(CMS_AUTH_COOKIES.ACCESS_TOKEN, options);
  cookies.delete(CMS_AUTH_COOKIES.REFRESH_TOKEN, options);
}

function isCmsDbRole(value: unknown): value is CmsDbRole {
  return typeof value === 'string' && (CMS_DB_ROLES as readonly string[]).includes(value);
}

function isCmsAppRole(value: unknown): value is CmsRole {
  return value === 'admin' || value === 'approver' || value === 'editor';
}

function isCmsAreaScope(value: unknown): value is CmsAreaScope {
  return typeof value === 'string' && (CMS_AREA_SCOPES as readonly string[]).includes(value);
}

function isCmsActor(value: unknown): value is CmsActor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.userId === 'string' &&
    typeof candidate.email === 'string' &&
    isCmsDbRole(candidate.role) &&
    isCmsAreaScope(candidate.area_scope) &&
    typeof candidate.is_active === 'boolean'
  );
}

function isCmsSessionUser(value: unknown): value is CmsSessionUser {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.email === 'string' &&
    isCmsAppRole(candidate.role) &&
    (candidate.dbRole === undefined || isCmsDbRole(candidate.dbRole)) &&
    isCmsAreaScope(candidate.areaScope) &&
    typeof candidate.canPublish === 'boolean'
  );
}

/**
 * Convierte el `CmsSessionUser` inyectado por el middleware en el `CmsActor`
 * esperado por los servicios de dominio (`events-service`, etc.).
 */
export function sessionUserToCmsActor(user: CmsSessionUser): CmsActor {
  let dbRole: CmsDbRole;
  if (user.dbRole && isCmsDbRole(user.dbRole)) {
    dbRole = user.dbRole;
  } else if (user.role === 'admin') {
    dbRole = 'admin';
  } else if (user.role === 'approver') {
    dbRole = user.areaScope === 'ALL' ? 'dcc' : 'director';
  } else {
    dbRole = 'delegate';
  }

  return {
    userId: user.id,
    email: user.email,
    role: dbRole,
    area_scope: user.areaScope,
    is_active: true,
  };
}

/**
 * Obtiene los permisos editoriales del usuario desde la tabla `cms_user_permissions`.
 */
export async function getCmsUserPermissions(userId: string): Promise<CmsUserPermissions | null> {
  try {
    const client = getCmsServiceClient();
    const { data, error } = await client
      .from('cms_user_permissions')
      .select('user_id, email, role, area_scope, is_active, created_at, updated_at')
      .eq('user_id', userId)
      .single<PermissionRow>();

    if (error || !data || !isCmsDbRole(data.role) || !isCmsAreaScope(data.area_scope)) {
      return null;
    }

    const { role, canPublish } = mapDbRoleToAppRole(data.role);

    return {
      id: data.user_id,
      email: data.email,
      role,
      dbRole: data.role,
      areaScope: data.area_scope,
      canPublish,
      isActive: Boolean(data.is_active),
      createdAt: data.created_at ?? '',
      updatedAt: data.updated_at ?? '',
    };
  } catch (err) {
    console.error('[CMS Auth] Error al obtener permisos de usuario:', err);
    return null;
  }
}

/**
 * Autentica un usuario con email y contraseña mediante una instancia aislada de Supabase Auth.
 * Valida que exista y esté activo en `cms_user_permissions`.
 */
export async function signInCmsUser(
  email: string,
  password: string,
): Promise<{
  session: Session;
  user: User;
  permissions: CmsUserPermissions;
}> {
  const cleanEmail = email.trim().toLowerCase();
  const authClient = createRequestAuthClient();

  const { data: authData, error: authError } = await authClient.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });

  if (authError || !authData.user || !authData.session) {
    throw new Error(authError?.message || 'Credenciales inválidas');
  }

  const permissions = await getCmsUserPermissions(authData.user.id);

  if (!permissions) {
    await getCmsServiceClient()
      .auth.admin.signOut(authData.session.access_token, 'local')
      .catch(() => {});
    throw new Error('No tienes permisos de acceso asignados al CMS.');
  }

  if (!permissions.isActive) {
    await getCmsServiceClient()
      .auth.admin.signOut(authData.session.access_token, 'local')
      .catch(() => {});
    throw new Error('Tu cuenta se encuentra inactiva. Contacta con Presidencia o Administración.');
  }

  return {
    session: authData.session,
    user: authData.user,
    permissions,
  };
}

export interface SignOutCmsOptions {
  revokeSession?: (accessToken: string) => Promise<void>;
}

/**
 * Cierra únicamente la sesión correspondiente a las cookies de la petición actual
 * sin afectar sesiones de otros usuarios ni compartir estado de Auth entre peticiones.
 */
export async function signOutCmsUser(
  cookies: AstroCookies,
  options: SignOutCmsOptions = {},
): Promise<void> {
  try {
    const accessToken = cookies.get(CMS_AUTH_COOKIES.ACCESS_TOKEN)?.value;
    if (accessToken) {
      if (options.revokeSession) {
        await options.revokeSession(accessToken);
      } else {
        const { error } = await getCmsServiceClient().auth.admin.signOut(accessToken, 'local');
        if (error) {
          const isolatedClient = createRequestAuthClient(accessToken);
          await isolatedClient.auth.signOut({ scope: 'local' });
        }
      }
    }
  } catch (err) {
    console.warn('[CMS Auth] Advertencia al cerrar sesión en Supabase:', err);
  } finally {
    clearAuthCookies(cookies);
  }
}

export interface VerifyCmsSessionOptions {
  authClient?: Pick<SupabaseClient, 'auth'>;
  loadPermissions?: (userId: string) => Promise<CmsUserPermissions | null>;
}

/**
 * Verifica la sesión activa del usuario a partir de las cookies HTTP-Only de Astro,
 * usando una instancia aislada por petición.
 */
export async function verifyCmsSession(
  cookies: AstroCookies,
  options: VerifyCmsSessionOptions = {},
): Promise<CmsSessionUser | null> {
  const accessToken = cookies.get(CMS_AUTH_COOKIES.ACCESS_TOKEN)?.value;
  const refreshToken = cookies.get(CMS_AUTH_COOKIES.REFRESH_TOKEN)?.value;

  if (!accessToken && !refreshToken) {
    return null;
  }

  const authClient = options.authClient ?? createRequestAuthClient();
  const loadPermissions = options.loadPermissions ?? getCmsUserPermissions;
  let user: User | null = null;

  // 1. Validar el token de acceso actual
  if (accessToken) {
    const { data, error } = await authClient.auth.getUser(accessToken);
    if (!error && data?.user) {
      user = data.user;
    }
  }

  // 2. Si el token expiró o falló pero hay refresh token, intentar refrescar
  if (!user && refreshToken) {
    try {
      const { data: refreshData, error: refreshError } = await authClient.auth.refreshSession({
        refresh_token: refreshToken,
      });

      if (!refreshError && refreshData?.session && refreshData.user) {
        user = refreshData.user;
        setAuthCookies(
          cookies,
          refreshData.session.access_token,
          refreshData.session.refresh_token,
        );
      }
    } catch {
      // Ignorar fallo de refresco; se procesará como sesión nula abajo
    }
  }

  if (!user) {
    clearAuthCookies(cookies);
    return null;
  }

  // 3. Cargar permisos asociados al usuario desde cms_user_permissions
  const permissions = await loadPermissions(user.id);
  if (!permissions || !permissions.isActive) {
    return null;
  }

  return {
    id: permissions.id,
    email: permissions.email,
    role: permissions.role,
    dbRole: permissions.dbRole,
    areaScope: permissions.areaScope,
    canPublish: permissions.canPublish,
  };
}

function readCookie(cookieHeader: string, cookieName: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf('=');
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    if (key !== cookieName) continue;
    const rawValue = trimmed.slice(separator + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

export function extractBearerOrCookieToken(request: Request): string | null {
  const authorization = request.headers.get('authorization') || '';
  if (/^Bearer\s+\S+$/i.test(authorization)) {
    const token = authorization.replace(/^Bearer\s+/i, '').trim();
    if (token.length >= 20) return token;
  }

  const cookieHeader = request.headers.get('cookie') || '';
  if (!cookieHeader) return null;

  for (const cookieName of [CMS_AUTH_COOKIES.ACCESS_TOKEN, 'cms-access-token']) {
    const value = readCookie(cookieHeader, cookieName);
    if (value && value.length >= 20) return value;
  }

  return null;
}

export async function resolveCmsActor(
  request: Request,
  locals?: Record<string, unknown>,
): Promise<CmsActor> {
  // 1. Reutilizar `locals.user` inyectado por el middleware de CMS-10 (#187)
  if (locals && 'user' in locals && locals.user !== undefined) {
    if (locals.user === null) {
      throw new CmsError(
        'unauthorized',
        'No autorizado. Inicia sesión en el CMS para continuar.',
        401,
      );
    }
    if (!isCmsSessionUser(locals.user)) {
      throw new CmsError('unauthorized', 'Contexto de sesión CMS inválido.', 401);
    }
    if ((locals.user as { isActive?: unknown }).isActive === false) {
      throw new CmsError(
        'forbidden',
        'Tu cuenta se encuentra desactivada en el CMS.',
        403,
      );
    }
    return sessionUserToCmsActor(locals.user);
  }

  // 2. Retrocompatibilidad con `locals.cmsActor`
  if (locals && 'cmsActor' in locals && locals.cmsActor !== undefined) {
    if (!isCmsActor(locals.cmsActor)) {
      throw new CmsError('unauthorized', 'Contexto de sesión CMS inválido.', 401);
    }
    if (!locals.cmsActor.is_active) {
      throw new CmsError(
        'forbidden',
        'Tu cuenta se encuentra desactivada en el CMS.',
        403,
      );
    }
    return locals.cmsActor;
  }

  // 3. Fallback con cliente Auth aislado por petición cuando la ruta se invoca sin middleware previo
  const token = extractBearerOrCookieToken(request);
  if (!token) {
    throw new CmsError(
      'unauthorized',
      'No autorizado. Inicia sesión en el CMS para continuar.',
      401,
    );
  }

  const authClient = createRequestAuthClient(token);
  const { data: userData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !userData.user) {
    throw new CmsError(
      'unauthorized',
      'Sesión inválida o expirada. Inicia sesión nuevamente.',
      401,
    );
  }

  const serviceClient = getCmsServiceClient();
  const { data: perm, error: permError } = await serviceClient
    .from('cms_user_permissions')
    .select('user_id, email, role, area_scope, is_active')
    .eq('user_id', userData.user.id)
    .maybeSingle<PermissionRow>();

  if (permError) {
    throw new CmsError(
      'database_error',
      'No se pudieron verificar los permisos del usuario en el CMS.',
      500,
    );
  }

  if (!perm || !perm.is_active || !isCmsDbRole(perm.role) || !isCmsAreaScope(perm.area_scope)) {
    throw new CmsError(
      'forbidden',
      'Tu cuenta no tiene permisos activos asignados en el CMS.',
      403,
    );
  }

  return {
    userId: perm.user_id,
    email: perm.email,
    role: perm.role,
    area_scope: perm.area_scope,
    is_active: perm.is_active,
  };
}
