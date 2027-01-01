import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';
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
const cmsStorageBucketsSql = await readFile(
  new URL('../supabase/migrations/20261126_cms_storage_buckets.sql', import.meta.url),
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

function readNodeRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Levanta un servidor HTTP compatible con Supabase Storage REST API respaldado
 * directamente por las tablas `storage.buckets` y `storage.objects` de PGlite.
 */
async function createRealHttpStorageHarness(t, db) {
  const blobs = new Map();
  const createdBuckets = [];
  const uploads = [];

  const httpServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const method = (req.method || 'GET').toUpperCase();

      // POST /storage/v1/bucket — crear bucket (auto-aprovisionamiento)
      if (method === 'POST' && url.pathname === '/storage/v1/bucket') {
        const raw = await readNodeRequestBody(req);
        const body = JSON.parse(raw.toString('utf8'));
        const bucketId = body.id || body.name;
        const exists = await db.query('SELECT id FROM storage.buckets WHERE id = $1', [bucketId]);
        if (exists.rows.length > 0) {
          sendJson(res, 409, {
            statusCode: '409',
            error: 'Duplicate',
            message: 'The resource already exists',
          });
          return;
        }
        await db.query(
          `INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            bucketId,
            body.name || bucketId,
            Boolean(body.public),
            body.file_size_limit ?? null,
            body.allowed_mime_types ?? null,
          ],
        );
        createdBuckets.push(bucketId);
        sendJson(res, 200, { name: bucketId });
        return;
      }

      // GET /storage/v1/object/public/:bucket/* — lectura pública real por HTTP
      const publicMatch = /^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (method === 'GET' && publicMatch) {
        const bucket = decodeURIComponent(publicMatch[1]);
        const objectName = decodeURIComponent(publicMatch[2]);
        const bucketRes = await db.query(
          'SELECT public FROM storage.buckets WHERE id = $1',
          [bucket],
        );
        if (bucketRes.rows.length === 0 || !bucketRes.rows[0].public) {
          sendJson(res, 404, {
            statusCode: '404',
            error: 'Bucket not found',
            message: 'Bucket not found',
          });
          return;
        }
        const objRes = await db.query(
          'SELECT metadata FROM storage.objects WHERE bucket_id = $1 AND name = $2',
          [bucket, objectName],
        );
        const key = `${bucket}/${objectName}`;
        const stored = blobs.get(key);
        if (objRes.rows.length === 0 || !stored) {
          sendJson(res, 404, {
            statusCode: '404',
            error: 'not_found',
            message: 'Object not found',
          });
          return;
        }
        const contentType =
          objRes.rows[0].metadata?.mimetype || stored.contentType || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': stored.bytes.byteLength,
        });
        res.end(stored.bytes);
        return;
      }

      // DELETE /storage/v1/object/:bucket — eliminación
      const deleteMatch = /^\/storage\/v1\/object\/([^/]+)$/.exec(url.pathname);
      if (method === 'DELETE' && deleteMatch) {
        const bucket = decodeURIComponent(deleteMatch[1]);
        const raw = await readNodeRequestBody(req);
        const { prefixes = [] } = JSON.parse(raw.toString('utf8'));
        for (const name of prefixes) {
          blobs.delete(`${bucket}/${name}`);
          await db.query('DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2', [
            bucket,
            name,
          ]);
        }
        sendJson(res, 200, prefixes.map((name) => ({ name })));
        return;
      }

      // POST/PUT /storage/v1/object/:bucket/* — subida real de bytes binarios
      const uploadMatch = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(url.pathname);
      if ((method === 'POST' || method === 'PUT') && uploadMatch) {
        const bucket = decodeURIComponent(uploadMatch[1]);
        const objectName = decodeURIComponent(uploadMatch[2]);
        const bucketRes = await db.query(
          'SELECT file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = $1',
          [bucket],
        );
        if (bucketRes.rows.length === 0) {
          sendJson(res, 404, {
            statusCode: '404',
            error: 'Bucket not found',
            message: 'Bucket not found',
          });
          return;
        }

        const rawBuffer = await readNodeRequestBody(req);
        const reqContentType = String(req.headers['content-type'] || '');
        let fileBytes = new Uint8Array(rawBuffer);
        let mimeType = reqContentType.split(';')[0].trim();

        if (reqContentType.toLowerCase().includes('multipart/form-data')) {
          const parsedReq = new Request('http://127.0.0.1/upload', {
            method: 'POST',
            headers: { 'content-type': reqContentType },
            body: rawBuffer,
          });
          const form = await parsedReq.formData();
          let fileField = null;
          for (const [, val] of form.entries()) {
            if (val instanceof Blob) {
              fileField = val;
              break;
            }
          }
          if (!fileField) {
            sendJson(res, 400, { statusCode: '400', error: 'Invalid', message: 'Missing file' });
            return;
          }
          fileBytes = new Uint8Array(await fileField.arrayBuffer());
          mimeType = fileField.type || 'application/octet-stream';
        }

        const { file_size_limit: limit, allowed_mime_types: allowed } = bucketRes.rows[0];
        if (limit && fileBytes.byteLength > Number(limit)) {
          sendJson(res, 413, {
            statusCode: '413',
            error: 'Payload too large',
            message: 'The object exceeded the maximum allowed size',
          });
          return;
        }
        if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(mimeType)) {
          sendJson(res, 415, {
            statusCode: '415',
            error: 'Invalid mime type',
            message: `mime type ${mimeType} is not supported`,
          });
          return;
        }

        const key = `${bucket}/${objectName}`;
        blobs.set(key, { bytes: Buffer.from(fileBytes), contentType: mimeType });
        await db.query(
          `INSERT INTO storage.objects (bucket_id, name, metadata)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (bucket_id, name) DO UPDATE SET metadata = EXCLUDED.metadata, updated_at = now()`,
          [bucket, objectName, JSON.stringify({ mimetype: mimeType, size: fileBytes.byteLength })],
        );
        uploads.push({ bucket, path: objectName, size: fileBytes.byteLength, contentType: mimeType });
        sendJson(res, 200, { Key: key });
        return;
      }

      sendJson(res, 404, { statusCode: '404', error: 'not_found', message: 'Route not found' });
    } catch (err) {
      sendJson(res, 500, {
        statusCode: '500',
        error: 'internal_error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => httpServer.close(resolve)));
  const address = httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const storageClient = createClient(baseUrl, 'local-service-role-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  return { baseUrl, storageClient, uploads, createdBuckets };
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
  if (err?.code === '23505') {
    return new CmsError('duplicate_slug', 'Ya existe un evento registrado con ese slug.', 409, {
      slug: 'El slug ya está en uso.',
    });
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
  await db.exec(cmsStorageBucketsSql);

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

  const delegateCreate = workflow.getEventFormActionVisibility(delegateId, 'create', 'draft', 'ID');
  assert.equal(delegateCreate.showPublishDirect, true);
  assert.equal(delegateCreate.publishLabel, 'Publicar Directamente');
  assert.equal(delegateCreate.showSubmitReview, true);
  assert.equal(delegateCreate.showSaveDraft, true);
  assert.equal(delegateCreate.showReturnToDraft, false);
  assert.equal(delegateCreate.showArchive, false);
  assert.equal(delegateCreate.showRestore, false);
  assert.equal(delegateCreate.showAwaitingReviewNotice, false);

  const delegateEditDraft = workflow.getEventFormActionVisibility(delegateId, 'edit', 'draft', 'ID');
  assert.equal(delegateEditDraft.showPublishDirect, true);
  assert.equal(delegateEditDraft.showSubmitReview, true);
  assert.equal(delegateEditDraft.showSaveDraft, true);
  assert.equal(delegateEditDraft.showArchive, true);
  assert.equal(delegateEditDraft.showReturnToDraft, false);
  assert.equal(delegateEditDraft.showRestore, false);

  const delegateEditPub = workflow.getEventFormActionVisibility(delegateId, 'edit', 'published', 'ID');
  assert.equal(delegateEditPub.showSaveDraft, true);
  assert.equal(delegateEditPub.showArchive, true);
  assert.equal(delegateEditPub.showPublishDirect, false);
  assert.equal(delegateEditPub.showSubmitReview, false);
  assert.equal(delegateEditPub.showReturnToDraft, false);
  assert.equal(delegateEditPub.showRestore, false);

  const delegateEditArch = workflow.getEventFormActionVisibility(delegateId, 'edit', 'archived', 'ID');
  assert.equal(delegateEditArch.showPublishDirect, true);
  assert.equal(delegateEditArch.showRestore, true);
  assert.equal(delegateEditArch.showSaveDraft, false);
  assert.equal(delegateEditArch.showArchive, false);
  assert.equal(delegateEditArch.showReturnToDraft, false);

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

test('form uploads PNG/WebP over real HTTP Storage backed by PGlite, auto-provisions missing bucket, opens banners via GET, and transitions published -> draft', async (t) => {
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
  const { storageClient, uploads, createdBuckets } = await createRealHttpStorageHarness(t, db);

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

  // 1. Crear y publicar evento con PNG real -> verificar que el banner ABRE vía HTTP GET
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
    /^http:\/\/127\.0\.0\.1:\d+\/storage\/v1\/object\/public\/events-media\/ID\/banner-inicial-.*\.png$/,
  );
  assert.equal(created.event.thumbnail_url, created.uploadedUrl);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].bucket, 'events-media');
  assert.equal(uploads[0].contentType, 'image/png');
  assert.deepEqual(calledRequests, [
    'POST /api/cms/media/upload',
    'POST /api/cms/events',
    `PATCH /api/cms/events/${created.event.id}/status`,
  ]);

  const openPng = await fetch(created.event.thumbnail_url);
  assert.equal(openPng.status, 200);
  assert.equal(openPng.headers.get('content-type'), 'image/png');
  assert.deepEqual(new Uint8Array(await openPng.arrayBuffer()), VALID_PNG_BYTES);

  // 2. Editar evento PUBLICADO con WebP real y pulsar "Guardar Borrador" (draft)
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
    /^http:\/\/127\.0\.0\.1:\d+\/storage\/v1\/object\/public\/events-media\/ID\/banner-actualizado-.*\.webp$/,
  );
  assert.equal(edited.event.thumbnail_url, edited.uploadedUrl);
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1].contentType, 'image/webp');
  assert.deepEqual(calledRequests, [
    'POST /api/cms/media/upload',
    `PATCH /api/cms/events/${created.event.id}`,
    `PATCH /api/cms/events/${created.event.id}/status`,
  ]);

  const openWebp = await fetch(edited.event.thumbnail_url);
  assert.equal(openWebp.status, 200);
  assert.equal(openWebp.headers.get('content-type'), 'image/webp');
  assert.deepEqual(new Uint8Array(await openWebp.arrayBuffer()), VALID_WEBP_BYTES);

  // 3. Verificar persistencia y auditoría en PostgreSQL (PGlite)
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

  // 4. Si en una instalación limpia falta el bucket events-media, ensureMediaBucket lo crea y la subida funciona
  await db.query("DELETE FROM storage.objects WHERE bucket_id = 'events-media'");
  await db.query("DELETE FROM storage.buckets WHERE id = 'events-media'");

  const makeUploadRequest = (file, area = 'ID') => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('bucket', 'events-media');
    fd.append('area', area);
    return new Request('http://localhost:4321/api/cms/media/upload', { method: 'POST', body: fd });
  };

  const provisionedUpload = await mediaUploadRoute.handlePostCmsMediaUpload(
    makeUploadRequest(new File([VALID_PNG_BYTES], 'clean-install.png', { type: 'image/png' })),
    locals,
    { storageClient },
  );
  assert.equal(provisionedUpload.status, 201);
  assert.deepEqual(createdBuckets, ['events-media']);
  const provisionedBody = await provisionedUpload.json();
  const openProvisioned = await fetch(provisionedBody.data.publicUrl);
  assert.equal(openProvisioned.status, 200);
  assert.equal(openProvisioned.headers.get('content-type'), 'image/png');

  // 5. Validaciones de seguridad de POST /api/cms/media/upload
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

test('retrying after a failed status transition preserves the created event ID and keeps a single event in DB', async (t) => {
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
  const calledRequests = [];
  let failNextStatus = true;

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    calledRequests.push(`${method} ${url}`);
    const req = new Request(`http://localhost:4321${url}`, {
      method,
      headers: init.headers,
      body: init.body,
    });

    if (url === '/api/cms/events' && method === 'POST') {
      return eventsIndexRoute.handlePostCmsEvent(req, locals, repository);
    }
    const statusMatch = /^\/api\/cms\/events\/([^/]+)\/status$/.exec(url);
    if (statusMatch && method === 'PATCH') {
      if (failNextStatus) {
        failNextStatus = false;
        return new Response(
          JSON.stringify({
            success: false,
            error: { code: 'temporary_error', message: 'Fallo temporal al cambiar de estado.' },
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return eventsStatusRoute.handlePatchCmsEventStatus(req, statusMatch[1], locals, repository);
    }
    const detailMatch = /^\/api\/cms\/events\/([^/]+)$/.exec(url);
    if (detailMatch && method === 'PATCH') {
      return eventsDetailRoute.handlePatchCmsEvent(req, detailMatch[1], locals, repository);
    }
    throw new Error(`Unexpected fetch call: ${method} ${url}`);
  };

  const values = {
    title: 'Evento Reintento Publicación',
    slug: 'evento-reintento-publicacion',
    summary: 'Prueba de reintento tras fallo en /status',
    description: 'Descripción válida para probar reintento sin duplicación.',
    eventDate: '2026-12-30',
    endDate: '',
    displayDate: '30 Dic 2026',
    timeRange: '09:00 AM - 11:00 AM',
    location: 'Auditorio FIIS',
    category: 'Charla',
    areaScope: 'ID',
    speaker: 'Luis García',
    thumbnailUrl: 'https://example.com/banner-reintento.webp',
    externalUrl: '',
    attendeesCount: '50',
    highlightsText: 'Retry',
    isFeatured: false,
  };

  let persistedId = '';
  let persistedStatus = '';
  let uploadedUrlState = null;

  // Primer intento: POST crea el borrador, PATCH /status falla (500), pero el ID queda guardado vía callback
  await assert.rejects(
    () =>
      eventFormScript.submitCmsEventForm({
        values,
        targetAction: 'published',
        fetchImpl,
        onEventPersisted: ({ event, uploadedUrl }) => {
          persistedId = event.id;
          persistedStatus = event.status;
          uploadedUrlState = uploadedUrl;
        },
      }),
    /Fallo temporal/,
  );

  assert.ok(persistedId);
  assert.equal(persistedStatus, 'draft');
  assert.equal(uploadedUrlState, null);
  assert.deepEqual(calledRequests, [
    'POST /api/cms/events',
    `PATCH /api/cms/events/${persistedId}/status`,
  ]);

  // Segundo intento con el ID conservado: NO hace otro POST, actualiza y publica el mismo registro
  calledRequests.length = 0;
  const retried = await eventFormScript.submitCmsEventForm({
    values,
    targetAction: 'published',
    currentEventId: persistedId,
    fetchImpl,
  });

  assert.equal(retried.event.id, persistedId);
  assert.equal(retried.event.status, 'published');
  assert.deepEqual(calledRequests, [
    `PATCH /api/cms/events/${persistedId}`,
    `PATCH /api/cms/events/${persistedId}/status`,
  ]);

  const countRes = await db.query(
    'SELECT count(*)::int AS total FROM public.cms_events WHERE slug = $1',
    [values.slug],
  );
  assert.equal(countRes.rows[0].total, 1);
});
