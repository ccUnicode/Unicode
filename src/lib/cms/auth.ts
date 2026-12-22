import type { AstroCookies } from 'astro';
import { createClient, type SupabaseClient, type User, type Session } from '@supabase/supabase-js';
import { supabaseAdmin } from '../supabase';
import type {
  CmsAreaScope,
  CmsDbRole,
  CmsRole,
  CmsSessionUser,
  CmsUserPermissions,
} from '../../types/cms';

/** Nombres estandarizados de las cookies HTTP-Only de Supabase Auth */
export const CMS_AUTH_COOKIES = {
  ACCESS_TOKEN: 'sb-access-token',
  REFRESH_TOKEN: 'sb-refresh-token',
} as const;

/** Ruta por defecto del dashboard administrativo del CMS */
export const CMS_DEFAULT_DASHBOARD_PATH = '/admin/cms';

const CMS_ALLOWED_REDIRECT_PREFIXES = [
  '/admin/cms',
  '/admin/events',
  '/admin/call',
  '/admin/dashboard',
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
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\')
  ) {
    return CMS_DEFAULT_DASHBOARD_PATH;
  }

  const pathOnly = trimmed.split(/[?#]/)[0];
  if (pathOnly === '/admin/login') {
    return CMS_DEFAULT_DASHBOARD_PATH;
  }

  const isCmsRoute = CMS_ALLOWED_REDIRECT_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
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
      return { role: 'editor', canPublish: false };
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
  refreshToken?: string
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

/**
 * Obtiene los permisos editoriales del usuario desde la tabla `cms_user_permissions`.
 * Utiliza `supabaseAdmin` para asegurar la consulta independientemente del contexto.
 */
export async function getCmsUserPermissions(userId: string): Promise<CmsUserPermissions | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from('cms_user_permissions')
      .select('user_id, email, role, area_scope, is_active, created_at, updated_at')
      .eq('user_id', userId)
      .single();

    if (error || !data) {
      return null;
    }

    const { role, canPublish } = mapDbRoleToAppRole(data.role as CmsDbRole);

    return {
      id: data.user_id,
      email: data.email,
      role,
      dbRole: data.role as CmsDbRole,
      areaScope: data.area_scope as CmsAreaScope,
      canPublish,
      isActive: Boolean(data.is_active),
      createdAt: data.created_at,
      updatedAt: data.updated_at,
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
  password: string
): Promise<{
  session: Session;
  user: User;
  permissions: CmsUserPermissions;
}> {
  const cleanEmail = email.trim().toLowerCase();
  const authClient = createRequestAuthClient();

  // 1. Autenticación con Supabase Auth en cliente aislado
  const { data: authData, error: authError } = await authClient.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });

  if (authError || !authData.user || !authData.session) {
    throw new Error(authError?.message || 'Credenciales inválidas');
  }

  // 2. Consulta y validación de permisos en cms_user_permissions
  const permissions = await getCmsUserPermissions(authData.user.id);

  if (!permissions) {
    await supabaseAdmin.auth.admin.signOut(authData.session.access_token, 'local').catch(() => {});
    throw new Error('No tienes permisos de acceso asignados al CMS.');
  }

  if (!permissions.isActive) {
    await supabaseAdmin.auth.admin.signOut(authData.session.access_token, 'local').catch(() => {});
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
  options: SignOutCmsOptions = {}
): Promise<void> {
  try {
    const accessToken = cookies.get(CMS_AUTH_COOKIES.ACCESS_TOKEN)?.value;
    if (accessToken) {
      if (options.revokeSession) {
        await options.revokeSession(accessToken);
      } else {
        // Revoca únicamente la sesión de este JWT específico en Supabase Auth
        const { error } = await supabaseAdmin.auth.admin.signOut(accessToken, 'local');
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
  authClient?: SupabaseClient;
  loadPermissions?: (userId: string) => Promise<CmsUserPermissions | null>;
}

/**
 * Verifica la sesión activa del usuario a partir de las cookies HTTP-Only de Astro,
 * usando una instancia aislada por petición.
 */
export async function verifyCmsSession(
  cookies: AstroCookies,
  options: VerifyCmsSessionOptions = {}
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
          refreshData.session.refresh_token
        );
      }
    } catch {
      // Ignorar fallo de refresco, se procesará como sesión nula abajo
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
