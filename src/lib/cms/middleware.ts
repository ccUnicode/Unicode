/**
 * Lógica reutilizable y testeable del middleware del CMS de UNICODE.
 * Protege rutas `/api/cms/*` y vistas CMS (`/admin/dashboard`, `/admin/events`, `/admin/call`)
 * sin interferir con el flujo independiente de Postulaciones (`/admin`, `/admin/recruitment`).
 */
import type { APIContext, MiddlewareNext } from 'astro';
import type { CmsSessionUser } from '../../types/cms';
import { resolveSafeCmsRedirect, verifyCmsSession } from './auth';
import { cmsError } from './client';

export const CMS_PROTECTED_VIEW_PREFIXES = [
  '/admin/dashboard',
  '/admin/events',
  '/admin/projects',
  '/admin/call',
  '/admin/reviews',
] as const;

export function isProtectedCmsViewPath(pathname: string): boolean {
  return CMS_PROTECTED_VIEW_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export interface CmsMiddlewareOptions {
  verifySession?: (cookies: APIContext['cookies']) => Promise<CmsSessionUser | null>;
}

export async function handleCmsMiddleware(
  context: Pick<APIContext, 'url' | 'cookies' | 'locals' | 'redirect'>,
  next: MiddlewareNext,
  options: CmsMiddlewareOptions = {},
): Promise<Response> {
  const { pathname } = context.url;
  const verifySession = options.verifySession ?? verifyCmsSession;

  // 1. Resolver la sesión del usuario si existen cookies HTTP-Only de Supabase
  const sessionUser = await verifySession(context.cookies);
  context.locals.user = sessionUser;

  // 2. Control de acceso para la API del CMS (/api/cms/*)
  if (pathname.startsWith('/api/cms')) {
    const isPublicAuthRoute =
      pathname === '/api/cms/auth/login' || pathname === '/api/cms/auth/logout';

    if (!isPublicAuthRoute && !sessionUser) {
      return cmsError(
        'UNAUTHORIZED',
        'No autorizado. Se requiere una sesión activa con permisos en el CMS.',
        401,
      );
    }
  }

  // 3. Control de acceso para vistas administrativas del CMS (/admin/*)
  // Nota: /admin y /admin/recruitment (Postulaciones) conservan su propio acceso OTP/contraseña.
  if (pathname.startsWith('/admin')) {
    const isLoginPage = pathname === '/admin/login';

    if (isLoginPage && sessionUser) {
      const target = resolveSafeCmsRedirect(context.url.searchParams.get('redirect'));
      return context.redirect(target);
    }

    if (isProtectedCmsViewPath(pathname) && !sessionUser) {
      const redirectUrl = `/admin/login?redirect=${encodeURIComponent(pathname)}`;
      return context.redirect(redirectUrl);
    }
  }

  const response = await next();

  // 4. Cabeceras estrictas de prevención de caché para endpoints y vistas administrativas
  if (pathname.startsWith('/admin') || pathname.startsWith('/api/cms')) {
    response.headers.set(
      'Cache-Control',
      'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
    );
    response.headers.set('Pragma', 'no-cache');
  }

  return response;
}
