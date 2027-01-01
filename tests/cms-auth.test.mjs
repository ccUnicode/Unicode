import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const authModule = await server.ssrLoadModule('/src/lib/cms/auth.ts');
const clientModule = await server.ssrLoadModule('/src/lib/cms/client.ts');
const dashboardModule = await server.ssrLoadModule('/src/lib/cms/dashboard.ts');
const middlewareModule = await server.ssrLoadModule('/src/lib/cms/middleware.ts');
const loginRouteModule = await server.ssrLoadModule('/src/pages/api/cms/auth/login.ts');

function createMockCookieStore(initial = {}) {
  const jar = new Map(
    Object.entries(initial).map(([name, value]) => [name, { value, options: {} }])
  );
  return {
    jar,
    set(name, value, options) {
      jar.set(name, { value, options });
    },
    delete(name) {
      jar.delete(name);
    },
    get(name) {
      return jar.get(name);
    },
  };
}

test('mapDbRoleToAppRole maps database roles to application roles correctly', () => {
  const admin = authModule.mapDbRoleToAppRole('admin');
  assert.equal(admin.role, 'admin');
  assert.equal(admin.canPublish, true);

  const dcc = authModule.mapDbRoleToAppRole('dcc');
  assert.equal(dcc.role, 'approver');
  assert.equal(dcc.canPublish, true);

  const director = authModule.mapDbRoleToAppRole('director');
  assert.equal(director.role, 'approver');
  assert.equal(director.canPublish, true);

  const delegate = authModule.mapDbRoleToAppRole('delegate');
  assert.equal(delegate.role, 'editor');
  assert.equal(delegate.canPublish, true);
});

test('getAuthCookieOptions enforces HTTP-Only, Lax and 7-day duration', () => {
  const options = authModule.getAuthCookieOptions();
  assert.equal(options.httpOnly, true);
  assert.equal(options.sameSite, 'lax');
  assert.equal(options.path, '/');
  assert.equal(options.maxAge, 7 * 24 * 60 * 60);
});

test('CMS_AUTH_COOKIES contains standard cookie keys', () => {
  assert.equal(authModule.CMS_AUTH_COOKIES.ACCESS_TOKEN, 'sb-access-token');
  assert.equal(authModule.CMS_AUTH_COOKIES.REFRESH_TOKEN, 'sb-refresh-token');
});

test('setAuthCookies sets access and refresh tokens with correct options', () => {
  const mockCookies = createMockCookieStore();

  authModule.setAuthCookies(mockCookies, 'test-access-token', 'test-refresh-token');

  assert.ok(mockCookies.jar.has('sb-access-token'));
  assert.equal(mockCookies.jar.get('sb-access-token').value, 'test-access-token');
  assert.equal(mockCookies.jar.get('sb-access-token').options.httpOnly, true);

  assert.ok(mockCookies.jar.has('sb-refresh-token'));
  assert.equal(mockCookies.jar.get('sb-refresh-token').value, 'test-refresh-token');
  assert.equal(mockCookies.jar.get('sb-refresh-token').options.httpOnly, true);

  authModule.clearAuthCookies(mockCookies);
  assert.equal(mockCookies.jar.has('sb-access-token'), false);
  assert.equal(mockCookies.jar.has('sb-refresh-token'), false);
});

test('resolveSafeCmsRedirect defaults to /admin/dashboard and blocks external, /admin/cms or non-CMS routes', () => {
  assert.equal(authModule.CMS_DEFAULT_DASHBOARD_PATH, '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect(null), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect(''), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin'), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/recruitment'), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/login'), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/cms'), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/cms/events'), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('https://evil.example/admin/dashboard'), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('//evil.example/admin/dashboard'), '/admin/dashboard');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/events?status=draft'), '/admin/events?status=draft');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/projects'), '/admin/projects');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/projects?area_scope=ID'), '/admin/projects?area_scope=ID');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/call'), '/admin/call');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/reviews'), '/admin/reviews');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/dashboard'), '/admin/dashboard');
  assert.equal(middlewareModule.isProtectedCmsViewPath('/admin/projects'), true);
});

test('login opens /admin/dashboard while keeping Postulaciones (/admin and /admin/recruitment) untouched', async () => {
  const createMockContext = (rawUrl, cookies) => ({
    url: new URL(rawUrl),
    cookies,
    locals: {},
    redirect(location, status = 302) {
      return new Response(null, { status, headers: { Location: location } });
    },
  });

  const makeMockSessionUser = (userId = 'user-dir-id') => ({
    id: userId,
    email: 'director.id@ccunicode.org',
    role: 'approver',
    dbRole: 'director',
    areaScope: 'ID',
    canPublish: true,
  });

  const unauthCookies = createMockCookieStore();

  // 1. Sin sesión, /admin/dashboard redirige al login con redirect seguro
  const dashUnauthRes = await middlewareModule.handleCmsMiddleware(
    createMockContext('http://localhost:4321/admin/dashboard', unauthCookies),
    async () => new Response('dashboard', { status: 200 }),
    { verifySession: async () => null },
  );
  assert.equal(dashUnauthRes.status, 302);
  assert.equal(
    dashUnauthRes.headers.get('Location'),
    '/admin/login?redirect=%2Fadmin%2Fdashboard',
  );

  // 2. Postulaciones (/admin y /admin/recruitment) pasan sin redirección del CMS
  for (const recruitmentPath of ['/admin', '/admin/recruitment']) {
    const res = await middlewareModule.handleCmsMiddleware(
      createMockContext(`http://localhost:4321${recruitmentPath}`, unauthCookies),
      async () => new Response('postulaciones-ok', { status: 200 }),
      { verifySession: async () => null },
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'postulaciones-ok');
  }
  assert.equal(middlewareModule.isProtectedCmsViewPath('/admin'), false);
  assert.equal(middlewareModule.isProtectedCmsViewPath('/admin/recruitment'), false);
  assert.equal(middlewareModule.isProtectedCmsViewPath('/admin/cms'), false);
  assert.equal(middlewareModule.isProtectedCmsViewPath('/admin/reviews'), true);
  assert.equal(middlewareModule.isProtectedCmsViewPath('/admin/dashboard'), true);

  // 3. Iniciar sesión vía POST /api/cms/auth/login setea cookies y retorna redirectTo = /admin/dashboard
  const sessionCookies = createMockCookieStore();
  const loginRes = await loginRouteModule.handleCmsLoginPost(
    new Request('http://localhost:4321/api/cms/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'director.id@ccunicode.org', password: 'secret-password' }),
    }),
    sessionCookies,
    {
      signIn: async () => ({
        session: {
          access_token: 'valid-access-token-123456',
          refresh_token: 'valid-refresh-token-123456',
        },
        permissions: {
          ...makeMockSessionUser(),
          isActive: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    },
  );
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.success, true);
  assert.equal(loginBody.data.redirectTo, '/admin/dashboard');
  assert.equal(sessionCookies.jar.get('sb-access-token')?.value, 'valid-access-token-123456');
  assert.equal(sessionCookies.jar.get('sb-access-token')?.options.httpOnly, true);
  assert.equal(sessionCookies.jar.get('sb-refresh-token')?.value, 'valid-refresh-token-123456');

  // 4. Con la sesión activa, /admin/login redirige a /admin/dashboard
  const verifyActiveSession = async (jar) =>
    jar.get('sb-access-token')?.value === 'valid-access-token-123456'
      ? makeMockSessionUser()
      : null;

  const loginAlreadyAuthRes = await middlewareModule.handleCmsMiddleware(
    createMockContext('http://localhost:4321/admin/login', sessionCookies),
    async () => new Response('login', { status: 200 }),
    { verifySession: verifyActiveSession },
  );
  assert.equal(loginAlreadyAuthRes.status, 302);
  assert.equal(loginAlreadyAuthRes.headers.get('Location'), '/admin/dashboard');

  // 5. Con la sesión activa, /admin/dashboard abre con 200, no-store y locals.user cargado
  const dashCtx = createMockContext('http://localhost:4321/admin/dashboard', sessionCookies);
  const dashAuthRes = await middlewareModule.handleCmsMiddleware(
    dashCtx,
    async () => new Response('dashboard-ok', { status: 200 }),
    { verifySession: verifyActiveSession },
  );
  assert.equal(dashAuthRes.status, 200);
  assert.equal(await dashAuthRes.text(), 'dashboard-ok');
  assert.equal(dashCtx.locals.user?.email, 'director.id@ccunicode.org');
  assert.match(dashAuthRes.headers.get('Cache-Control') ?? '', /no-store/);

  // 6. El contexto del panel incluye accesos CMS y enlaces coordinados a Postulaciones
  const dashboardCtx = dashboardModule.buildCmsDashboardContext(dashCtx.locals.user);
  assert.equal(dashboardCtx.roleLabel, 'Director de Área');
  assert.ok(dashboardCtx.links.some((link) => link.href === '/admin' && link.group === 'recruitment'));
  assert.ok(
    dashboardCtx.links.some(
      (link) => link.href === '/admin/recruitment' && link.group === 'recruitment',
    ),
  );
  assert.ok(dashboardCtx.links.some((link) => link.href === '/api/cms/events' && link.group === 'cms'));

  // 7. La vista SSR src/pages/admin/dashboard.astro existe y no referencia /admin/cms
  const dashboardSource = await readFile(
    new URL('../src/pages/admin/dashboard.astro', import.meta.url),
    'utf8',
  );
  assert.match(dashboardSource, /export const prerender = false/);
  assert.match(dashboardSource, /Astro\.locals\.user/);
  assert.doesNotMatch(dashboardSource, /\/admin\/cms/);
});

test('signOutCmsUser revokes only the target session without affecting another independent session', async () => {
  const activeTokens = new Set(['token-user-a', 'token-user-b']);

  const cookiesA = createMockCookieStore({
    'sb-access-token': 'token-user-a',
    'sb-refresh-token': 'refresh-user-a',
  });
  const cookiesB = createMockCookieStore({
    'sb-access-token': 'token-user-b',
    'sb-refresh-token': 'refresh-user-b',
  });

  const createMockAuthClientForStore = () => ({
    auth: {
      async getUser(jwt) {
        if (!activeTokens.has(jwt)) {
          return { data: { user: null }, error: new Error('Session revoked') };
        }
        return {
          data: {
            user: {
              id: jwt === 'token-user-a' ? 'user-a' : 'user-b',
              email: jwt === 'token-user-a' ? 'a@ccunicode.org' : 'b@ccunicode.org',
            },
          },
          error: null,
        };
      },
      async refreshSession() {
        return { data: { session: null, user: null }, error: new Error('No refresh') };
      },
    },
  });

  const loadPermissions = async (userId) => ({
    id: userId,
    email: userId === 'user-a' ? 'a@ccunicode.org' : 'b@ccunicode.org',
    role: 'approver',
    dbRole: 'director',
    areaScope: 'ID',
    canPublish: true,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  // Ambas sesiones activas inicialmente
  const sessionABefore = await authModule.verifyCmsSession(cookiesA, {
    authClient: createMockAuthClientForStore(),
    loadPermissions,
  });
  const sessionBBefore = await authModule.verifyCmsSession(cookiesB, {
    authClient: createMockAuthClientForStore(),
    loadPermissions,
  });
  assert.equal(sessionABefore?.email, 'a@ccunicode.org');
  assert.equal(sessionBBefore?.email, 'b@ccunicode.org');

  // Cerrar sesión únicamente de A
  await authModule.signOutCmsUser(cookiesA, {
    revokeSession: async (token) => {
      activeTokens.delete(token);
    },
  });

  assert.equal(cookiesA.jar.has('sb-access-token'), false);
  assert.equal(activeTokens.has('token-user-a'), false);
  assert.equal(activeTokens.has('token-user-b'), true);

  // Verificar que A queda sin sesión y B sigue completamente activa
  const sessionAAfter = await authModule.verifyCmsSession(cookiesA, {
    authClient: createMockAuthClientForStore(),
    loadPermissions,
  });
  const sessionBAfter = await authModule.verifyCmsSession(cookiesB, {
    authClient: createMockAuthClientForStore(),
    loadPermissions,
  });
  assert.equal(sessionAAfter, null);
  assert.equal(sessionBAfter?.email, 'b@ccunicode.org');
});

test('cmsResponse and cmsError produce standardized JSON envelopes', async () => {
  const resSuccess = clientModule.cmsResponse({ message: 'ok' }, 200);
  assert.equal(resSuccess.status, 200);
  const dataSuccess = await resSuccess.json();
  assert.equal(dataSuccess.success, true);
  assert.equal(dataSuccess.data.message, 'ok');
  assert.ok(dataSuccess.meta?.timestamp);

  const resError = clientModule.cmsError('UNAUTHORIZED', 'No autorizado', 401);
  assert.equal(resError.status, 401);
  const dataError = await resError.json();
  assert.equal(dataError.success, false);
  assert.equal(dataError.error.code, 'UNAUTHORIZED');
  assert.equal(dataError.error.message, 'No autorizado');
});
