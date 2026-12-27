import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const navModule = await server.ssrLoadModule('/src/lib/cms/navigation.ts');

const adminUser = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'admin@example.com',
  role: 'admin',
  dbRole: 'admin',
  areaScope: 'ALL',
  canPublish: true,
};

const dccUser = {
  id: '00000000-0000-0000-0000-000000000002',
  email: 'dcc@example.com',
  role: 'approver',
  dbRole: 'dcc',
  areaScope: 'ALL',
  canPublish: true,
};

const directorIdUser = {
  id: '00000000-0000-0000-0000-000000000003',
  email: 'director.id@example.com',
  role: 'approver',
  dbRole: 'director',
  areaScope: 'ID',
  canPublish: true,
};

const delegateIdUser = {
  id: '00000000-0000-0000-0000-000000000004',
  email: 'delegate.id@example.com',
  role: 'editor',
  dbRole: 'delegate',
  areaScope: 'ID',
  canPublish: true,
};

const delegateRrppUser = {
  id: '00000000-0000-0000-0000-000000000005',
  email: 'delegate.rrpp@example.com',
  role: 'editor',
  dbRole: 'delegate',
  areaScope: 'RRPP',
  canPublish: true,
};

const delegateGthUser = {
  id: '00000000-0000-0000-0000-000000000006',
  email: 'delegate.gth@example.com',
  role: 'editor',
  dbRole: 'delegate',
  areaScope: 'GTH',
  canPublish: true,
};

function getItemIds(user, options = {}) {
  const sections = navModule.getCmsNavigationSections(user, options);
  return sections.flatMap((section) => section.items.map((item) => item.id));
}

test('admin user sees all modules including RBAC permissions and supervision', () => {
  const ids = getItemIds(adminUser, { pendingCount: 4 });
  assert.deepEqual(ids, [
    'dashboard',
    'events',
    'projects',
    'call',
    'news',
    'alliances',
    'institutional',
    'pending',
    'audit',
    'permissions',
    'recruitment',
  ]);

  const sections = navModule.getCmsNavigationSections(adminUser, { pendingCount: 4 });
  const pendingItem = sections.flatMap((s) => s.items).find((i) => i.id === 'pending');
  assert.equal(pendingItem?.badgeCount, 4);
});

test('dcc user sees global content modules and supervision but not RBAC permissions', () => {
  const ids = getItemIds(dccUser);
  assert.ok(ids.includes('news'));
  assert.ok(ids.includes('call'));
  assert.ok(ids.includes('alliances'));
  assert.ok(ids.includes('institutional'));
  assert.ok(ids.includes('pending'));
  assert.equal(ids.includes('permissions'), false);
});

test('area director sees own modules, institutional board, supervision, and recruitment', () => {
  const ids = getItemIds(directorIdUser);
  assert.deepEqual(ids, [
    'dashboard',
    'events',
    'projects',
    'institutional',
    'pending',
    'audit',
    'recruitment',
  ]);
  assert.equal(ids.includes('news'), false);
  assert.equal(ids.includes('alliances'), false);
  assert.equal(ids.includes('call'), false);
  assert.equal(ids.includes('permissions'), false);
});

test('area delegate (ID) sees only basic editorial modules without supervision or settings', () => {
  const sections = navModule.getCmsNavigationSections(delegateIdUser);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].id, 'main');
  assert.deepEqual(
    sections[0].items.map((item) => item.id),
    ['dashboard', 'events', 'projects']
  );
});

test('RRPP and GTH delegates unlock only their domain-specific modules', () => {
  const rrppIds = getItemIds(delegateRrppUser);
  assert.deepEqual(rrppIds, ['dashboard', 'events', 'projects', 'alliances']);

  const gthIds = getItemIds(delegateGthUser);
  assert.deepEqual(gthIds, ['dashboard', 'events', 'projects', 'call', 'recruitment']);
});

test('isCmsRouteActive respects exact and prefix matching safely', () => {
  assert.equal(navModule.isCmsRouteActive('/admin/dashboard', '/admin/dashboard', true), true);
  assert.equal(navModule.isCmsRouteActive('/admin/reviews', '/admin/dashboard', true), false);
  assert.equal(navModule.isCmsRouteActive('/admin/reviews', '/admin/reviews'), true);
  assert.equal(navModule.isCmsRouteActive('/admin/events/new', '/admin/events'), true);
  assert.equal(navModule.isCmsRouteActive('/admin/events-archive', '/admin/events'), false);
});

test('navigation, sidebar, header, dashboard, and reviews use routes without /cms', async () => {
  const sections = navModule.getCmsNavigationSections(adminUser, { pendingCount: 2 });
  const items = sections.flatMap((section) => section.items);

  assert.equal(items.find((item) => item.id === 'dashboard')?.href, '/admin/dashboard');
  assert.equal(items.find((item) => item.id === 'pending')?.href, '/admin/reviews');
  assert.equal(items.find((item) => item.id === 'audit')?.href, '/admin/reviews#audit-history');
  assert.ok(items.every((item) => !item.href.includes('/admin/cms')));

  for (const relPath of [
    '../src/components/cms/CmsSidebar.astro',
    '../src/components/cms/CmsHeader.astro',
    '../src/pages/admin/dashboard.astro',
    '../src/pages/admin/reviews.astro',
  ]) {
    const source = await readFile(new URL(relPath, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\/admin\/cms/);
  }
});

test('getCmsUserDisplayMeta returns accurate labels and workflow descriptions', () => {
  const dirMeta = navModule.getCmsUserDisplayMeta(directorIdUser);
  assert.equal(dirMeta.roleLabel, 'Director de Área');
  assert.equal(dirMeta.areaLabel, 'Investigación y Desarrollo (ID)');
  assert.equal(dirMeta.canPublishDirect, true);
  assert.equal(dirMeta.canApproveReviews, true);
  assert.equal(dirMeta.isGlobalScope, false);

  const delMeta = navModule.getCmsUserDisplayMeta(delegateIdUser);
  assert.equal(delMeta.roleLabel, 'Delegado de Área');
  assert.equal(delMeta.canPublishDirect, true);
  assert.equal(delMeta.canApproveReviews, false);
  assert.match(delMeta.workflowLabel, /Revisión opcional/);
});

test('getCmsStatusBadgeMeta resolves all editorial statuses cleanly', () => {
  assert.equal(navModule.getCmsStatusBadgeMeta('draft').label, 'Borrador');
  assert.equal(navModule.getCmsStatusBadgeMeta('pending_review').label, 'En Revisión');
  assert.equal(navModule.getCmsStatusBadgeMeta('published').label, 'Publicado');
  assert.equal(navModule.getCmsStatusBadgeMeta('archived').label, 'Archivado');
});
