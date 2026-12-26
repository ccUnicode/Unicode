import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const navModule = await server.ssrLoadModule('/src/lib/cms/navigation.ts');
const shellModule = await server.ssrLoadModule('/src/scripts/cms-shell.ts');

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
  canPublish: false,
};

const delegateRrppUser = {
  id: '00000000-0000-0000-0000-000000000005',
  email: 'delegate.rrpp@example.com',
  role: 'editor',
  dbRole: 'delegate',
  areaScope: 'RRPP',
  canPublish: false,
};

const delegateGthUser = {
  id: '00000000-0000-0000-0000-000000000006',
  email: 'delegate.gth@example.com',
  role: 'editor',
  dbRole: 'delegate',
  areaScope: 'GTH',
  canPublish: false,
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
  assert.equal(navModule.isCmsRouteActive('/admin/cms', '/admin/cms', true), true);
  assert.equal(navModule.isCmsRouteActive('/admin/cms/reviews', '/admin/cms', true), false);
  assert.equal(navModule.isCmsRouteActive('/admin/events/new', '/admin/events'), true);
  assert.equal(navModule.isCmsRouteActive('/admin/events-archive', '/admin/events'), false);
});

test('pending points to /admin/cms/reviews and every available nav link maps to an existing page', () => {
  const pendingItem = navModule.getCmsNavItemById('pending');
  assert.equal(pendingItem?.href, '/admin/cms/reviews');
  assert.equal(pendingItem?.available, false);

  const availableItems = navModule.CMS_BASE_NAV_ITEMS.filter((item) => item.available);
  assert.ok(availableItems.length >= 2, 'Expected at least dashboard and recruitment to be active');

  for (const item of availableItems) {
    const cleanRoute = item.href.replace(/^\/+|\/+$/g, '');
    const directPagePath = fileURLToPath(
      new URL(`../src/pages/${cleanRoute}.astro`, import.meta.url),
    );
    const indexPagePath = fileURLToPath(
      new URL(`../src/pages/${cleanRoute}/index.astro`, import.meta.url),
    );
    const pageExists = existsSync(directPagePath) || existsSync(indexPagePath);
    assert.equal(
      pageExists,
      true,
      `Active sidebar link "${item.id}" (${item.href}) must resolve to an existing page in src/pages`,
    );
  }

  const pendingIds = navModule.CMS_BASE_NAV_ITEMS.filter((item) => !item.available).map(
    (item) => item.id,
  );
  assert.deepEqual(pendingIds, [
    'events',
    'projects',
    'call',
    'news',
    'alliances',
    'institutional',
    'pending',
    'audit',
    'permissions',
  ]);
});

function createMockCmsDom() {
  let focusedEl = null;
  const docListeners = new Map();

  function makeElement(tag, id = '', attrs = {}) {
    const attributeMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    const listeners = new Map();

    const el = {
      tagName: tag.toUpperCase(),
      id,
      dataset: {},
      disabled: false,
      inert: false,
      textContent: '',
      style: { overflow: '' },
      children: [],
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (name, force) => {
          const shouldHave = force === undefined ? !classes.has(name) : Boolean(force);
          if (shouldHave) classes.add(name);
          else classes.delete(name);
          return shouldHave;
        },
        contains: (name) => classes.has(name),
      },
      setAttribute: (k, v) => attributeMap.set(k, String(v)),
      getAttribute: (k) => (attributeMap.has(k) ? attributeMap.get(k) : null),
      hasAttribute: (k) => attributeMap.has(k),
      removeAttribute: (k) => attributeMap.delete(k),
      addEventListener: (type, fn) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      click: () => {
        for (const fn of listeners.get('click') ?? []) fn({ preventDefault() {} });
      },
      focus: () => {
        focusedEl = el;
      },
    };
    return el;
  }

  const openBtn = makeElement('button', 'open-btn');
  const closeBtn = makeElement('button', 'close-btn');
  const navLink = makeElement('a', 'dashboard-link', { href: '/admin/cms' });
  const sidebarLogoutBtn = makeElement('button', 'sidebar-logout');
  const headerLogoutBtn = makeElement('button', 'header-logout');
  const retryBtn = makeElement('button', 'logout-retry');
  const dismissBtn = makeElement('button', 'logout-dismiss');
  const errorBanner = makeElement('div', 'cms-logout-error', { class: 'hidden' });
  const errorText = makeElement('span', 'cms-logout-error-text');
  const backdrop = makeElement('div', 'cms-sidebar-backdrop', { class: 'hidden' });

  const sidebarFocusable = [closeBtn, navLink, sidebarLogoutBtn];
  const sidebar = makeElement('aside', 'cms-sidebar', { class: '-translate-x-full' });
  sidebar.querySelectorAll = (selector) => {
    if (selector.includes('data-cms-tab-locked')) {
      if (selector.startsWith('[')) {
        return sidebarFocusable.filter((el) => el.hasAttribute('data-cms-tab-locked'));
      }
      return sidebarFocusable.filter((el) => !el.hasAttribute('data-cms-tab-locked'));
    }
    return sidebarFocusable;
  };
  sidebar.querySelector = () => closeBtn;

  const byId = new Map([
    ['cms-sidebar', sidebar],
    ['cms-sidebar-backdrop', backdrop],
    ['cms-logout-error', errorBanner],
    ['cms-logout-error-text', errorText],
  ]);

  const doc = {
    body: { style: { overflow: '' } },
    documentElement: { dataset: {} },
    getElementById: (id) => byId.get(id) ?? null,
    querySelector: (sel) => {
      if (sel === '[data-cms-sidebar-open]') return openBtn;
      if (sel === '[data-cms-logout-retry]') return retryBtn;
      if (sel === '[data-cms-logout-dismiss]') return dismissBtn;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '[data-cms-sidebar-close]') return [closeBtn];
      if (sel === '[data-cms-logout]') return [headerLogoutBtn, sidebarLogoutBtn];
      if (sel.includes('[data-cms-logout]') && sel.includes('[data-cms-logout-retry]')) {
        return [headerLogoutBtn, sidebarLogoutBtn, retryBtn];
      }
      return [];
    },
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    dispatchKeydown: (key) => {
      for (const fn of docListeners.get('keydown') ?? []) {
        fn({ key, preventDefault() {} });
      }
    },
  };

  return {
    doc,
    openBtn,
    closeBtn,
    navLink,
    sidebar,
    backdrop,
    headerLogoutBtn,
    sidebarLogoutBtn,
    retryBtn,
    errorBanner,
    errorText,
    getFocused: () => focusedEl,
  };
}

test('mobile sidebar removes hidden links from tab order, focuses menu on open, and restores focus on Escape', () => {
  const dom = createMockCmsDom();
  const win = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    fetch: async () => new Response(null, { status: 200 }),
    location: { assign() {} },
  };

  shellModule.setupCmsShell({
    doc: dom.doc,
    win,
    isDesktopViewport: () => false,
  });

  // Inicialmente cerrado en móvil: fuera del orden de tabulación
  assert.equal(dom.sidebar.inert, true);
  assert.equal(dom.sidebar.getAttribute('aria-hidden'), 'true');
  assert.equal(dom.navLink.getAttribute('tabindex'), '-1');
  assert.equal(dom.closeBtn.getAttribute('tabindex'), '-1');

  // Al abrir el menú en móvil: habilita tabulación y lleva el foco al menú
  dom.openBtn.click();
  assert.equal(dom.sidebar.inert, false);
  assert.equal(dom.sidebar.getAttribute('aria-hidden'), null);
  assert.equal(dom.navLink.getAttribute('tabindex'), null);
  assert.equal(dom.getFocused(), dom.closeBtn);

  // Al cerrar con Escape: vuelve a sacar del foco y devuelve el foco a openBtn
  dom.doc.dispatchKeydown('Escape');
  assert.equal(dom.sidebar.inert, true);
  assert.equal(dom.sidebar.getAttribute('aria-hidden'), 'true');
  assert.equal(dom.navLink.getAttribute('tabindex'), '-1');
  assert.equal(dom.getFocused(), dom.openBtn);
});

test('logout does not navigate when POST fails, shows error banner, and navigates on successful retry', async () => {
  const dom = createMockCmsDom();
  const navigatedUrls = [];
  let shouldSucceed = false;

  const win = {
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    location: { assign: (url) => navigatedUrls.push(url) },
  };

  const shell = shellModule.setupCmsShell({
    doc: dom.doc,
    win,
    isDesktopViewport: () => true,
    navigateToLogin: (url) => navigatedUrls.push(url),
    fetchFn: async () => {
      if (!shouldSucceed) {
        return new Response(
          JSON.stringify({ error: { message: 'No se pudo revocar la sesión actual.' } }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    },
  });

  // 1. Primer intento falla: NO navega a /admin/login, rehabilita botones y muestra error
  const firstAttempt = await shell.performLogout();
  assert.equal(firstAttempt, false);
  assert.deepEqual(navigatedUrls, []);
  assert.equal(dom.headerLogoutBtn.disabled, false);
  assert.equal(dom.errorBanner.classList.contains('hidden'), false);
  assert.equal(dom.errorText.textContent, 'No se pudo revocar la sesión actual.');
  assert.equal(dom.getFocused(), dom.retryBtn);

  // 2. Reintento exitoso: oculta el error y recién navega a /admin/login
  shouldSucceed = true;
  const secondAttempt = await shell.performLogout();
  assert.equal(secondAttempt, true);
  assert.deepEqual(navigatedUrls, ['/admin/login']);
  assert.equal(dom.errorBanner.classList.contains('hidden'), true);
});

test('getCmsUserDisplayMeta returns accurate labels and workflow descriptions', () => {
  const dirMeta = navModule.getCmsUserDisplayMeta(directorIdUser);
  assert.equal(dirMeta.roleLabel, 'Director de Área');
  assert.equal(dirMeta.areaLabel, 'Investigación y Desarrollo (ID)');
  assert.equal(dirMeta.canPublishDirect, true);
  assert.equal(dirMeta.isGlobalScope, false);

  const delMeta = navModule.getCmsUserDisplayMeta(delegateIdUser);
  assert.equal(delMeta.roleLabel, 'Delegado de Área');
  assert.equal(delMeta.canPublishDirect, false);
  assert.match(delMeta.workflowLabel, /2 Pasos/);
});

test('getCmsStatusBadgeMeta resolves all editorial statuses cleanly', () => {
  assert.equal(navModule.getCmsStatusBadgeMeta('draft').label, 'Borrador');
  assert.equal(navModule.getCmsStatusBadgeMeta('pending_review').label, 'En Revisión');
  assert.equal(navModule.getCmsStatusBadgeMeta('published').label, 'Publicado');
  assert.equal(navModule.getCmsStatusBadgeMeta('archived').label, 'Archivado');
});
