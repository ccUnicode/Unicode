import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true, port: 24680, hmr: { port: 24681 } },
  appType: 'custom',
  logLevel: 'silent',
});
after(() => server.close());

const workflow = await server.ssrLoadModule('/src/lib/cms/editorial-workflow.ts');
const eventsService = await server.ssrLoadModule('/src/lib/cms/events-service.ts');
const reviewQueueService = await server.ssrLoadModule('/src/lib/cms/review-queue-service.ts');
const auditService = await server.ssrLoadModule('/src/lib/cms/audit-service.ts');
const { CmsError } = await server.ssrLoadModule('/src/lib/cms/errors.ts');
const reviewQueueRoute = await server.ssrLoadModule('/src/pages/api/cms/review-queue/index.ts');
const reviewDecisionRoute = await server.ssrLoadModule(
  '/src/pages/api/cms/review-queue/[id]/decision.ts',
);
const auditLogsRoute = await server.ssrLoadModule('/src/pages/api/cms/audit-logs/index.ts');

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

const ACTORS = {
  admin: {
    userId: '20000000-0000-4000-8000-000000000001',
    email: 'admin@ccunicode.org',
    role: 'admin',
    area_scope: 'ALL',
    is_active: true,
  },
  dcc: {
    userId: '20000000-0000-4000-8000-000000000002',
    email: 'dcc@ccunicode.org',
    role: 'dcc',
    area_scope: 'ALL',
    is_active: true,
  },
  directorId: {
    userId: '20000000-0000-4000-8000-000000000003',
    email: 'director.id@ccunicode.org',
    role: 'director',
    area_scope: 'ID',
    is_active: true,
  },
  directorAcd: {
    userId: '20000000-0000-4000-8000-000000000004',
    email: 'director.acd@ccunicode.org',
    role: 'director',
    area_scope: 'ACD',
    is_active: true,
  },
  delegateId: {
    userId: '20000000-0000-4000-8000-000000000005',
    email: 'delegado.id@ccunicode.org',
    role: 'delegate',
    area_scope: 'ID',
    is_active: true,
  },
  inactiveDirector: {
    userId: '20000000-0000-4000-8000-000000000006',
    email: 'inactivo@ccunicode.org',
    role: 'director',
    area_scope: 'ID',
    is_active: false,
  },
};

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

async function createPgliteEditorialHarness(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
  `);
  await db.exec(cmsMigrationSql);
  await db.exec(cmsIncrementalMigrationSql);
  await db.exec(cmsPendingReviewGuardSql);

  for (const actor of Object.values(ACTORS)) {
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [
      actor.userId,
      actor.email,
    ]);
    await db.query(
      'INSERT INTO public.cms_user_permissions (user_id, email, role, area_scope, is_active) VALUES ($1, $2, $3, $4, $5)',
      [actor.userId, actor.email, actor.role, actor.area_scope, actor.is_active],
    );
  }

  const eventsRepository = {
    async list(filters) {
      const conditions = [];
      const values = [];
      if (filters.status) {
        values.push(filters.status);
        conditions.push(`status = $${values.length}`);
      }
      if (filters.area_scope) {
        values.push(filters.area_scope);
        conditions.push(`area_scope = $${values.length}`);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const countRes = await db.query(
        `SELECT count(*)::int AS total FROM public.cms_events ${whereClause}`,
        values,
      );
      const offset = (filters.page - 1) * filters.pageSize;
      const rowsRes = await db.query(
        `SELECT * FROM public.cms_events ${whereClause}
         ORDER BY event_date DESC, created_at DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, filters.pageSize, offset],
      );
      return {
        rows: rowsRes.rows.map(normalizePgRow),
        total: countRes.rows[0].total,
      };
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

  const reviewQueueRepository = {
    async listPending(filters) {
      if (filters.entity_type && filters.entity_type !== 'cms_events') {
        return { rows: [], total: 0 };
      }

      const conditions = ["status = 'pending_review'"];
      const values = [];
      if (filters.area_scope) {
        values.push(filters.area_scope);
        conditions.push(`area_scope = $${values.length}`);
      }
      const whereClause = `WHERE ${conditions.join(' AND ')}`;
      const countRes = await db.query(
        `SELECT count(*)::int AS total FROM public.cms_events ${whereClause}`,
        values,
      );
      const offset = (filters.page - 1) * filters.pageSize;
      const eventsRes = await db.query(
        `SELECT id, slug, title, summary, category, area_scope, thumbnail_url, event_date, status, created_by, created_at, updated_at
         FROM public.cms_events ${whereClause}
         ORDER BY updated_at DESC, created_at DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, filters.pageSize, offset],
      );

      const events = eventsRes.rows.map(normalizePgRow);
      if (events.length === 0) {
        return { rows: [], total: countRes.rows[0].total };
      }

      const eventIds = events.map((ev) => ev.id);
      const auditRes = await db.query(
        `SELECT id, entity_id, action, to_status, actor_id, actor_email, metadata, created_at
         FROM public.cms_audit_logs
         WHERE entity_type = 'cms_events'
           AND entity_id = ANY($1::uuid[])
         ORDER BY created_at DESC, id DESC`,
        [eventIds],
      );

      const logsByEntity = new Map();
      for (const rawEntry of auditRes.rows) {
        const entry = normalizePgRow(rawEntry);
        const list = logsByEntity.get(entry.entity_id);
        if (list) list.push(entry);
        else logsByEntity.set(entry.entity_id, [entry]);
      }

      return {
        rows: events.map((ev) =>
          reviewQueueService.buildPendingEventItem(ev, logsByEntity.get(ev.id) ?? []),
        ),
        total: countRes.rows[0].total,
      };
    },
  };

  const auditRepository = {
    async list(filters) {
      const conditions = [];
      const values = [];
      if (filters.entity_type) {
        values.push(filters.entity_type);
        conditions.push(`entity_type = $${values.length}`);
      }
      if (filters.entity_id) {
        values.push(filters.entity_id);
        conditions.push(`entity_id = $${values.length}::uuid`);
      }
      if (filters.action) {
        values.push(filters.action);
        conditions.push(`action = $${values.length}`);
      }
      if (filters.area_scope) {
        values.push(filters.area_scope);
        conditions.push(`area_scope = $${values.length}`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const countRes = await db.query(
        `SELECT count(*)::int AS total FROM public.cms_audit_logs ${whereClause}`,
        values,
      );
      const offset = (filters.page - 1) * filters.pageSize;
      const rowsRes = await db.query(
        `SELECT * FROM public.cms_audit_logs ${whereClause}
         ORDER BY created_at DESC, id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, filters.pageSize, offset],
      );
      return {
        rows: rowsRes.rows.map(normalizePgRow),
        total: countRes.rows[0].total,
      };
    },
  };

  return { db, eventsRepository, reviewQueueRepository, auditRepository };
}

function validEventPayload(overrides = {}) {
  return {
    title: 'Hackathon UNICODE ID 2026',
    summary: 'Competencia de prototipos con IA y Astro',
    description: 'Edición anual organizada por Investigación y Desarrollo.',
    event_date: '2026-12-18T10:00:00-05:00',
    location: 'Auditorio FIIS - UNI',
    category: 'Hackathon',
    area_scope: 'ID',
    thumbnail_url: '/events/hackathon-id.webp',
    external_url: 'https://lu.ma/unicode-hack',
    ...overrides,
  };
}

test('editorial state machine matrix covers capabilities and allowed transitions for all 4 roles', () => {
  const adminCaps = workflow.getCmsEditorialCapabilities(ACTORS.admin);
  assert.equal(adminCaps.canPublishDirect, true);
  assert.equal(adminCaps.canApproveReviews, true);
  assert.equal(adminCaps.canHardDelete, true);
  assert.equal(adminCaps.isGlobalScope, true);

  const dccCaps = workflow.getCmsEditorialCapabilities(ACTORS.dcc);
  assert.equal(dccCaps.canPublishDirect, true);
  assert.equal(dccCaps.canApproveReviews, true);
  assert.equal(dccCaps.canHardDelete, false);

  const dirCaps = workflow.getCmsEditorialCapabilities(ACTORS.directorId);
  assert.equal(dirCaps.canPublishDirect, true);
  assert.equal(dirCaps.canApproveReviews, true);
  assert.equal(dirCaps.isGlobalScope, false);

  const delCaps = workflow.getCmsEditorialCapabilities(ACTORS.delegateId);
  assert.equal(delCaps.canPublishDirect, true);
  assert.equal(delCaps.canApproveReviews, false);
  assert.equal(delCaps.canArchive, true);
  assert.equal(delCaps.canRestore, true);
  assert.equal(delCaps.canHardDelete, false);
  assert.deepEqual(delCaps.allowedInitialStatuses, [
    'draft',
    'pending_review',
    'published',
    'archived',
  ]);

  const inactiveCaps = workflow.getCmsEditorialCapabilities(ACTORS.inactiveDirector);
  assert.equal(inactiveCaps.canPublishDirect, false);
  assert.deepEqual(inactiveCaps.allowedInitialStatuses, []);

  // Transiciones permitidas por estado y ámbito
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.delegateId, 'draft', 'ID'),
    ['pending_review', 'published', 'archived'],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.delegateId, 'pending_review', 'ID'),
    [],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.delegateId, 'published', 'ID'),
    ['draft', 'archived'],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.delegateId, 'archived', 'ID'),
    ['draft', 'published'],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.delegateId, 'draft', 'ACD'),
    [],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.delegateId, 'published', 'ACD'),
    [],
  );
  assert.throws(
    () => workflow.resolveEditorialTransition(ACTORS.delegateId, 'published', 'pending_review'),
    (err) => err instanceof CmsError && err.status === 400 && err.code === 'invalid_transition',
  );
  assert.throws(
    () => workflow.resolveEditorialTransition(ACTORS.delegateId, 'archived', 'pending_review'),
    (err) => err instanceof CmsError && err.status === 400 && err.code === 'invalid_transition',
  );

  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.directorId, 'pending_review', 'ID'),
    ['draft', 'published', 'archived'],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.directorId, 'published', 'ID'),
    ['draft', 'archived'],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.directorId, 'archived', 'ID'),
    ['draft', 'published'],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.directorId, 'pending_review', 'ACD'),
    [],
  );
  assert.deepEqual(
    workflow.getAllowedEditorialTransitions(ACTORS.dcc, 'pending_review', 'ACD'),
    ['draft', 'published', 'archived'],
  );
});

test('1-step direct publish flow for Director and DCC records reviewed_by, published_at and audit logs', async (t) => {
  const { eventsRepository, auditRepository } = await createPgliteEditorialHarness(t);

  // Director crea directamente en published
  const directPublished = await eventsService.createCmsEvent(
    ACTORS.directorId,
    validEventPayload({ title: 'Publicación Directa Director ID', status: 'published' }),
    eventsRepository,
  );
  assert.equal(directPublished.status, 'published');
  assert.equal(directPublished.created_by, ACTORS.directorId.userId);
  assert.equal(directPublished.reviewed_by, ACTORS.directorId.userId);
  assert.ok(directPublished.published_at);

  // DCC crea draft en ACD y lo publica directamente en 1 paso
  const dccDraft = await eventsService.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({
      title: 'Publicación Directa DCC ACD',
      area_scope: 'ACD',
      status: 'draft',
    }),
    eventsRepository,
  );
  assert.equal(dccDraft.status, 'draft');
  assert.equal(dccDraft.published_at, null);

  const dccPublished = await eventsService.transitionCmsEventStatus(
    ACTORS.dcc,
    dccDraft.id,
    'published',
    'Publicado directamente por DCC',
    eventsRepository,
  );
  assert.equal(dccPublished.status, 'published');
  assert.equal(dccPublished.reviewed_by, ACTORS.dcc.userId);
  assert.ok(dccPublished.published_at);

  // Archivo y restauración por Director
  const archived = await eventsService.transitionCmsEventStatus(
    ACTORS.directorId,
    directPublished.id,
    'archived',
    undefined,
    eventsRepository,
  );
  assert.equal(archived.status, 'archived');

  const restored = await eventsService.transitionCmsEventStatus(
    ACTORS.directorId,
    directPublished.id,
    'draft',
    'Reabierto para actualización',
    eventsRepository,
  );
  assert.equal(restored.status, 'draft');

  const auditForDirector = await auditService.listCmsAuditLogs(
    ACTORS.directorId,
    { entity_id: directPublished.id },
    auditRepository,
  );
  assert.deepEqual(
    auditForDirector.data.map((entry) => entry.action),
    ['restore', 'archive', 'create'],
  );
});

test('2-step flow: delegate submits to review queue, Director approves in 1 click, audit trail is complete', async (t) => {
  const { eventsRepository, reviewQueueRepository, auditRepository } =
    await createPgliteEditorialHarness(t);

  // Delegado ID crea en borrador y envía a revisión
  const draft = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({ title: 'Taller Ciencia de Datos ID', status: 'draft' }),
    eventsRepository,
  );
  const pending = await eventsService.transitionCmsEventStatus(
    ACTORS.delegateId,
    draft.id,
    'pending_review',
    'Subido con banner final para aprobación',
    eventsRepository,
  );
  assert.equal(pending.status, 'pending_review');

  // Aparece en bandeja para Director ID y DCC, pero NO para Director ACD
  const queueForDirectorId = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    {},
    reviewQueueRepository,
  );
  assert.equal(queueForDirectorId.pagination.total, 1);
  assert.equal(queueForDirectorId.data[0].entity_id, draft.id);
  assert.equal(queueForDirectorId.data[0].created_by_email, ACTORS.delegateId.email);
  assert.equal(
    queueForDirectorId.data[0].latest_audit?.review_comment,
    'Subido con banner final para aprobación',
  );

  const queueForDcc = await reviewQueueService.listPendingReviewItems(
    ACTORS.dcc,
    { area_scope: 'ID' },
    reviewQueueRepository,
  );
  assert.equal(queueForDcc.pagination.total, 1);

  const queueForDirectorAcd = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorAcd,
    {},
    reviewQueueRepository,
  );
  assert.equal(queueForDirectorAcd.pagination.total, 0);

  // Director ACD intenta aprobar evento de ID -> 403 forbidden
  await assert.rejects(
    () =>
      reviewQueueService.decideReviewItem(
        ACTORS.directorAcd,
        'cms_events',
        draft.id,
        'approve',
        undefined,
        { eventsRepository },
      ),
    (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
  );

  // Director ID aprueba en 1 clic
  const approved = await reviewQueueService.decideReviewItem(
    ACTORS.directorId,
    'cms_events',
    draft.id,
    'approve',
    'Aprobado en 1 clic por Dirección ID',
    { eventsRepository },
  );
  assert.equal(approved.decision, 'approve');
  assert.equal(approved.action, 'approve_publish');
  assert.equal(approved.data.status, 'published');
  assert.equal(approved.data.reviewed_by, ACTORS.directorId.userId);
  assert.ok(approved.data.published_at);

  // Desaparece de la bandeja de pendientes
  const queueAfterApproval = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    {},
    reviewQueueRepository,
  );
  assert.equal(queueAfterApproval.pagination.total, 0);

  // Reintentar decidir sobre el mismo evento -> 409 status_conflict
  await assert.rejects(
    () =>
      reviewQueueService.decideReviewItem(
        ACTORS.directorId,
        'cms_events',
        draft.id,
        'approve',
        undefined,
        { eventsRepository },
      ),
    (err) => err instanceof CmsError && err.status === 409 && err.code === 'status_conflict',
  );

  // Trazabilidad completa: creador, envío a revisión y aprobador
  const auditLogs = await auditService.listCmsAuditLogs(
    ACTORS.directorId,
    { entity_id: draft.id },
    auditRepository,
  );
  assert.deepEqual(
    auditLogs.data.map((entry) => [
      entry.action,
      entry.actor_email,
      entry.from_status,
      entry.to_status,
    ]),
    [
      ['approve_publish', ACTORS.directorId.email, 'pending_review', 'published'],
      ['submit_review', ACTORS.delegateId.email, 'draft', 'pending_review'],
      ['create', ACTORS.delegateId.email, null, 'draft'],
    ],
  );

  // Director ID no puede consultar auditoría de otra área
  await assert.rejects(
    () => auditService.listCmsAuditLogs(ACTORS.directorId, { area_scope: 'ACD' }, auditRepository),
    (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
  );
});

test('rejection requires non-empty review_comment (min 5 chars) and returns event to draft with audit metadata', async (t) => {
  const { eventsRepository, reviewQueueRepository, auditRepository } =
    await createPgliteEditorialHarness(t);

  const pending = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({ title: 'Evento para Observar', status: 'pending_review' }),
    eventsRepository,
  );

  // Sin comentario o demasiado corto -> 400 validation_error
  for (const invalidComment of [undefined, '', '   ', 'mal']) {
    await assert.rejects(
      () =>
        reviewQueueService.decideReviewItem(
          ACTORS.directorId,
          'cms_events',
          pending.id,
          'reject',
          invalidComment,
          { eventsRepository },
        ),
      (err) =>
        err instanceof CmsError &&
        err.status === 400 &&
        err.code === 'validation_error' &&
        Boolean(err.details?.review_comment),
    );
  }

  // Rechazo directo desde transitionCmsEventStatus sin comentario también se bloquea
  await assert.rejects(
    () =>
      eventsService.transitionCmsEventStatus(
        ACTORS.directorId,
        pending.id,
        'draft',
        '   ',
        eventsRepository,
      ),
    (err) => err instanceof CmsError && err.status === 400 && err.code === 'validation_error',
  );

  // Rechazo válido devuelve a draft, guarda reviewed_by y review_comment en metadata
  const rejected = await reviewQueueService.decideReviewItem(
    ACTORS.directorId,
    'cms_events',
    pending.id,
    'reject',
    'Falta agregar enlace de Luma y confirmar aula.',
    { eventsRepository },
  );
  assert.equal(rejected.decision, 'reject');
  assert.equal(rejected.action, 'reject_to_draft');
  assert.equal(rejected.data.status, 'draft');
  assert.equal(rejected.data.reviewed_by, ACTORS.directorId.userId);
  assert.equal(rejected.data.published_at, null);

  const queueAfterReject = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    {},
    reviewQueueRepository,
  );
  assert.equal(queueAfterReject.pagination.total, 0);

  const auditLogs = await auditService.listCmsAuditLogs(
    ACTORS.directorId,
    { entity_id: pending.id, action: 'reject_to_draft' },
    auditRepository,
  );
  assert.equal(auditLogs.data.length, 1);
  assert.equal(
    auditLogs.data[0].metadata.review_comment,
    'Falta agregar enlace de Luma y confirmar aula.',
  );
  assert.equal(auditLogs.data[0].actor_email, ACTORS.directorId.email);
});

test('API routes enforce 401 without session, 403 for delegate decision or cross-area filters, and 400 on missing rejection reason', async () => {
  const unauthQueueRes = await reviewQueueRoute.GET({
    request: new Request('http://localhost:4321/api/cms/review-queue'),
    locals: {},
  });
  assert.equal(unauthQueueRes.status, 401);

  const unauthAuditRes = await auditLogsRoute.GET({
    request: new Request('http://localhost:4321/api/cms/audit-logs'),
    locals: {},
  });
  assert.equal(unauthAuditRes.status, 401);

  const crossAreaQueueRes = await reviewQueueRoute.GET({
    request: new Request('http://localhost:4321/api/cms/review-queue?area_scope=ACD'),
    locals: { cmsActor: ACTORS.directorId },
  });
  assert.equal(crossAreaQueueRes.status, 403);

  const crossAreaAuditRes = await auditLogsRoute.GET({
    request: new Request('http://localhost:4321/api/cms/audit-logs?area_scope=ACD'),
    locals: { cmsActor: ACTORS.directorId },
  });
  assert.equal(crossAreaAuditRes.status, 403);

  // Delegado intentando aprobar en el endpoint de decisión -> 403 Forbidden
  const delegateDecisionRes = await reviewDecisionRoute.POST({
    request: new Request(
      'http://localhost:4321/api/cms/review-queue/11111111-1111-4111-8111-111111111111/decision',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', entity_type: 'cms_events' }),
      },
    ),
    params: { id: '11111111-1111-4111-8111-111111111111' },
    locals: { cmsActor: ACTORS.delegateId },
  });
  assert.equal(delegateDecisionRes.status, 403);

  // Director rechazando sin comentario -> 400 Bad Request
  const rejectNoCommentRes = await reviewDecisionRoute.POST({
    request: new Request(
      'http://localhost:4321/api/cms/review-queue/11111111-1111-4111-8111-111111111111/decision',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'reject', entity_type: 'cms_events', review_comment: 'no' }),
      },
    ),
    params: { id: '11111111-1111-4111-8111-111111111111' },
    locals: { cmsActor: ACTORS.directorId },
  });
  assert.equal(rejectNoCommentRes.status, 400);
});

test('concurrent review decisions enforce atomic pending_review precondition and never publish a rejected draft', async (t) => {
  const { eventsRepository } = await createPgliteEditorialHarness(t);

  // Caso A: carrera intercalada — otro revisor devuelve a draft justo antes de que approve ejecute la escritura
  const interleavedEvent = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({ title: 'Evento Carrera Intercalada', status: 'pending_review' }),
    eventsRepository,
  );
  let intercepted = false;
  const racingApproveRepo = {
    ...eventsRepository,
    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      if (!intercepted) {
        intercepted = true;
        await reviewQueueService.decideReviewItem(
          ACTORS.dcc,
          'cms_events',
          id,
          'reject',
          'Devuelto a borrador por DCC antes de aprobar',
          { eventsRepository },
        );
      }
      return await eventsRepository.transitionStatus(id, expectedStatus, nextStatus, action, audit);
    },
  };

  await assert.rejects(
    () =>
      reviewQueueService.decideReviewItem(
        ACTORS.directorId,
        'cms_events',
        interleavedEvent.id,
        'approve',
        undefined,
        { eventsRepository: racingApproveRepo },
      ),
    (err) => err instanceof CmsError && err.status === 409 && err.code === 'status_conflict',
  );
  assert.equal((await eventsRepository.getById(interleavedEvent.id)).status, 'draft');

  // Caso B: dos decisiones simultáneas con Promise.allSettled contra PGlite
  const parallelEvent = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({ title: 'Evento Carrera Paralela', status: 'pending_review' }),
    eventsRepository,
  );
  const outcomes = await Promise.allSettled([
    reviewQueueService.decideReviewItem(
      ACTORS.dcc,
      'cms_events',
      parallelEvent.id,
      'reject',
      'Observación concurrente de DCC',
      { eventsRepository },
    ),
    reviewQueueService.decideReviewItem(
      ACTORS.directorId,
      'cms_events',
      parallelEvent.id,
      'approve',
      undefined,
      { eventsRepository },
    ),
  ]);

  const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
  const rejected = outcomes.filter((o) => o.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof CmsError);
  assert.equal(rejected[0].reason.status, 409);
  assert.equal(rejected[0].reason.code, 'status_conflict');

  const finalRow = await eventsRepository.getById(parallelEvent.id);
  const expectedFinalStatus = fulfilled[0].value.decision === 'approve' ? 'published' : 'draft';
  assert.equal(finalRow.status, expectedFinalStatus);
});

test('review queue paginates pending items when more than 20 exist', async (t) => {
  const { eventsRepository, reviewQueueRepository } = await createPgliteEditorialHarness(t);

  for (let i = 1; i <= 22; i += 1) {
    await eventsService.createCmsEvent(
      ACTORS.delegateId,
      validEventPayload({
        title: `Evento Pendiente ${i}`,
        slug: `evento-pendiente-${i}`,
        status: 'pending_review',
      }),
      eventsRepository,
    );
  }

  const page1 = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    new URLSearchParams('page=1'),
    reviewQueueRepository,
  );
  assert.equal(page1.data.length, 20);
  assert.deepEqual(page1.pagination, {
    page: 1,
    pageSize: 20,
    total: 22,
    totalPages: 2,
  });

  const page2 = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    new URLSearchParams('page=2'),
    reviewQueueRepository,
  );
  assert.equal(page2.data.length, 2);
  assert.deepEqual(page2.pagination, {
    page: 2,
    pageSize: 20,
    total: 22,
    totalPages: 2,
  });
});

test('submitted_at preserves creation time for directly-created pending_review events after edits and keeps submit_review time for draft submissions', async (t) => {
  const { db, eventsRepository, reviewQueueRepository, auditRepository } =
    await createPgliteEditorialHarness(t);

  // Case 1: created directly in pending_review, then edited later
  const directPending = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({
      title: 'Evento Directo en Revisión',
      slug: 'evento-directo-en-revision',
      status: 'pending_review',
    }),
    eventsRepository,
  );

  const directAuditInitial = await auditService.listCmsAuditLogs(
    ACTORS.directorId,
    { entity_id: directPending.id },
    auditRepository,
  );
  const directCreateLog = directAuditInitial.data.find((entry) => entry.action === 'create');
  assert.ok(directCreateLog);
  assert.equal(directCreateLog.to_status, 'pending_review');

  const queueBeforeEdit = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    {},
    reviewQueueRepository,
  );
  const directItemBeforeEdit = queueBeforeEdit.data.find(
    (item) => item.entity_id === directPending.id,
  );
  assert.ok(directItemBeforeEdit);
  assert.equal(directItemBeforeEdit.submitted_at, directCreateLog.created_at);

  await eventsService.updateCmsEvent(
    ACTORS.delegateId,
    directPending.id,
    { summary: 'Resumen actualizado mientras sigue en revisión' },
    eventsRepository,
  );
  await db.query(
    `UPDATE public.cms_events
     SET updated_at = created_at + interval '1 hour'
     WHERE id = $1::uuid`,
    [directPending.id],
  );

  const queueAfterEdit = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    {},
    reviewQueueRepository,
  );
  const directItemAfterEdit = queueAfterEdit.data.find(
    (item) => item.entity_id === directPending.id,
  );
  assert.ok(directItemAfterEdit);
  assert.equal(directItemAfterEdit.submitted_at, directCreateLog.created_at);
  assert.notEqual(directItemAfterEdit.submitted_at, directItemAfterEdit.updated_at);

  // Case 2: created as draft earlier, submitted later, then edited
  const fromDraft = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({
      title: 'Evento Enviado desde Borrador',
      slug: 'evento-enviado-desde-borrador',
      status: 'draft',
    }),
    eventsRepository,
  );
  await db.query(
    `UPDATE public.cms_events
     SET created_at = created_at - interval '2 hours'
     WHERE id = $1::uuid`,
    [fromDraft.id],
  );
  await db.query(
    `UPDATE public.cms_audit_logs
     SET created_at = created_at - interval '2 hours'
     WHERE entity_id = $1::uuid AND action = 'create'`,
    [fromDraft.id],
  );

  await eventsService.transitionCmsEventStatus(
    ACTORS.delegateId,
    fromDraft.id,
    'pending_review',
    'Listo para revisión',
    eventsRepository,
  );
  await eventsService.updateCmsEvent(
    ACTORS.delegateId,
    fromDraft.id,
    { summary: 'Ajuste menor tras envío a revisión' },
    eventsRepository,
  );
  await db.query(
    `UPDATE public.cms_events
     SET updated_at = updated_at + interval '1 hour'
     WHERE id = $1::uuid`,
    [fromDraft.id],
  );

  const fromDraftAudit = await auditService.listCmsAuditLogs(
    ACTORS.directorId,
    { entity_id: fromDraft.id },
    auditRepository,
  );
  const submitLog = fromDraftAudit.data.find((entry) => entry.action === 'submit_review');
  assert.ok(submitLog);

  const finalQueue = await reviewQueueService.listPendingReviewItems(
    ACTORS.directorId,
    {},
    reviewQueueRepository,
  );
  const fromDraftItem = finalQueue.data.find((item) => item.entity_id === fromDraft.id);
  assert.ok(fromDraftItem);
  assert.equal(fromDraftItem.submitted_at, submitLog.created_at);
  assert.notEqual(fromDraftItem.submitted_at, fromDraftItem.created_at);
  assert.notEqual(fromDraftItem.submitted_at, fromDraftItem.updated_at);
});

test('delegate can publish, archive and restore directly within own area with audit trail, optionally submit to pending_review, and receives 403 cross-area or on review decision', async (t) => {
  const { eventsRepository, auditRepository } = await createPgliteEditorialHarness(t);

  // 1. Publicación directa por delegado ID con auditoría completa
  const directPub = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({
      title: 'Publicación Directa Delegado ID',
      slug: 'publicacion-directa-delegado-id',
      status: 'published',
    }),
    eventsRepository,
  );
  assert.equal(directPub.status, 'published');
  assert.equal(directPub.created_by, ACTORS.delegateId.userId);
  assert.equal(directPub.reviewed_by, ACTORS.delegateId.userId);
  assert.ok(directPub.published_at);

  await eventsService.updateCmsEvent(
    ACTORS.delegateId,
    directPub.id,
    { summary: 'Resumen actualizado en publicado' },
    eventsRepository,
  );
  const archived = await eventsService.transitionCmsEventStatus(
    ACTORS.delegateId,
    directPub.id,
    'archived',
    undefined,
    eventsRepository,
  );
  assert.equal(archived.status, 'archived');

  const republished = await eventsService.transitionCmsEventStatus(
    ACTORS.delegateId,
    directPub.id,
    'published',
    undefined,
    eventsRepository,
  );
  assert.equal(republished.status, 'published');

  const directAudit = await auditService.listCmsAuditLogs(
    ACTORS.directorId,
    { entity_id: directPub.id },
    auditRepository,
  );
  assert.deepEqual(
    directAudit.data.map((entry) => [
      entry.action,
      entry.actor_email,
      entry.from_status,
      entry.to_status,
    ]),
    [
      ['approve_publish', ACTORS.delegateId.email, 'archived', 'published'],
      ['archive', ACTORS.delegateId.email, 'published', 'archived'],
      ['update', ACTORS.delegateId.email, 'published', 'published'],
      ['create', ACTORS.delegateId.email, null, 'published'],
    ],
  );

  // 2. Publicar un borrador propio en 1 paso
  const draftToPub = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({
      title: 'Borrador Publicado por Delegado',
      slug: 'borrador-publicado-por-delegado',
      status: 'draft',
    }),
    eventsRepository,
  );
  const pubFromDraft = await eventsService.transitionCmsEventStatus(
    ACTORS.delegateId,
    draftToPub.id,
    'published',
    undefined,
    eventsRepository,
  );
  assert.equal(pubFromDraft.status, 'published');
  assert.equal(pubFromDraft.reviewed_by, ACTORS.delegateId.userId);

  // 3. Envío opcional a pending_review; delegado NO puede decidir/aprobar en bandeja (403)
  const optionalDraft = await eventsService.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({
      title: 'Envío Opcional a Revisión',
      slug: 'envio-opcional-a-revision',
      status: 'draft',
    }),
    eventsRepository,
  );
  const submitted = await eventsService.transitionCmsEventStatus(
    ACTORS.delegateId,
    optionalDraft.id,
    'pending_review',
    'Quiero validación previa de Dirección',
    eventsRepository,
  );
  assert.equal(submitted.status, 'pending_review');

  await assert.rejects(
    () =>
      eventsService.transitionCmsEventStatus(
        ACTORS.delegateId,
        optionalDraft.id,
        'published',
        undefined,
        eventsRepository,
      ),
    (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () =>
      reviewQueueService.decideReviewItem(
        ACTORS.delegateId,
        'cms_events',
        optionalDraft.id,
        'approve',
        undefined,
        { eventsRepository },
      ),
    (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
  );
  const delegateDecisionRes = await reviewDecisionRoute.POST({
    params: { id: optionalDraft.id },
    request: new Request(
      `http://localhost:4321/api/cms/review-queue/${optionalDraft.id}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', entity_type: 'cms_events' }),
      },
    ),
    locals: { cmsActor: ACTORS.delegateId },
  });
  assert.equal(delegateDecisionRes.status, 403);

  // 4. Delegado sigue bloqueado (403) en otra área (ACD)
  const acdEvent = await eventsService.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({
      title: 'Evento Exclusivo ACD',
      slug: 'evento-exclusivo-acd',
      area_scope: 'ACD',
      status: 'draft',
    }),
    eventsRepository,
  );
  await assert.rejects(
    () =>
      eventsService.createCmsEvent(
        ACTORS.delegateId,
        validEventPayload({
          title: 'Intento ACD',
          slug: 'intento-acd-delegado',
          area_scope: 'ACD',
          status: 'published',
        }),
        eventsRepository,
      ),
    (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () =>
      eventsService.updateCmsEvent(
        ACTORS.delegateId,
        acdEvent.id,
        { title: 'Edición ACD no autorizada' },
        eventsRepository,
      ),
    (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () =>
      eventsService.transitionCmsEventStatus(
        ACTORS.delegateId,
        acdEvent.id,
        'published',
        undefined,
        eventsRepository,
      ),
    (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
  );
});

test('EditorialActionBar state exposes publish, archive, restore and optional review actions for delegate in own area, blocks review approval and hides cross-area actions', () => {
  // 1. Crear / editar borrador en área propia (ID)
  const draftState = workflow.getEditorialActionBarState(ACTORS.delegateId, 'draft', 'ID');
  assert.equal(draftState.canDirectPublish, true);
  assert.equal(draftState.canSaveDraft, true);
  assert.equal(draftState.canSubmitReview, true);
  assert.equal(draftState.canArchive, true);
  assert.equal(draftState.canRejectToDraft, false);
  assert.equal(draftState.canRestore, false);
  assert.equal(draftState.isAwaitingReview, false);

  // 2. Editar evento publicado en área propia (ID)
  const publishedState = workflow.getEditorialActionBarState(ACTORS.delegateId, 'published', 'ID');
  assert.equal(publishedState.canDirectPublish, false);
  assert.equal(publishedState.canSaveDraft, true);
  assert.equal(publishedState.canSubmitReview, false);
  assert.equal(publishedState.canArchive, true);
  assert.equal(publishedState.canRejectToDraft, false);
  assert.equal(publishedState.canRestore, false);
  assert.equal(publishedState.isAwaitingReview, false);

  // 3. Editar evento archivado en área propia (ID): republicar o restaurar a borrador
  const archivedState = workflow.getEditorialActionBarState(ACTORS.delegateId, 'archived', 'ID');
  assert.equal(archivedState.canDirectPublish, true);
  assert.equal(archivedState.canSaveDraft, false);
  assert.equal(archivedState.canSubmitReview, false);
  assert.equal(archivedState.canArchive, false);
  assert.equal(archivedState.canRejectToDraft, false);
  assert.equal(archivedState.canRestore, true);
  assert.equal(archivedState.isAwaitingReview, false);

  // 4. Ver evento en pending_review en área propia (ID): solo estado en espera (no aprueba/rechaza)
  const pendingState = workflow.getEditorialActionBarState(
    ACTORS.delegateId,
    'pending_review',
    'ID',
  );
  assert.equal(pendingState.isAwaitingReview, true);
  assert.equal(pendingState.canDirectPublish, false);
  assert.equal(pendingState.canSaveDraft, false);
  assert.equal(pendingState.canSubmitReview, false);
  assert.equal(pendingState.canRejectToDraft, false);
  assert.equal(pendingState.canArchive, false);
  assert.equal(pendingState.canRestore, false);

  // 5. Otra área (ACD): ninguna acción visible
  for (const status of ['draft', 'published', 'archived', 'pending_review']) {
    const crossAreaState = workflow.getEditorialActionBarState(ACTORS.delegateId, status, 'ACD');
    assert.equal(crossAreaState.canDirectPublish, false);
    assert.equal(crossAreaState.canSaveDraft, false);
    assert.equal(crossAreaState.canSubmitReview, false);
    assert.equal(crossAreaState.canRejectToDraft, false);
    assert.equal(crossAreaState.canArchive, false);
    assert.equal(crossAreaState.canRestore, false);
    assert.equal(crossAreaState.isAwaitingReview, false);
  }

  // 6. Contraste con Director en pending_review (ID): sí puede aprobar, devolver o archivar
  const directorPendingState = workflow.getEditorialActionBarState(
    ACTORS.directorId,
    'pending_review',
    'ID',
  );
  assert.equal(directorPendingState.canDirectPublish, true);
  assert.equal(directorPendingState.canRejectToDraft, true);
  assert.equal(directorPendingState.canArchive, true);
  assert.equal(directorPendingState.isAwaitingReview, false);
});
