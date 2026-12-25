import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const cmsTypes = await server.ssrLoadModule('/src/types/cms.ts');
const eventsUi = await server.ssrLoadModule('/src/lib/cms/events-ui.ts');
const workflow = await server.ssrLoadModule('/src/lib/cms/editorial-workflow.ts');
const { CmsError } = await server.ssrLoadModule('/src/lib/cms/errors.ts');
const eventFormScript = await server.ssrLoadModule('/src/scripts/cms-event-form.ts');
const eventsIndexRoute = await server.ssrLoadModule('/src/pages/api/cms/events/index.ts');
const eventsDetailRoute = await server.ssrLoadModule('/src/pages/api/cms/events/[id].ts');
const eventsStatusRoute = await server.ssrLoadModule('/src/pages/api/cms/events/[id]/status.ts');
const mediaUploadRoute = await server.ssrLoadModule('/src/pages/api/cms/media/upload.ts');

const cmsMigrationSql = await readFile(
  new URL('../supabase/migrations/20261122_cms_core.sql', import.meta.url),
  'utf8',
);
const cmsIncrementalMigrationSql = await readFile(
  new URL('../supabase/migrations/20261124_cms_events_rpc_and_audit_hardening.sql', import.meta.url),
  'utf8',
);
const cmsPendingReviewGuardSql = await readFile(
  new URL('../supabase/migrations/20261125_cms_pending_review_delegate_guard.sql', import.meta.url),
  'utf8',
);

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x18, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const FAKE_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
]);

function createMockStorageClient() {
  const uploads = [];
  return {
    uploads,
    storage: {
      from(bucket) {
        return {
          async upload(path, bytes, options) {
            uploads.push({ bucket, path, size: bytes.byteLength, contentType: options?.contentType });
            return { data: { path }, error: null };
          },
          getPublicUrl(path) {
            return {
              data: {
                publicUrl: `https://mock-project.supabase.co/storage/v1/object/public/${bucket}/${path}`,
              },
            };
          },
          async remove() {
            return { data: [], error: null };
          },
        };
      },
    },
  };
}

function normalizePgRow(row) {
  const out = { ...row };
  for (const key of ['event_date', 'end_date', 'published_at', 'created_at', 'updated_at']) {
    if (out[key] instanceof Date) out[key] = out[key].toISOString();
  }
  return out;
}

function translatePgError(err, fallbackMessage) {
  const message = err?.message || '';
  if (message.startsWith('not_found:')) {
    return new CmsError('not_found', message.slice('not_found:'.length).trim(), 404);
  }
  if (message.startsWith('forbidden:')) {
    return new CmsError('forbidden', message.slice('forbidden:'.length).trim(), 403);
  }
  if (message.startsWith('invalid_transition:')) {
    return new CmsError('invalid_transition', message.slice('invalid_transition:'.length).trim(), 400);
  }
  if (message.startsWith('status_conflict:')) {
    return new CmsError('status_conflict', message.slice('status_conflict:'.length).trim(), 409);
  }
  return new CmsError('database_error', fallbackMessage || message, 500);
}

async function createPgliteHarness(t, actor) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO authenticated;
  `);
  await db.exec(cmsMigrationSql);
  await db.exec(cmsIncrementalMigrationSql);
  await db.exec(cmsPendingReviewGuardSql);

  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [
    actor.userId,
    actor.email,
  ]);
  await db.query(
    'INSERT INTO public.cms_user_permissions (user_id, email, role, area_scope, is_active) VALUES ($1, $2, $3, $4, true)',
    [actor.userId, actor.email, actor.role, actor.area_scope],
  );

  const repository = {
    async list() {
      const res = await db.query('SELECT * FROM public.cms_events ORDER BY event_date DESC');
      return { rows: res.rows.map(normalizePgRow), total: res.rows.length };
    },
    async getById(id) {
      const res = await db.query('SELECT * FROM public.cms_events WHERE id = $1', [id]);
      return res.rows[0] ? normalizePgRow(res.rows[0]) : null;
    },
    async create(payload, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
          [JSON.stringify(payload), audit.actorId, audit.actorEmail, audit.actorRole],
        );
        return res.rows[0].data;
      } catch (err) {
        throw translatePgError(err, 'No se pudo crear el evento.');
      }
    },
    async update(id, expectedStatus, patch, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_event_update($1::uuid, $2::public.cms_content_status, $3::jsonb, $4::uuid, $5::text, $6::text[]) AS data',
          [
            id,
            expectedStatus,
            JSON.stringify(patch),
            audit.actorId,
            audit.actorEmail,
            Object.keys(patch),
          ],
        );
        return res.rows[0].data;
      } catch (err) {
        throw translatePgError(err, 'No se pudo actualizar el evento.');
      }
    },
    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_event_transition_status($1::uuid, $2::public.cms_content_status, $3::public.cms_content_status, $4::text, $5::uuid, $6::text, $7::text, $8::text) AS data',
          [
            id,
            expectedStatus,
            nextStatus,
            action,
            audit.actorId,
            audit.actorEmail,
            audit.actorRole,
            audit.reviewComment ?? null,
          ],
        );
        return res.rows[0].data;
      } catch (err) {
        throw translatePgError(err, 'No se pudo cambiar el estado del evento.');
      }
    },
    async delete(id, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_event_delete($1::uuid, $2::uuid, $3::text) AS data',
          [id, audit.actorId, audit.actorEmail],
        );
        return res.rows[0].data;
      } catch (err) {
        throw translatePgError(err, 'No se pudo eliminar el evento.');
      }
    },
  };

  return { db, repository };
}

test('slugifyEventTitle generates clean kebab-case slugs without accents', () => {
  assert.equal(
    eventsUi.slugifyEventTitle('Taller de Introducción a IA & Visión!'),
    'taller-de-introduccion-a-ia-vision'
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

test('CmsEventForm action visibility exposes publish, optional review, archive and restore for delegate and restricts return-to-draft to approvers', async () => {
  const delegateId = {
    userId: '00000000-0000-4000-8000-000000000004',
    email: 'delegado.id@ccunicode.org',
    role: 'delegate',
    area_scope: 'ID',
    is_active: true,
  };
  const directorId = {
    userId: '00000000-0000-4000-8000-000000000003',
    email: 'director.id@ccunicode.org',
    role: 'director',
    area_scope: 'ID',
    is_active: true,
  };

  // Delegado al CREAR (draft en su área ID): publica directo, guarda borrador y puede enviar a revisión opcionalmente
  const delegateCreate = workflow.getEventFormActionVisibility(delegateId, 'create', 'draft', 'ID');
  assert.equal(delegateCreate.showPublishDirect, true);
  assert.equal(delegateCreate.publishLabel, 'Publicar Directamente');
  assert.equal(delegateCreate.showSubmitReview, true);
  assert.equal(delegateCreate.showSaveDraft, true);
  assert.equal(delegateCreate.showReturnToDraft, false);
  assert.equal(delegateCreate.showArchive, false);
  assert.equal(delegateCreate.showRestore, false);
  assert.equal(delegateCreate.showAwaitingReviewNotice, false);

  // Delegado al EDITAR borrador en ID
  const delegateEditDraft = workflow.getEventFormActionVisibility(delegateId, 'edit', 'draft', 'ID');
  assert.equal(delegateEditDraft.showPublishDirect, true);
  assert.equal(delegateEditDraft.showSubmitReview, true);
  assert.equal(delegateEditDraft.showSaveDraft, true);
  assert.equal(delegateEditDraft.showArchive, true);
  assert.equal(delegateEditDraft.showReturnToDraft, false);
  assert.equal(delegateEditDraft.showRestore, false);

  // Delegado al EDITAR publicado en ID
  const delegateEditPub = workflow.getEventFormActionVisibility(delegateId, 'edit', 'published', 'ID');
  assert.equal(delegateEditPub.showSaveDraft, true);
  assert.equal(delegateEditPub.showArchive, true);
  assert.equal(delegateEditPub.showPublishDirect, false);
  assert.equal(delegateEditPub.showSubmitReview, false);
  assert.equal(delegateEditPub.showReturnToDraft, false);
  assert.equal(delegateEditPub.showRestore, false);

  // Delegado al EDITAR archivado en ID
  const delegateEditArch = workflow.getEventFormActionVisibility(delegateId, 'edit', 'archived', 'ID');
  assert.equal(delegateEditArch.showPublishDirect, true);
  assert.equal(delegateEditArch.showRestore, true);
  assert.equal(delegateEditArch.showSaveDraft, false);
  assert.equal(delegateEditArch.showArchive, false);
  assert.equal(delegateEditArch.showReturnToDraft, false);

  // Delegado al ver evento en pending_review en ID: solo aviso de espera, sin aprobar ni devolver
  const delegateEditPending = workflow.getEventFormActionVisibility(
    delegateId,
    'edit',
    'pending_review',
    'ID',
  );
  assert.equal(delegateEditPending.showAwaitingReviewNotice, true);
  assert.equal(delegateEditPending.showPublishDirect, false);
  assert.equal(delegateEditPending.showSubmitReview, false);
  assert.equal(delegateEditPending.showSaveDraft, false);
  assert.equal(delegateEditPending.showReturnToDraft, false);
  assert.equal(delegateEditPending.showArchive, false);
  assert.equal(delegateEditPending.showRestore, false);

  // Delegado en otra área (ACD): todas las acciones ocultas
  for (const status of ['draft', 'pending_review', 'published', 'archived']) {
    const crossArea = workflow.getEventFormActionVisibility(delegateId, 'edit', status, 'ACD');
    assert.equal(crossArea.showPublishDirect, false);
    assert.equal(crossArea.showSubmitReview, false);
    assert.equal(crossArea.showSaveDraft, false);
    assert.equal(crossArea.showReturnToDraft, false);
    assert.equal(crossArea.showArchive, false);
    assert.equal(crossArea.showRestore, false);
    assert.equal(crossArea.showAwaitingReviewNotice, false);
  }

  // Director al editar pending_review en ID: sí puede aprobar, devolver a borrador o archivar
  const directorEditPending = workflow.getEventFormActionVisibility(
    directorId,
    'edit',
    'pending_review',
    'ID',
  );
  assert.equal(directorEditPending.showPublishDirect, true);
  assert.equal(directorEditPending.publishLabel, 'Aprobar y Publicar');
  assert.equal(directorEditPending.showReturnToDraft, true);
  assert.equal(directorEditPending.showArchive, true);
  assert.equal(directorEditPending.showAwaitingReviewNotice, false);

  // Verificar que el formulario real y su script consumen getEventFormActionVisibility y no user.canPublish
  const formSource = await readFile(
    new URL('../src/components/cms/CmsEventForm.astro', import.meta.url),
    'utf8',
  );
  const scriptSource = await readFile(
    new URL('../src/scripts/cms-event-form.ts', import.meta.url),
    'utf8',
  );
  assert.match(formSource, /getEventFormActionVisibility/);
  assert.doesNotMatch(formSource, /user\.canPublish/);
  assert.match(formSource, /id="btn-restore-event"/);
  assert.match(formSource, /id="btn-submit-review"/);
  assert.match(formSource, /id="btn-return-draft"/);
  assert.match(scriptSource, /getEventFormActionVisibility/);
  assert.match(scriptSource, /btn-restore-event/);
});

test('form, workflow, and API share canonical types from src/types/cms.ts', () => {
  assert.deepEqual(
    eventsUi.CMS_EVENT_CATEGORY_OPTIONS.map((opt) => opt.value),
    [...cmsTypes.CMS_EVENT_CATEGORIES],
  );
  assert.deepEqual(workflow.ALLOWED_STATUS_TRANSITIONS, cmsTypes.CMS_ALLOWED_STATUS_TRANSITIONS);
});

test('form uploads PNG/WebP to /api/cms/media/upload and transitions published -> draft when clicking Guardar Borrador', async (t) => {
  const actor = {
    userId: '20000000-0000-4000-8000-000000000004',
    email: 'delegado.id@ccunicode.org',
    role: 'delegate',
    area_scope: 'ID',
    is_active: true,
  };
  const locals = {
    user: {
      id: actor.userId,
      email: actor.email,
      role: 'editor',
      dbRole: 'delegate',
      areaScope: 'ID',
      canPublish: true,
    },
  };

  const { db, repository } = await createPgliteHarness(t, actor);
  const storageClient = createMockStorageClient();

  const calledRequests = [];
  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    calledRequests.push(`${method} ${url}`);
    const req = new Request(`http://localhost:4321${url}`, {
      method,
      headers: init.headers,
      body: init.body,
    });

    if (url === '/api/cms/media/upload' && method === 'POST') {
      return mediaUploadRoute.handlePostCmsMediaUpload(req, locals, { storageClient });
    }
    if (url === '/api/cms/events' && method === 'POST') {
      return eventsIndexRoute.handlePostCmsEvent(req, locals, repository);
    }
    const statusMatch = /^\/api\/cms\/events\/([^/]+)\/status$/.exec(url);
    if (statusMatch && method === 'PATCH') {
      return eventsStatusRoute.handlePatchCmsEventStatus(req, statusMatch[1], locals, repository);
    }
    const detailMatch = /^\/api\/cms\/events\/([^/]+)$/.exec(url);
    if (detailMatch && method === 'PATCH') {
      return eventsDetailRoute.handlePatchCmsEvent(req, detailMatch[1], locals, repository);
    }
    throw new Error(`Unexpected fetch call: ${method} ${url}`);
  };

  // 1. Crear y publicar evento con un banner PNG real
  const pngFile = new File([VALID_PNG_BYTES], 'banner-inicial.png', { type: 'image/png' });
  const createValues = {
    title: 'Workshop Upload PNG',
    slug: 'workshop-upload-png',
    summary: 'Prueba de subida real PNG',
    description: 'Descripción completa del evento con imagen PNG.',
    eventDate: '2026-12-28',
    endDate: '',
    displayDate: '28 Dic 2026',
    timeRange: '10:00 AM - 12:00 PM',
    location: 'Auditorio FIIS',
    category: 'Workshop',
    areaScope: 'ID',
    speaker: 'Ana Torres',
    thumbnailUrl: '',
    externalUrl: 'https://lu.ma/unicode-png',
    attendeesCount: '40',
    highlightsText: 'PNG, Storage',
    isFeatured: true,
  };

  const created = await eventFormScript.submitCmsEventForm({
    values: createValues,
    targetAction: 'published',
    pendingFile: pngFile,
    fetchImpl,
  });

  assert.equal(created.event.status, 'published');
  assert.match(
    created.uploadedUrl ?? '',
    /^https:\/\/mock-project\.supabase\.co\/storage\/v1\/object\/public\/events-media\/ID\/banner-inicial-.*\.png$/,
  );
  assert.equal(created.event.thumbnail_url, created.uploadedUrl);
  assert.equal(storageClient.uploads.length, 1);
  assert.equal(storageClient.uploads[0].bucket, 'events-media');
  assert.equal(storageClient.uploads[0].contentType, 'image/png');
  assert.deepEqual(calledRequests, [
    'POST /api/cms/media/upload',
    'POST /api/cms/events',
    `PATCH /api/cms/events/${created.event.id}/status`,
  ]);

  // 2. Editar ese evento PUBLICADO con un banner WebP real y pulsar "Guardar Borrador" (draft)
  calledRequests.length = 0;
  const webpFile = new File([VALID_WEBP_BYTES], 'banner-actualizado.webp', { type: 'image/webp' });
  const edited = await eventFormScript.submitCmsEventForm({
    values: {
      ...createValues,
      title: 'Workshop Upload WebP (Borrador)',
      thumbnailUrl: created.event.thumbnail_url,
    },
    targetAction: 'draft',
    currentEventId: created.event.id,
    pendingFile: webpFile,
    fetchImpl,
  });

  assert.equal(edited.event.status, 'draft');
  assert.equal(edited.event.title, 'Workshop Upload WebP (Borrador)');
  assert.match(
    edited.uploadedUrl ?? '',
    /^https:\/\/mock-project\.supabase\.co\/storage\/v1\/object\/public\/events-media\/ID\/banner-actualizado-.*\.webp$/,
  );
  assert.equal(edited.event.thumbnail_url, edited.uploadedUrl);
  assert.equal(storageClient.uploads.length, 2);
  assert.equal(storageClient.uploads[1].contentType, 'image/webp');
  assert.deepEqual(calledRequests, [
    'POST /api/cms/media/upload',
    `PATCH /api/cms/events/${created.event.id}`,
    `PATCH /api/cms/events/${created.event.id}/status`,
  ]);

  // 3. Verificar en PostgreSQL (PGlite) que el estado y el rastro de auditoría quedaron consistentes
  const dbEvent = await db.query(
    'SELECT title, status, thumbnail_url FROM public.cms_events WHERE id = $1',
    [created.event.id],
  );
  assert.equal(dbEvent.rows[0].status, 'draft');
  assert.equal(dbEvent.rows[0].title, 'Workshop Upload WebP (Borrador)');
  assert.equal(dbEvent.rows[0].thumbnail_url, edited.uploadedUrl);

  const dbLogs = await db.query(
    'SELECT action, from_status, to_status FROM public.cms_audit_logs WHERE entity_id = $1 ORDER BY created_at ASC, id ASC',
    [created.event.id],
  );
  assert.deepEqual(
    dbLogs.rows.map((row) => [row.action, row.from_status, row.to_status]),
    [
      ['create', null, 'draft'],
      ['approve_publish', 'draft', 'published'],
      ['update', 'published', 'published'],
      ['reject_to_draft', 'published', 'draft'],
    ],
  );

  // 4. Validaciones de seguridad de POST /api/cms/media/upload
  const makeUploadRequest = (file, area = 'ID') => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('bucket', 'events-media');
    fd.append('area', area);
    return new Request('http://localhost:4321/api/cms/media/upload', { method: 'POST', body: fd });
  };

  const unauthUpload = await mediaUploadRoute.handlePostCmsMediaUpload(
    makeUploadRequest(pngFile),
    { user: null },
    { storageClient },
  );
  assert.equal(unauthUpload.status, 401);

  const spoofedFile = new File([FAKE_JPEG_BYTES], 'fake.png', { type: 'image/png' });
  const spoofedUpload = await mediaUploadRoute.handlePostCmsMediaUpload(
    makeUploadRequest(spoofedFile),
    locals,
    { storageClient },
  );
  assert.equal(spoofedUpload.status, 400);

  const crossAreaUpload = await mediaUploadRoute.handlePostCmsMediaUpload(
    makeUploadRequest(webpFile, 'ACD'),
    locals,
    { storageClient },
  );
  assert.equal(crossAreaUpload.status, 403);
});
