import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const eventsUi = await server.ssrLoadModule('/src/lib/cms/events-ui.ts');
const uploadRoute = await server.ssrLoadModule('/src/pages/api/cms/media/upload.ts');
const eventFormModule = await server.ssrLoadModule('/src/scripts/cms-event-form.ts');
const eventsListModule = await server.ssrLoadModule('/src/scripts/cms-events-list.ts');

const PNG_MAGIC_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const WEBP_MAGIC_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockElement(tag, id = '', initialClasses = '') {
  const attrs = new Map();
  const classes = new Set(initialClasses.split(/\s+/).filter(Boolean));
  const listeners = new Map();

  const el = {
    tagName: tag.toUpperCase(),
    id,
    dataset: {},
    value: '',
    src: '',
    href: '',
    type: '',
    alt: '',
    loading: '',
    checked: false,
    disabled: false,
    files: null,
    className: initialClasses,
    children: [],
    style: { overflow: '' },
    _text: '',
    get textContent() {
      if (this.children.length > 0) {
        return this.children.map((c) => c.textContent ?? '').join('');
      }
      return this._text;
    },
    set textContent(val) {
      this._text = String(val ?? '');
      this.children = [];
    },
    get innerHTML() {
      return this._text;
    },
    set innerHTML(val) {
      this._text = String(val ?? '');
      if (val === '') this.children = [];
    },
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains: (name) => classes.has(name),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    click() {
      for (const fn of listeners.get('click') ?? []) {
        fn({ currentTarget: el, preventDefault() {} });
      }
    },
    dispatchChange() {
      for (const fn of listeners.get('change') ?? []) {
        fn({ currentTarget: el, preventDefault() {} });
      }
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    scrollIntoView() {},
  };

  return el;
}

function createEventFormDom({ mode = 'create', eventId = '', canPublish = true, userArea = 'ID' } = {}) {
  const byId = new Map();
  const register = (tag, id, classes = '') => {
    const el = createMockElement(tag, id, classes);
    byId.set(id, el);
    return el;
  };

  const root = register('div', 'cms-event-form-root');
  root.dataset.mode = mode;
  root.dataset.eventId = eventId;
  root.dataset.canPublish = String(canPublish);
  root.dataset.userArea = userArea;

  register('form', 'cms-event-form', mode === 'edit' ? 'hidden' : '');
  register('div', 'event-form-loading', mode === 'edit' ? '' : 'hidden');
  register('div', 'event-status-badge-container');
  register('div', 'event-form-alert', 'hidden');
  register('span', 'event-form-alert-text');
  register('button', 'event-form-alert-close');

  register('input', 'event-title');
  register('input', 'event-slug');
  register('input', 'event-summary');
  register('textarea', 'event-description');
  register('input', 'event-date');
  register('input', 'event-end-date');
  register('input', 'event-display-date');
  register('input', 'event-time-range');
  register('input', 'event-location');
  const category = register('select', 'event-category');
  category.value = 'Workshop';
  const area = register('select', 'event-area-scope');
  area.value = userArea;
  register('input', 'event-speaker');
  register('input', 'event-thumbnail-url');
  register('input', 'event-thumbnail-file');
  register('img', 'event-thumbnail-preview', 'hidden');
  register('div', 'event-thumbnail-placeholder');
  register('p', 'event-upload-status', 'hidden');
  register('input', 'event-external-url');
  const attendees = register('input', 'event-attendees');
  attendees.value = '0';
  register('textarea', 'event-highlights');
  register('input', 'event-featured');

  register('button', 'btn-publish-direct');
  register('button', 'btn-submit-review');
  register('button', 'btn-save-draft');
  register('div', 'approver-extra-actions', mode === 'edit' ? '' : 'hidden');
  register('button', 'btn-return-draft');
  register('button', 'btn-archive-event');
  register('dialog', 'event-reject-modal');
  register('textarea', 'event-review-comment');
  register('button', 'confirm-return-draft-btn');

  const doc = {
    body: { style: { overflow: '' } },
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => createMockElement(tag),
  };

  return { doc, byId };
}

function createEventsListDom() {
  const byId = new Map();
  const register = (tag, id, classes = '') => {
    const el = createMockElement(tag, id, classes);
    byId.set(id, el);
    return el;
  };

  const root = register('div', 'cms-events-list-root');
  root.dataset.canPublish = 'true';
  root.dataset.isGlobal = 'true';
  root.dataset.userArea = 'ALL';

  register('div', 'events-list-loading');
  register('div', 'events-list-error', 'hidden');
  register('span', 'events-list-error-text');
  register('div', 'events-list-empty', 'hidden');
  register('div', 'events-table-container', 'hidden');
  const tbody = register('tbody', 'events-table-tbody');
  register('span', 'events-pagination-summary');
  register('button', 'events-prev-page');
  register('button', 'events-next-page');
  register('button', 'events-retry-btn');
  register('input', 'events-search-input');
  register('select', 'events-category-filter');
  register('select', 'events-area-filter');
  register('dialog', 'events-action-modal');
  register('p', 'events-action-modal-text');
  register('button', 'events-action-confirm-btn');

  const tabAll = createMockElement('button', 'tab-all');
  tabAll.dataset.statusTab = '';
  const tabPublished = createMockElement('button', 'tab-published');
  tabPublished.dataset.statusTab = 'published';
  const tabDraft = createMockElement('button', 'tab-draft');
  tabDraft.dataset.statusTab = 'draft';
  const tabs = [tabAll, tabPublished, tabDraft];

  const doc = {
    body: { style: { overflow: '' } },
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => createMockElement(tag),
    querySelectorAll: (sel) => (sel === '[data-status-tab]' ? tabs : []),
  };

  return { doc, byId, tbody, tabAll, tabPublished, tabDraft };
}

test('slugifyEventTitle generates clean kebab-case slugs without accents', () => {
  assert.equal(
    eventsUi.slugifyEventTitle('Taller de Introducción a IA & Visión!'),
    'taller-de-introduccion-a-ia-vision',
  );
  assert.equal(eventsUi.slugifyEventTitle('   Frontiers   2026  '), 'frontiers-2026');
});

test('date input helpers convert between ISO-8601 and YYYY-MM-DD', () => {
  assert.equal(eventsUi.toDateInputValue('2026-12-15T00:00:00Z'), '2026-12-15');
  assert.equal(eventsUi.toDateInputValue(null), '');
  assert.equal(eventsUi.fromDateInputToIso('2026-12-15'), '2026-12-15T00:00:00Z');
  assert.equal(eventsUi.fromDateInputToIso(''), null);
});

test('validateEventImageFile enforces WebP/PNG and 5 MB limit', () => {
  assert.deepEqual(eventsUi.validateEventImageFile({ type: 'image/webp', size: 1024 * 1024 }), {
    valid: true,
  });
  assert.deepEqual(eventsUi.validateEventImageFile({ type: 'image/png', size: 5 * 1024 * 1024 }), {
    valid: true,
  });

  const badType = eventsUi.validateEventImageFile({ type: 'image/jpeg', size: 500_000 });
  assert.equal(badType.valid, false);
  assert.match(badType.error, /WebP/);

  const tooLarge = eventsUi.validateEventImageFile({ type: 'image/webp', size: 6 * 1024 * 1024 });
  assert.equal(tooLarge.valid, false);
  assert.match(tooLarge.error, /5 MB/);
});

test('buildEventPayload maps form fields to CMS-13 API contract', () => {
  const payload = eventsUi.buildEventPayload({
    title: 'Workshop de Astro',
    slug: '',
    summary: 'Resumen breve',
    description: 'Descripción completa del evento.',
    eventDate: '2026-12-20',
    endDate: '',
    displayDate: '20 Dic 2026',
    timeRange: '10:00 AM - 12:00 PM',
    location: 'Auditorio FIIS',
    category: 'Workshop',
    areaScope: 'id',
    speaker: 'Ana Pérez',
    thumbnailUrl: 'https://example.com/banner.webp',
    externalUrl: 'https://lu.ma/unicode-astro',
    attendeesCount: '45',
    highlightsText: 'Certificado\nNetworking, Demos',
    isFeatured: true,
  });

  assert.equal(payload.slug, 'workshop-de-astro');
  assert.equal(payload.event_date, '2026-12-20T00:00:00Z');
  assert.equal(payload.end_date, null);
  assert.equal(payload.area_scope, 'ID');
  assert.equal(payload.attendees_count, 45);
  assert.deepEqual(payload.highlights, ['Certificado', 'Networking', 'Demos']);
  assert.equal(payload.is_featured, true);
});

test('event form creates with PNG, edits with WebP via /api/cms/media/upload, and preserves uploaded URL on save retry', async () => {
  const storageUploads = [];
  const mockStorageClient = {
    storage: {
      from(bucket) {
        return {
          async upload(path, bytes, opts) {
            storageUploads.push({ bucket, path, size: bytes.byteLength, contentType: opts.contentType });
            return { data: { path }, error: null };
          },
          getPublicUrl(path) {
            return {
              data: {
                publicUrl: `https://storage.unicode.test/object/public/${bucket}/${path}`,
              },
            };
          },
        };
      },
    },
  };

  const directorIdUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'director.id@ccunicode.org',
    role: 'approver',
    dbRole: 'director',
    areaScope: 'ID',
    canPublish: true,
  };

  // --- A) CREACIÓN CON PNG + FALLO EN POST /api/cms/events + REINTENTO SIN RE-SUBIR ---
  const createDom = createEventFormDom({ mode: 'create', canPublish: true, userArea: 'ID' });
  createDom.byId.get('event-title').value = 'Hackathon IA 2026';
  createDom.byId.get('event-description').value = 'Competencia de IA aplicada.';
  createDom.byId.get('event-date').value = '2026-12-28';
  createDom.byId.get('event-location').value = 'FIIS UNI';

  const pngFile = new File([PNG_MAGIC_BYTES], 'banner-ia.png', { type: 'image/png' });
  createDom.byId.get('event-thumbnail-file').files = [pngFile];

  let failNextEventPost = true;
  const savedPayloads = [];

  const createFetch = async (url, init = {}) => {
    if (url === '/api/cms/media/upload') {
      const req = new Request('http://localhost:4321/api/cms/media/upload', {
        method: init.method || 'POST',
        body: init.body,
      });
      return uploadRoute.handlePostCmsMediaUpload(req, { user: directorIdUser }, undefined, {
        storageClient: mockStorageClient,
      });
    }

    if (url === '/api/cms/events' && init.method === 'POST') {
      if (failNextEventPost) {
        failNextEventPost = false;
        return new Response(
          JSON.stringify({ error: { message: 'Conflicto temporal al guardar evento.' } }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const body = JSON.parse(init.body);
      savedPayloads.push(body);
      return new Response(
        JSON.stringify({
          data: {
            id: 'evt-created-1',
            ...body,
            status: 'draft',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const createController = eventFormModule.initCmsEventForm({
    doc: createDom.doc,
    win: { fetch: createFetch, location: { href: '' } },
    fetchFn: createFetch,
    navigateTo: () => {},
  });

  createDom.byId.get('event-thumbnail-file').dispatchChange();

  // Primer intento: sube PNG a /api/cms/media/upload (éxito), pero falla POST /api/cms/events
  await createController.handleSave('save');
  assert.equal(storageUploads.length, 1);
  assert.equal(storageUploads[0].bucket, 'events-media');
  assert.equal(storageUploads[0].contentType, 'image/png');
  assert.match(storageUploads[0].path, /^ID\/banner-ia-.*\.png$/);

  const preservedPngUrl = createDom.byId.get('event-thumbnail-url').value;
  assert.match(preservedPngUrl, /^https:\/\/storage\.unicode\.test\/object\/public\/events-media\/ID\//);
  assert.match(createDom.byId.get('event-form-alert-text').textContent, /Conflicto temporal/);

  // Reintento: NO vuelve a subir el archivo (storageUploads sigue en 1) y guarda el evento con la URL conservada
  await createController.handleSave('save');
  assert.equal(storageUploads.length, 1);
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].thumbnail_url, preservedPngUrl);

  // --- B) EDICIÓN CON ARCHIVO WEBP REAL ---
  const editDom = createEventFormDom({
    mode: 'edit',
    eventId: 'evt-created-1',
    canPublish: true,
    userArea: 'ID',
  });

  let patchedEventBody = null;
  const editFetch = async (url, init = {}) => {
    if (url === '/api/cms/events/evt-created-1' && (!init.method || init.method === 'GET')) {
      return new Response(
        JSON.stringify({
          data: {
            id: 'evt-created-1',
            title: 'Hackathon IA 2026',
            slug: 'hackathon-ia-2026',
            summary: null,
            description: 'Competencia de IA aplicada.',
            event_date: '2026-12-28T00:00:00Z',
            end_date: null,
            display_date: null,
            time_range: null,
            location: 'FIIS UNI',
            category: 'Hackathon',
            area_scope: 'ID',
            speaker: null,
            thumbnail_url: preservedPngUrl,
            external_url: null,
            attendees_count: 80,
            highlights: [],
            is_featured: false,
            status: 'draft',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url === '/api/cms/media/upload') {
      const req = new Request('http://localhost:4321/api/cms/media/upload', {
        method: 'POST',
        body: init.body,
      });
      return uploadRoute.handlePostCmsMediaUpload(req, { user: directorIdUser }, undefined, {
        storageClient: mockStorageClient,
      });
    }

    if (url === '/api/cms/events/evt-created-1' && init.method === 'PATCH') {
      patchedEventBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          data: {
            id: 'evt-created-1',
            ...patchedEventBody,
            status: 'draft',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    throw new Error(`Unexpected edit fetch: ${url}`);
  };

  const editController = eventFormModule.initCmsEventForm({
    doc: editDom.doc,
    win: { fetch: editFetch, location: { href: '' } },
    fetchFn: editFetch,
  });
  await editController.initialLoadPromise;

  const webpFile = new File([WEBP_MAGIC_BYTES], 'nuevo-banner.webp', { type: 'image/webp' });
  editDom.byId.get('event-thumbnail-file').files = [webpFile];
  editDom.byId.get('event-thumbnail-file').dispatchChange();

  await editController.handleSave('save');
  assert.equal(storageUploads.length, 2);
  assert.equal(storageUploads[1].contentType, 'image/webp');
  assert.match(patchedEventBody.thumbnail_url, /\.webp$/);
});

test('events list ignores out-of-order responses and errors when an older filter request finishes last', async () => {
  const listDom = createEventsListDom();
  const initialReq = makeDeferred();
  const secondReq = makeDeferred();
  const slowStaleErrorReq = makeDeferred();
  const thirdReq = makeDeferred();

  let callIndex = 0;
  const fetchFn = (url) => {
    callIndex += 1;
    if (callIndex === 1) {
      assert.match(url, /page=1/);
      return initialReq.promise;
    }
    if (callIndex === 2) {
      assert.match(url, /status=published/);
      return secondReq.promise;
    }
    if (callIndex === 3) {
      assert.match(url, /status=draft/);
      return slowStaleErrorReq.promise;
    }
    return thirdReq.promise;
  };

  const controller = eventsListModule.initCmsEventsList({
    doc: listDom.doc,
    win: { fetch: fetchFn },
    fetchFn,
  });

  // Antes de que responda la consulta #1 (Todos), el usuario cambia al filtro "Publicados" (consulta #2)
  listDom.tabPublished.click();

  // La consulta #2 (vigente) responde primero
  secondReq.resolve(
    new Response(
      JSON.stringify({
        data: [
          {
            id: 'ev-pub-1',
            title: 'Evento Publicado Vigente',
            slug: 'evento-publicado-vigente',
            event_date: '2026-12-20T00:00:00Z',
            display_date: '20 Dic 2026',
            location: 'FIIS',
            category: 'Summit',
            area_scope: 'ID',
            thumbnail_url: '/banner.webp',
            status: 'published',
          },
        ],
        pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(listDom.tbody.children.length, 1);
  assert.match(listDom.tbody.children[0].textContent, /Evento Publicado Vigente/);

  // Ahora la consulta #1 (vieja) termina AL FINAL con otros datos: debe ser ignorada por completo
  initialReq.resolve(
    new Response(
      JSON.stringify({
        data: [
          {
            id: 'ev-old-1',
            title: 'Evento Viejo Obsoleto',
            slug: 'evento-viejo-obsoleto',
            event_date: '2026-11-01T00:00:00Z',
            display_date: '01 Nov 2026',
            location: 'FIIS',
            category: 'Charla',
            area_scope: 'ACD',
            thumbnail_url: '/old.webp',
            status: 'draft',
          },
        ],
        pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );
  await controller.initialFetchPromise;
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(listDom.tbody.children.length, 1);
  assert.match(listDom.tbody.children[0].textContent, /Evento Publicado Vigente/);
  assert.doesNotMatch(listDom.tbody.children[0].textContent, /Evento Viejo Obsoleto/);

  // También si una consulta vieja (#3) falla DESPUÉS de que la nueva (#4) ya pintó la tabla, no debe mostrar error
  listDom.tabDraft.click(); // lanza #3
  listDom.tabAll.click(); // lanza #4
  thirdReq.resolve(
    new Response(
      JSON.stringify({
        data: [
          {
            id: 'ev-final',
            title: 'Listado Final Vigente',
            slug: 'listado-final-vigente',
            event_date: '2026-12-30T00:00:00Z',
            display_date: '30 Dic 2026',
            location: 'UNI',
            category: 'Workshop',
            area_scope: 'ID',
            thumbnail_url: '/final.webp',
            status: 'published',
          },
        ],
        pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );
  await new Promise((r) => setTimeout(r, 10));

  slowStaleErrorReq.reject(new Error('Fallo tardío de consulta obsoleta'));
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(listDom.byId.get('events-list-error').classList.contains('hidden'), true);
  assert.equal(listDom.byId.get('events-table-container').classList.contains('hidden'), false);
  assert.match(listDom.tbody.children[0].textContent, /Listado Final Vigente/);
});

test('editing a published event reflects real API status/buttons and supports returning to draft', async () => {
  const dom = createEventFormDom({
    mode: 'edit',
    eventId: 'evt-pub-99',
    canPublish: true,
    userArea: 'ID',
  });

  let currentDbEvent = {
    id: 'evt-pub-99',
    title: 'Summit IA Publicado',
    slug: 'summit-ia-publicado',
    summary: 'Resumen',
    description: 'Evento actualmente publicado.',
    event_date: '2026-12-29T00:00:00Z',
    end_date: null,
    display_date: '29 Dic 2026',
    time_range: '10:00 AM',
    location: 'Auditorio Central',
    category: 'Summit',
    area_scope: 'ID',
    speaker: 'Ponente',
    thumbnail_url: 'https://example.com/summit.webp',
    external_url: null,
    attendees_count: 120,
    highlights: ['Keynote'],
    is_featured: true,
    status: 'published',
  };

  const statusCalls = [];

  const fetchFn = async (url, init = {}) => {
    if (url === '/api/cms/events/evt-pub-99' && (!init.method || init.method === 'GET')) {
      return new Response(JSON.stringify({ data: currentDbEvent }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url === '/api/cms/events/evt-pub-99' && init.method === 'PATCH') {
      const patch = JSON.parse(init.body);
      currentDbEvent = { ...currentDbEvent, ...patch };
      return new Response(JSON.stringify({ data: currentDbEvent }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url === '/api/cms/events/evt-pub-99/status' && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      statusCalls.push(body);
      currentDbEvent = { ...currentDbEvent, status: body.status };
      return new Response(JSON.stringify({ data: currentDbEvent }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const formCtrl = eventFormModule.initCmsEventForm({
    doc: dom.doc,
    win: { fetch: fetchFn, location: { href: '' } },
    fetchFn,
  });
  await formCtrl.initialLoadPromise;

  // 1. Al cargar un evento publicado: botones ajustados a estado `published`
  assert.equal(formCtrl.getCurrentStatus(), 'published');
  assert.equal(dom.byId.get('btn-save-draft').textContent, 'Guardar Cambios');
  assert.equal(dom.byId.get('btn-publish-direct').classList.contains('hidden'), true);
  assert.equal(dom.byId.get('btn-return-draft').classList.contains('hidden'), false);
  assert.equal(dom.byId.get('btn-archive-event').classList.contains('hidden'), false);

  // 2. Guardar cambios sobre el evento publicado conserva `published`, no llama a /status y muestra mensaje fiel
  dom.byId.get('event-title').value = 'Summit IA Publicado (Actualizado)';
  await formCtrl.handleSave('save');

  assert.equal(statusCalls.length, 0);
  assert.equal(formCtrl.getCurrentStatus(), 'published');
  assert.equal(
    dom.byId.get('event-form-alert-text').textContent,
    'Cambios guardados en el evento publicado.',
  );
  assert.match(dom.byId.get('event-status-badge-container').textContent, /Publicado/);

  // 3. Devolver a borrador transiciona vía /status, actualiza botones y muestra éxito como borrador
  dom.byId.get('event-review-comment').value = 'Revisar agenda final';
  await formCtrl.transitionStatus('draft', 'Revisar agenda final');

  assert.equal(statusCalls.length, 1);
  assert.deepEqual(statusCalls[0], {
    status: 'draft',
    review_comment: 'Revisar agenda final',
  });
  assert.equal(formCtrl.getCurrentStatus(), 'draft');
  assert.equal(
    dom.byId.get('event-form-alert-text').textContent,
    'Evento devuelto a borrador correctamente.',
  );
  assert.equal(dom.byId.get('btn-save-draft').textContent, 'Guardar Borrador');
  assert.equal(dom.byId.get('btn-publish-direct').classList.contains('hidden'), false);
  assert.equal(dom.byId.get('btn-return-draft').classList.contains('hidden'), true);
});
