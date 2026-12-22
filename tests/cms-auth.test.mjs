import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const authModule = await server.ssrLoadModule('/src/lib/cms/auth.ts');
const clientModule = await server.ssrLoadModule('/src/lib/cms/client.ts');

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
  assert.equal(delegate.canPublish, false);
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

test('resolveSafeCmsRedirect defaults to /admin/cms and blocks external or non-CMS routes', () => {
  assert.equal(authModule.resolveSafeCmsRedirect(null), '/admin/cms');
  assert.equal(authModule.resolveSafeCmsRedirect(''), '/admin/cms');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin'), '/admin/cms');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/recruitment'), '/admin/cms');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/login'), '/admin/cms');
  assert.equal(authModule.resolveSafeCmsRedirect('https://evil.example/admin/cms'), '/admin/cms');
  assert.equal(authModule.resolveSafeCmsRedirect('//evil.example/admin/cms'), '/admin/cms');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/events?status=draft'), '/admin/events?status=draft');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/call'), '/admin/call');
  assert.equal(authModule.resolveSafeCmsRedirect('/admin/cms'), '/admin/cms');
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
