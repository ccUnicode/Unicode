import assert from 'node:assert/strict';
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

const validation = await server.ssrLoadModule('/src/lib/cms/events-validation.ts');
const service = await server.ssrLoadModule('/src/lib/cms/events-service.ts');
const auth = await server.ssrLoadModule('/src/lib/cms/auth.ts');
const clientHelpers = await server.ssrLoadModule('/src/lib/cms/client.ts');
const fallback = await server.ssrLoadModule('/src/lib/cms/fallback.ts');
const cmsTypes = await server.ssrLoadModule('/src/types/cms.ts');
const { CmsError } = await server.ssrLoadModule('/src/lib/cms/errors.ts');
const indexRoute = await server.ssrLoadModule('/src/pages/api/cms/events/index.ts');
const detailRoute = await server.ssrLoadModule('/src/pages/api/cms/events/[id].ts');
const statusRoute = await server.ssrLoadModule('/src/pages/api/cms/events/[id]/status.ts');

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
    userId: '10000000-0000-4000-8000-000000000001',
    email: 'admin@ccunicode.org',
    role: 'admin',
    area_scope: 'ALL',
    is_active: true,
  },
  dcc: {
    userId: '10000000-0000-4000-8000-000000000002',
    email: 'dcc@ccunicode.org',
    role: 'dcc',
    area_scope: 'ALL',
    is_active: true,
  },
  directorId: {
    userId: '10000000-0000-4000-8000-000000000003',
    email: 'director.id@ccunicode.org',
    role: 'director',
    area_scope: 'ID',
    is_active: true,
  },
  delegateId: {
    userId: '10000000-0000-4000-8000-000000000004',
    email: 'delegado.id@ccunicode.org',
    role: 'delegate',
    area_scope: 'ID',
    is_active: true,
  },
  plainUser: {
    userId: '10000000-0000-4000-8000-000000000099',
    email: 'sin.permisos@ccunicode.org',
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
  if (err?.code === '23505') {
    return new CmsError('duplicate_slug', 'Ya existe un evento registrado con ese slug.', 409, {
      slug: 'El slug ya está en uso.',
    });
  }
  if (err?.code === '23514' || err?.code === '22P02' || err?.code === '22003') {
    return new CmsError('validation_error', fallbackMessage || message, 400);
  }
  return new CmsError('database_error', fallbackMessage || message, 500);
}

async function createPgliteCmsHarness(t) {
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

  for (const [key, actor] of Object.entries(ACTORS)) {
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [
      actor.userId,
      actor.email,
    ]);
    if (key !== 'plainUser') {
      await db.query(
        'INSERT INTO public.cms_user_permissions (user_id, email, role, area_scope, is_active) VALUES ($1, $2, $3, $4, $5)',
        [actor.userId, actor.email, actor.role, actor.area_scope, actor.is_active],
      );
    }
  }

  const repository = {
    async list(filters) {
      const conditions = [];
      const values = [];

      if (filters.status) {
        values.push(filters.status);
        conditions.push(`status = $${values.length}`);
      }
      if (filters.category) {
        values.push(filters.category);
        conditions.push(`category = $${values.length}`);
      }
      if (filters.area_scope) {
        values.push(filters.area_scope);
        conditions.push(`area_scope = $${values.length}`);
      }
      if (filters.is_featured !== undefined) {
        values.push(filters.is_featured);
        conditions.push(`is_featured = $${values.length}`);
      }
      if (filters.search) {
        values.push(`%${filters.search}%`);
        conditions.push(
          `(title ILIKE $${values.length} OR slug ILIKE $${values.length} OR coalesce(speaker, '') ILIKE $${values.length})`,
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const countRes = await db.query(
        `SELECT count(*)::int AS total FROM public.cms_events ${whereClause}`,
        values,
      );
      const total = countRes.rows[0].total;

      const offset = (filters.page - 1) * filters.pageSize;
      const limitParam = values.length + 1;
      const offsetParam = values.length + 2;
      const rowsRes = await db.query(
        `SELECT * FROM public.cms_events ${whereClause}
         ORDER BY event_date DESC, created_at DESC
         LIMIT $${limitParam} OFFSET $${offsetParam}`,
        [...values, filters.pageSize, offset],
      );

      return {
        rows: rowsRes.rows.map(normalizePgRow),
        total,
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

  return { db, repository };
}

function validEventPayload(overrides = {}) {
  return {
    title: 'Taller de Arquitectura Astro & Supabase',
    summary: 'Sesión práctica de desarrollo full-stack',
    description: 'Aprenderemos a conectar Astro SSR con Supabase usando políticas RLS.',
    event_date: '2026-12-10T18:00:00-05:00',
    end_date: '2026-12-10T20:00:00-05:00',
    location: 'Auditorio FIIS - UNI',
    category: 'Workshop',
    area_scope: 'ID',
    speaker: 'Equipo ID UNICODE',
    thumbnail_url: '/events/workshop-astro.webp',
    external_url: 'https://lu.ma/unicode-astro',
    attendees_count: 45,
    highlights: [' Astro ', 'Supabase', 'astro', '  ', 'PostgreSQL'],
    is_featured: true,
    ...overrides,
  };
}

test('validates required fields, slug generation, categories, date range, highlights and safe URLs', () => {
  assert.equal(
    validation.generateEventSlug('Introducción a la Programación Competitiva! 2026'),
    'introduccion-a-la-programacion-competitiva-2026',
  );

  const parsed = validation.validateCreateEventInput(validEventPayload());
  assert.equal(parsed.slug, 'taller-de-arquitectura-astro-supabase');
  assert.deepEqual(parsed.highlights, ['Astro', 'Supabase', 'PostgreSQL']);
  assert.equal(parsed.status, 'draft');

  assert.throws(
    () => validation.validateCreateEventInput({ title: 'Sin campos' }),
    (err) => err.status === 400 && err.code === 'validation_error',
  );
  assert.throws(
    () => validation.validateCreateEventInput(validEventPayload({ category: 'WebinarInventado' })),
    (err) => err.status === 400 && err.code === 'validation_error',
  );
  assert.throws(
    () => validation.validateCreateEventInput(validEventPayload({ area_scope: 'MKT' })),
    (err) => err.status === 400 && err.code === 'validation_error',
  );
  assert.throws(
    () =>
      validation.validateCreateEventInput(
        validEventPayload({
          event_date: '2026-12-10T18:00:00-05:00',
          end_date: '2026-12-10T17:00:00-05:00',
        }),
      ),
    (err) => err.status === 400 && err.code === 'validation_error',
  );
  assert.throws(
    () => validation.validateCreateEventInput(validEventPayload({ attendees_count: -5 })),
    (err) => err.status === 400 && err.code === 'validation_error',
  );

  for (const badUrl of ['javascript:alert(1)', 'data:text/html,<script>', '//evil.example/x']) {
    assert.throws(
      () => validation.validateCreateEventInput(validEventPayload({ external_url: badUrl })),
      (err) => err.status === 400 && err.code === 'validation_error',
      badUrl,
    );
  }
});

test('production repository searches for literal punctuation and pattern metacharacters', async (t) => {
  const { db, repository } = await createPgliteCmsHarness(t);
  const cases = [
    ['Workshop (ID)', 'Workshop (ID)', 'Workshop ID'],
    ['()', 'Workshop ()', 'Workshop'],
    ['100%_a,b"c\\d', 'Workshop 100%_a,b"c\\d', 'Workshop 100XXa,b"cd'],
    ['C* [advanced]', 'Workshop C* [advanced]', 'Workshop C [advanced]'],
  ];
  const titles = cases.flatMap(([, match, decoy]) => [match, decoy]);
  for (const [index, title] of titles.entries()) {
    await service.createCmsEvent(
      ACTORS.dcc, validEventPayload({ title, slug: `search-fixture-${index}` }), repository,
    );
  }

  // Run the repository's actual HTTP filter against PostgreSQL. This adapter
  // supports the quoted scalar filters used here, without emulating other REST routes.
  const client = createClient('http://localhost:54321', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input);
        assert.equal(url.pathname, '/rest/v1/cms_events');
        const filter = url.searchParams.get('or');
        assert.ok(filter);
        const clauses = [...filter.matchAll(/(title|slug|speaker)\.(ilike|imatch)\."((?:[^"\\]|\\.)*)"/g)];
        assert.equal(filter, `(${clauses.map(([clause]) => clause).join(',')})`);
        assert.equal(clauses.length, 3);

        const parameters = [];
        const predicates = clauses.map(([, field, operator, value]) => {
          const pattern = value.replace(/\\(.)/g, '$1');
          parameters.push(operator === 'ilike' ? pattern.replace(/\*/g, '%') : pattern);
          return `${field} ${operator === 'ilike' ? 'ILIKE' : '~*'} $${parameters.length}`;
        });
        const { rows } = await db.query(
          `SELECT * FROM public.cms_events WHERE ${predicates.join(' OR ')}`,
          parameters,
        );
        return Response.json(rows, { headers: { 'Content-Range': `*/${rows.length}` } });
      },
    },
  });
  const prodRepo = service.createSupabaseCmsEventsRepository(client);
  for (const [search, expected] of cases) {
    const result = await service.listCmsEvents(ACTORS.dcc, { search }, prodRepo);
    assert.deepEqual(result.data.map(({ title }) => title), [expected]);
    assert.equal(result.pagination.total, 1);
  }
});

test('editorial transition matrix rejects published/archived -> pending_review even for directors and DCC', () => {
  for (const actor of [ACTORS.delegateId, ACTORS.directorId, ACTORS.dcc, ACTORS.admin]) {
    assert.throws(
      () => validation.resolveEditorialTransition(actor, 'published', 'pending_review'),
      (err) => err.status === 400 && err.code === 'invalid_transition',
    );
    assert.throws(
      () => validation.resolveEditorialTransition(actor, 'archived', 'pending_review'),
      (err) => err.status === 400 && err.code === 'invalid_transition',
    );
  }
  assert.equal(validation.resolveEditorialTransition(ACTORS.delegateId, 'draft', 'pending_review'), 'submit_review');
  assert.equal(validation.resolveEditorialTransition(ACTORS.delegateId, 'draft', 'published'), 'approve_publish');
  assert.equal(validation.resolveEditorialTransition(ACTORS.delegateId, 'published', 'archived'), 'archive');
  assert.equal(validation.resolveEditorialTransition(ACTORS.delegateId, 'archived', 'draft'), 'restore');
  assert.equal(validation.resolveEditorialTransition(ACTORS.delegateId, 'archived', 'published'), 'approve_publish');
  assert.equal(validation.resolveEditorialTransition(ACTORS.directorId, 'archived', 'draft'), 'restore');
  assert.equal(validation.resolveEditorialTransition(ACTORS.directorId, 'archived', 'published'), 'approve_publish');
});

test('dual editorial workflow enforces permissions by role/area, handles TOCTOU status conflicts and logs atomically', async (t) => {
  const { db, repository } = await createPgliteCmsHarness(t);

  // Delegado ID publica directamente en su área y queda registrado como publicador/auditor
  const delegatePublished = await service.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({ title: 'Evento Publicado Directo por Delegado', status: 'published' }),
    repository,
  );
  assert.equal(delegatePublished.status, 'published');
  assert.equal(delegatePublished.created_by, ACTORS.delegateId.userId);
  assert.equal(delegatePublished.reviewed_by, ACTORS.delegateId.userId);
  assert.ok(delegatePublished.published_at);

  const editedPublished = await service.updateCmsEvent(
    ACTORS.delegateId,
    delegatePublished.id,
    { title: 'Evento Publicado Editado por Delegado' },
    repository,
  );
  assert.equal(editedPublished.title, 'Evento Publicado Editado por Delegado');

  const archivedByDelegate = await service.transitionCmsEventStatus(
    ACTORS.delegateId,
    delegatePublished.id,
    'archived',
    'Retirado por delegado',
    repository,
  );
  assert.equal(archivedByDelegate.status, 'archived');

  const republishedByDelegate = await service.transitionCmsEventStatus(
    ACTORS.delegateId,
    delegatePublished.id,
    'published',
    'Republicado por delegado',
    repository,
  );
  assert.equal(republishedByDelegate.status, 'published');
  assert.equal(republishedByDelegate.reviewed_by, ACTORS.delegateId.userId);

  const delegateLogsRes = await db.query(
    'SELECT action, from_status, to_status, actor_id, actor_email FROM public.cms_audit_logs WHERE entity_id = $1 ORDER BY created_at ASC, id ASC',
    [delegatePublished.id],
  );
  assert.deepEqual(
    delegateLogsRes.rows.map((l) => [l.action, l.from_status, l.to_status, l.actor_id, l.actor_email]),
    [
      ['create', null, 'published', ACTORS.delegateId.userId, ACTORS.delegateId.email],
      ['update', 'published', 'published', ACTORS.delegateId.userId, ACTORS.delegateId.email],
      ['archive', 'published', 'archived', ACTORS.delegateId.userId, ACTORS.delegateId.email],
      ['approve_publish', 'archived', 'published', ACTORS.delegateId.userId, ACTORS.delegateId.email],
    ],
  );

  // Delegado ID sigue bloqueado para crear en otra área o hacer DELETE en su propia área
  await assert.rejects(
    () =>
      service.createCmsEvent(
        ACTORS.delegateId,
        validEventPayload({ area_scope: 'ACD' }),
        repository,
      ),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () => service.deleteCmsEvent(ACTORS.delegateId, delegatePublished.id, repository),
    (err) => err.status === 403 && err.code === 'forbidden',
  );

  // Flujo opcional de revisión previa (draft -> pending_review -> approved por Director ID)
  const draft = await service.createCmsEvent(ACTORS.delegateId, validEventPayload(), repository);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.created_by, ACTORS.delegateId.userId);
  assert.equal(draft.published_at, null);

  const pending = await service.transitionCmsEventStatus(
    ACTORS.delegateId,
    draft.id,
    'pending_review',
    'Listo para revisión del director',
    repository,
  );
  assert.equal(pending.status, 'pending_review');

  const published = await service.transitionCmsEventStatus(
    ACTORS.directorId,
    draft.id,
    'published',
    'Aprobado por Dirección de ID',
    repository,
  );
  assert.equal(published.status, 'published');
  assert.equal(published.reviewed_by, ACTORS.directorId.userId);
  assert.ok(published.published_at);

  // TOCTOU race condition: evento cambia de estado concurrentemente -> 409 status_conflict sin sobrescribir
  const raceDraft = await service.createCmsEvent(
    ACTORS.delegateId,
    validEventPayload({ title: 'Evento en carrera TOCTOU' }),
    repository,
  );
  const racingRepo = {
    ...repository,
    async getById(id) {
      return await repository.getById(id);
    },
    async update(id, expectedStatus, patch, audit) {
      await service.transitionCmsEventStatus(
        ACTORS.directorId,
        id,
        'published',
        'Publicado concurrentemente',
        repository,
      );
      return await repository.update(id, expectedStatus, patch, audit);
    },
  };
  await assert.rejects(
    () =>
      service.updateCmsEvent(
        ACTORS.delegateId,
        raceDraft.id,
        { title: 'Edición tardía del delegado' },
        racingRepo,
      ),
    (err) => err.status === 409 && err.code === 'status_conflict',
  );
  const raceAfter = await repository.getById(raceDraft.id);
  assert.equal(raceAfter.title, 'Evento en carrera TOCTOU');
  assert.equal(raceAfter.status, 'published');

  // DCC (ALL) crea y publica en ACD; Director y Delegado de ID reciben 403; solo Admin puede eliminar
  const acdEvent = await service.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({
      title: 'Maratón de Algoritmos ACD',
      area_scope: 'ACD',
      category: 'Competencia',
      status: 'published',
    }),
    repository,
  );
  assert.equal(acdEvent.status, 'published');

  await assert.rejects(
    () => service.getCmsEventById(ACTORS.directorId, acdEvent.id, repository),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () => service.getCmsEventById(ACTORS.delegateId, acdEvent.id, repository),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () => service.updateCmsEvent(ACTORS.delegateId, acdEvent.id, { title: 'Intento ACD' }, repository),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () =>
      service.transitionCmsEventStatus(
        ACTORS.delegateId,
        acdEvent.id,
        'archived',
        'Intento ACD',
        repository,
      ),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  await assert.rejects(
    () =>
      service.createCmsEvent(
        ACTORS.dcc,
        validEventPayload({ slug: acdEvent.slug }),
        repository,
      ),
    (err) => err.status === 409 && err.code === 'duplicate_slug',
  );
  await assert.rejects(
    () => service.deleteCmsEvent(ACTORS.dcc, acdEvent.id, repository),
    (err) => err.status === 403 && err.code === 'forbidden',
  );

  const deleted = await service.deleteCmsEvent(ACTORS.admin, acdEvent.id, repository);
  assert.deepEqual(deleted, { deleted: true, id: acdEvent.id });

  const logsRes = await db.query(
    'SELECT entity_id, action, from_status, to_status, actor_email, metadata FROM public.cms_audit_logs ORDER BY created_at ASC',
  );
  const draftLogs = logsRes.rows.filter((r) => r.entity_id === draft.id);
  assert.deepEqual(
    draftLogs.map((l) => [l.action, l.from_status, l.to_status]),
    [
      ['create', null, 'draft'],
      ['submit_review', 'draft', 'pending_review'],
      ['approve_publish', 'pending_review', 'published'],
    ],
  );
  assert.equal(draftLogs[2].metadata.review_comment, 'Aprobado por Dirección de ID');
  assert.equal(draftLogs[2].actor_email, ACTORS.directorId.email);
});

test('mutations and audit logs commit atomically (rollback if audit insert fails)', async (t) => {
  const { db, repository } = await createPgliteCmsHarness(t);

  const existing = await service.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({ title: 'Evento Atómico', status: 'draft' }),
    repository,
  );

  await db.exec(`
    CREATE FUNCTION test_abort_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'test_audit_failure';
    END $$;
    CREATE TRIGGER test_abort_audit
      BEFORE INSERT ON public.cms_audit_logs
      FOR EACH ROW EXECUTE FUNCTION test_abort_audit();
  `);

  await assert.rejects(
    () =>
      service.createCmsEvent(
        ACTORS.dcc,
        validEventPayload({ title: 'Evento Fallido', slug: 'evento-fallido-atomico' }),
        repository,
      ),
    { code: 'database_error', status: 500 },
  );
  const afterFailedCreate = await db.query(
    "SELECT count(*)::int AS n FROM public.cms_events WHERE slug = 'evento-fallido-atomico'",
  );
  assert.equal(afterFailedCreate.rows[0].n, 0, 'CREATE rolled back when audit failed');

  await assert.rejects(
    () =>
      service.updateCmsEvent(
        ACTORS.dcc,
        existing.id,
        { title: 'Título Revertido' },
        repository,
      ),
    { code: 'database_error', status: 500 },
  );
  assert.equal((await repository.getById(existing.id)).title, 'Evento Atómico');

  await assert.rejects(
    () => service.transitionCmsEventStatus(ACTORS.dcc, existing.id, 'published', undefined, repository),
    { code: 'database_error', status: 500 },
  );
  assert.equal((await repository.getById(existing.id)).status, 'draft');

  await assert.rejects(
    () => service.deleteCmsEvent(ACTORS.admin, existing.id, repository),
    { code: 'database_error', status: 500 },
  );
  assert.ok(await repository.getById(existing.id), 'DELETE rolled back when audit failed');
});

test('SQL security & integrity: linked cms_news cascades on event delete, direct writes audit, board email is protected and audit impersonation is blocked', async (t) => {
  const { db, repository } = await createPgliteCmsHarness(t);

  // 1. ON DELETE CASCADE en cms_news al eliminar un evento enlazado
  const linkedEvent = await service.createCmsEvent(
    ACTORS.admin,
    validEventPayload({ title: 'Evento Enlazado', status: 'published' }),
    repository,
  );
  await db.query(
    "INSERT INTO public.cms_news (source_type, event_id, status, is_active) VALUES ('event', $1, 'published', true)",
    [linkedEvent.id],
  );
  await service.deleteCmsEvent(ACTORS.admin, linkedEvent.id, repository);
  const newsAfterDelete = await db.query(
    'SELECT count(*)::int AS n FROM public.cms_news WHERE event_id = $1',
    [linkedEvent.id],
  );
  assert.equal(newsAfterDelete.rows[0].n, 0);

  // 2. Privacidad de email en cms_board_members para usuarios authenticated sin permisos CMS
  await db.query(
    `INSERT INTO public.cms_board_members
      (full_name, role_title, member_type, area_scope, photo_url, email, status, is_active)
     VALUES ('Director Privado', 'Director ID', 'director', 'ID', '/photo.webp', 'secreto@uni.pe', 'published', true)`,
  );
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.plainUser.userId}', false);`,
  );
  await assert.rejects(
    () => db.query('SELECT email FROM public.cms_board_members'),
    /permission denied/,
  );
  const publicViewRows = await db.query('SELECT full_name FROM public.cms_public_board_members');
  assert.equal(publicViewRows.rows.length, 1);
  await db.exec('RESET ROLE');

  // 3. Escritura directa en cms_events como authenticated genera fila en cms_audit_logs con actor real
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.delegateId.userId}', false);`,
  );
  const directInsert = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('directo-delegado', 'Evento Directo', 'Desc', now(), 'UNI', 'Workshop', 'ID', '/img.webp', 'draft')
     RETURNING id`,
  );
  const directId = directInsert.rows[0].id;
  await db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [directId]);

  // 4. Delegado NO puede suplantar a otro actor ni insertar acción approve_publish en cms_audit_logs
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_audit_logs
          (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
         VALUES ('cms_events', $1, 'approve_publish', 'pending_review', 'published', $2, $3, 'ID', '{}'::jsonb)`,
        [directId, ACTORS.admin.userId, ACTORS.admin.email],
      ),
    /row-level security/,
  );
  await db.exec('RESET ROLE');

  const directLogs = await db.query(
    'SELECT action, from_status, to_status, actor_id, actor_email FROM public.cms_audit_logs WHERE entity_id = $1 ORDER BY created_at ASC',
    [directId],
  );
  assert.deepEqual(
    directLogs.rows.map((r) => [r.action, r.from_status, r.to_status, r.actor_email]),
    [
      ['create', null, 'draft', ACTORS.delegateId.email],
      ['submit_review', 'draft', 'pending_review', ACTORS.delegateId.email],
    ],
  );
});

test('an RPC does not suppress later direct status audits in the same transaction', async (t) => {
  const { db, repository } = await createPgliteCmsHarness(t);
  const event = await service.createCmsEvent(ACTORS.directorId, validEventPayload(), repository);

  await db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE service_role');
    await tx.query(
      "SELECT public.cms_event_transition_status($1, 'draft', 'published', 'approve_publish', $2, $3, 'director')",
      [event.id, ACTORS.directorId.userId, ACTORS.directorId.email],
    );
    await tx.query("UPDATE public.cms_events SET status = 'archived' WHERE id = $1", [event.id]);
  });

  const { rows } = await db.query(
    "SELECT from_status, to_status, actor_id, actor_email FROM public.cms_audit_logs WHERE entity_id = $1 AND action IN ('approve_publish', 'archive') ORDER BY action",
    [event.id],
  );
  assert.deepEqual(rows, [
    { from_status: 'draft', to_status: 'published', actor_id: ACTORS.directorId.userId, actor_email: ACTORS.directorId.email },
    { from_status: 'published', to_status: 'archived', actor_id: null, actor_email: 'sistema@ccunicode.org' },
  ]);
});

test('listCmsEvents supports filtering by status, category, area_scope, is_featured, search and pagination', async (t) => {
  const { repository } = await createPgliteCmsHarness(t);

  await service.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({
      title: 'Summit IA (UNI)',
      area_scope: 'ID',
      category: 'Summit',
      is_featured: true,
      status: 'published',
    }),
    repository,
  );
  await service.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({
      title: 'Charla Git y GitHub',
      area_scope: 'ID',
      category: 'Charla',
      is_featured: false,
      status: 'draft',
    }),
    repository,
  );
  await service.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({
      title: 'Integración General',
      area_scope: 'GTH',
      category: 'Integración',
      is_featured: false,
      status: 'published',
    }),
    repository,
  );

  const publishedId = await service.listCmsEvents(
    ACTORS.dcc,
    { status: 'published', area_scope: 'ID', is_featured: true, page: 1, pageSize: 10 },
    repository,
  );
  assert.equal(publishedId.data.length, 1);
  assert.equal(publishedId.data[0].title, 'Summit IA (UNI)');

  const searched = await service.listCmsEvents(
    ACTORS.admin,
    { search: '(UNI)', page: 1, pageSize: 5 },
    repository,
  );
  assert.equal(searched.data.length, 1);
  assert.equal(searched.pagination.total, 1);

  const directorList = await service.listCmsEvents(ACTORS.directorId, {}, repository);
  assert.equal(directorList.data.length, 2);
  assert.ok(directorList.data.every((ev) => ev.area_scope === 'ID'));

  await assert.rejects(
    () => service.listCmsEvents(ACTORS.directorId, { area_scope: 'GTH' }, repository),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
});

test('API routes enforce 401 without token, 400 on invalid input and 403 on unauthorized DELETE', async () => {
  const unauthReq = new Request('http://localhost:4321/api/cms/events');
  const resGet = await indexRoute.GET({ request: unauthReq, locals: {} });
  assert.equal(resGet.status, 401);

  const resPostUnauth = await indexRoute.POST({
    request: new Request('http://localhost:4321/api/cms/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
    locals: {},
  });
  assert.equal(resPostUnauth.status, 401);

  const resBadPost = await indexRoute.POST({
    request: new Request('http://localhost:4321/api/cms/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '' }),
    }),
    locals: { cmsActor: ACTORS.dcc },
  });
  assert.equal(resBadPost.status, 400);

  const resForbiddenDelete = await detailRoute.DELETE({
    request: new Request('http://localhost:4321/api/cms/events/11111111-1111-4111-8111-111111111111', {
      method: 'DELETE',
    }),
    params: { id: '11111111-1111-4111-8111-111111111111' },
    locals: { cmsActor: ACTORS.dcc },
  });
  assert.equal(resForbiddenDelete.status, 403);

  const resBadStatus = await statusRoute.PATCH({
    request: new Request(
      'http://localhost:4321/api/cms/events/11111111-1111-4111-8111-111111111111/status',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'inventado' }),
      },
    ),
    params: { id: '11111111-1111-4111-8111-111111111111' },
    locals: { cmsActor: ACTORS.dcc },
  });
  assert.equal(resBadStatus.status, 400);
});

test('SQL triggers enforce transition matrix, audit direct deletes and block direct cms_events audit inserts', async (t) => {
  const { db, repository } = await createPgliteCmsHarness(t);

  // 1. Direct UPDATE by director cannot transition published -> pending_review or archived -> pending_review
  const publishedEvent = await service.createCmsEvent(
    ACTORS.directorId,
    validEventPayload({ title: 'Evento Publicado BD', status: 'published' }),
    repository,
  );
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.directorId.userId}', false);`,
  );
  await assert.rejects(
    () => db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [publishedEvent.id]),
    /invalid_transition/,
  );
  await db.query("UPDATE public.cms_events SET status = 'archived' WHERE id = $1", [publishedEvent.id]);
  await assert.rejects(
    () => db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [publishedEvent.id]),
    /invalid_transition/,
  );
  await db.exec('RESET ROLE');

  // Draft -> pending_review remains available to delegates via direct write
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.delegateId.userId}', false);`,
  );
  const delegateInsert = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('delegado-directo-2', 'Evento Delegado 2', 'Desc', now(), 'UNI', 'Workshop', 'ID', '/img.webp', 'draft')
     RETURNING id`,
  );
  const delegateEventId = delegateInsert.rows[0].id;
  await db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [delegateEventId]);

  // Delegado cannot insert direct cms_audit_logs for entity_type='cms_events' even with own identity & submit_review
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_audit_logs
          (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
         VALUES ('cms_events', $1, 'submit_review', 'draft', 'pending_review', $2, $3, 'ID', '{}'::jsonb)`,
        [delegateEventId, ACTORS.delegateId.userId, ACTORS.delegateId.email],
      ),
    /row-level security/,
  );
  await db.exec('RESET ROLE');

  // 2. Direct DELETE by global admin writes one hard_delete audit record
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.admin.userId}', false);`,
  );
  await db.query('DELETE FROM public.cms_events WHERE id = $1', [delegateEventId]);
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");

  const directDeleteLogs = await db.query(
    "SELECT action, from_status, to_status, actor_id, actor_email, metadata FROM public.cms_audit_logs WHERE entity_id = $1 AND metadata->>'operation' = 'hard_delete'",
    [delegateEventId],
  );
  assert.equal(directDeleteLogs.rows.length, 1);
  assert.equal(directDeleteLogs.rows[0].action, 'archive');
  assert.equal(directDeleteLogs.rows[0].from_status, 'pending_review');
  assert.equal(directDeleteLogs.rows[0].to_status, null);
  assert.equal(directDeleteLogs.rows[0].actor_id, ACTORS.admin.userId);
  assert.equal(directDeleteLogs.rows[0].actor_email, ACTORS.admin.email);
  assert.equal(directDeleteLogs.rows[0].metadata.source, 'direct_table_write');
});

test('validator rejects attendees_count above PostgreSQL int32 max and RPCs enforce current area_scope and is_active', async (t) => {
  const { db, repository } = await createPgliteCmsHarness(t);

  // 1. attendees_count > 2147483647 returns 400 validation_error with field detail on create & update
  await assert.rejects(
    () =>
      service.createCmsEvent(
        ACTORS.dcc,
        validEventPayload({ attendees_count: 2147483648 }),
        repository,
      ),
    (err) => err instanceof CmsError && err.code === 'validation_error' && err.status === 400 && Boolean(err.details?.attendees_count),
  );

  const draft = await service.createCmsEvent(
    ACTORS.dcc,
    validEventPayload({ title: 'Evento Concurrencia Area', area_scope: 'ID', status: 'draft' }),
    repository,
  );

  await assert.rejects(
    () =>
      service.updateCmsEvent(
        ACTORS.dcc,
        draft.id,
        { attendees_count: 2147483648 },
        repository,
      ),
    (err) => err instanceof CmsError && err.code === 'validation_error' && err.status === 400 && Boolean(err.details?.attendees_count),
  );

  // 2. Concurrent area reassignment: if DCC moves ID -> ACD after delegateId read, delegate writes fail with 403
  const wrappedRepo = {
    ...repository,
    async getById(id) {
      return await repository.getById(id);
    },
    async update(id, expectedStatus, patch, audit) {
      if (audit.actorId === ACTORS.delegateId.userId) {
        await service.updateCmsEvent(ACTORS.dcc, id, { area_scope: 'ACD' }, repository);
      }
      return await repository.update(id, expectedStatus, patch, audit);
    },
    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      if (audit.actorId === ACTORS.delegateId.userId) {
        await service.updateCmsEvent(ACTORS.dcc, id, { area_scope: 'ID' }, repository);
      }
      return await repository.transitionStatus(id, expectedStatus, nextStatus, action, audit);
    },
  };

  await assert.rejects(
    () => service.updateCmsEvent(ACTORS.delegateId, draft.id, { title: 'Edit ID tras mover a ACD' }, wrappedRepo),
    (err) => err instanceof CmsError && err.code === 'forbidden' && err.status === 403,
  );
  assert.equal((await repository.getById(draft.id)).area_scope, 'ACD');

  // DCC can still reassign ACD -> ID
  await service.updateCmsEvent(ACTORS.dcc, draft.id, { area_scope: 'ID' }, repository);
  assert.equal((await repository.getById(draft.id)).area_scope, 'ID');

  // If moved back to ACD right before transitionStatus RPC executes, delegate transition fails with 403
  const raceTransitionRepo = {
    ...repository,
    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      await service.updateCmsEvent(ACTORS.dcc, id, { area_scope: 'ACD' }, repository);
      return await repository.transitionStatus(id, expectedStatus, nextStatus, action, audit);
    },
  };
  await assert.rejects(
    () => service.transitionCmsEventStatus(ACTORS.delegateId, draft.id, 'pending_review', undefined, raceTransitionRepo),
    (err) => err instanceof CmsError && err.code === 'forbidden' && err.status === 403,
  );

  // 3. Concurrent deactivation: if actor's is_active flips false before transitionStatus acquires lock, RPC rejects 403
  const raceDeactivateRepo = {
    ...repository,
    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      await db.query(
        'UPDATE public.cms_user_permissions SET is_active = false WHERE user_id = $1',
        [ACTORS.dcc.userId],
      );
      return await repository.transitionStatus(id, expectedStatus, nextStatus, action, audit);
    },
  };
  await assert.rejects(
    () => service.transitionCmsEventStatus(ACTORS.dcc, draft.id, 'published', 'Aprobar', raceDeactivateRepo),
    (err) => err instanceof CmsError && err.code === 'forbidden' && err.status === 403,
  );
  assert.equal((await repository.getById(draft.id)).status, 'draft');
});

test('incremental migration upgrades a CMS-9 database without re-running 20261122_cms_core.sql', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO authenticated;
  `);

  // Simular una base que ya ejecutó CMS-9 original (sin las RPCs ni triggers endurecidos
  // y con las políticas RLS iniciales donde delegate estaba limitado a draft/pending_review)
  await db.exec(cmsMigrationSql);
  await db.exec(`
    DROP TRIGGER IF EXISTS trg_cms_events_audit_direct ON public.cms_events;
    DROP TRIGGER IF EXISTS trg_cms_projects_audit_direct ON public.cms_projects;
    DROP TRIGGER IF EXISTS trg_cms_news_audit_direct ON public.cms_news;
    DROP TRIGGER IF EXISTS trg_cms_alliances_audit_direct ON public.cms_alliances;
    DROP TRIGGER IF EXISTS trg_cms_metrics_audit_direct ON public.cms_metrics;
    DROP TRIGGER IF EXISTS trg_cms_board_members_audit_direct ON public.cms_board_members;
    DROP TRIGGER IF EXISTS trg_cms_events_enforce_status_transition ON public.cms_events;
    DROP FUNCTION IF EXISTS public.cms_events_audit_direct_write();
    DROP FUNCTION IF EXISTS public.cms_content_audit_direct_write();
    DROP FUNCTION IF EXISTS public.cms_events_enforce_status_transition();
    DROP FUNCTION IF EXISTS public.cms_event_create(jsonb, uuid, text, text);
    DROP FUNCTION IF EXISTS public.cms_event_update(uuid, public.cms_content_status, jsonb, uuid, text, text[]);
    DROP FUNCTION IF EXISTS public.cms_event_transition_status(uuid, public.cms_content_status, public.cms_content_status, text, uuid, text, text, text);
    DROP FUNCTION IF EXISTS public.cms_event_delete(uuid, uuid, text);
    DROP FUNCTION IF EXISTS public.cms_admin_board_members();

    DROP POLICY IF EXISTS "Creacion de eventos segun flujo dual y area" ON public.cms_events;
    CREATE POLICY "Creacion de eventos segun flujo dual y area"
        ON public.cms_events
        FOR INSERT
        TO authenticated
        WITH CHECK (
            EXISTS (
                SELECT 1 FROM public.cms_current_permission() cp
                WHERE (cp.role IN ('admin', 'dcc') AND cp.area_scope = 'ALL')
                   OR (cp.role = 'director' AND cp.area_scope = cms_events.area_scope)
                   OR (
                       cp.role = 'delegate'
                       AND cp.area_scope = cms_events.area_scope
                       AND cms_events.status IN ('draft', 'pending_review')
                   )
            )
        );

    DROP POLICY IF EXISTS "Actualizacion de eventos segun flujo dual y area" ON public.cms_events;
    CREATE POLICY "Actualizacion de eventos segun flujo dual y area"
        ON public.cms_events
        FOR UPDATE
        TO authenticated
        USING (
            EXISTS (
                SELECT 1 FROM public.cms_current_permission() cp
                WHERE (cp.role IN ('admin', 'dcc') AND cp.area_scope = 'ALL')
                   OR (cp.role = 'director' AND cp.area_scope = cms_events.area_scope)
                   OR (
                       cp.role = 'delegate'
                       AND cp.area_scope = cms_events.area_scope
                       AND cms_events.status IN ('draft', 'pending_review')
                   )
            )
        )
        WITH CHECK (
            EXISTS (
                SELECT 1 FROM public.cms_current_permission() cp
                WHERE (cp.role IN ('admin', 'dcc') AND cp.area_scope = 'ALL')
                   OR (cp.role = 'director' AND cp.area_scope = cms_events.area_scope)
                   OR (
                       cp.role = 'delegate'
                       AND cp.area_scope = cms_events.area_scope
                       AND cms_events.status IN ('draft', 'pending_review')
                   )
            )
        );
  `);

  for (const actor of [ACTORS.admin, ACTORS.directorId, ACTORS.delegateId]) {
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [
      actor.userId,
      actor.email,
    ]);
    await db.query(
      'INSERT INTO public.cms_user_permissions (user_id, email, role, area_scope, is_active) VALUES ($1, $2, $3, $4, true)',
      [actor.userId, actor.email, actor.role, actor.area_scope],
    );
  }

  // Antes de la incremental, delegate NO puede insertar un evento directamente en published
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.delegateId.userId}', false);`,
  );
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_events
          (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
         VALUES ('evento-pre-upgrade-delegado', 'Bloqueado Pre Upgrade', 'Desc', now(), 'UNI', 'Workshop', 'ID', '/img.webp', 'published')`,
      ),
    /row-level security/,
  );
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");

  // Aplicar únicamente la migración incremental de CMS-13
  await db.exec(cmsIncrementalMigrationSql);

  const created = await db.query(
    'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
    [
      JSON.stringify({ ...validEventPayload({ title: 'Evento Upgrade Incremental' }), slug: 'evento-upgrade-inc', status: 'draft' }),
      ACTORS.directorId.userId,
      ACTORS.directorId.email,
      ACTORS.directorId.role,
    ],
  );
  const eventId = created.rows[0].data.id;

  // Edición directa con el mismo estado debe registrarse en cms_audit_logs
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.directorId.userId}', false);`,
  );
  await db.query(
    "UPDATE public.cms_events SET title = 'Evento Editado Directamente' WHERE id = $1",
    [eventId],
  );
  await db.query("UPDATE public.cms_events SET status = 'published' WHERE id = $1", [eventId]);
  await assert.rejects(
    () => db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [eventId]),
    /invalid_transition/,
  );
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");

  const logs = await db.query(
    'SELECT action, from_status, to_status, actor_email FROM public.cms_audit_logs WHERE entity_id = $1 ORDER BY created_at ASC, id ASC',
    [eventId],
  );
  assert.deepEqual(logs.rows, [
    { action: 'create', from_status: null, to_status: 'draft', actor_email: ACTORS.directorId.email },
    { action: 'update', from_status: 'draft', to_status: 'draft', actor_email: ACTORS.directorId.email },
    { action: 'approve_publish', from_status: 'draft', to_status: 'published', actor_email: ACTORS.directorId.email },
  ]);

  // Tras la incremental, delegate SÍ puede publicar directo en ID y sigue bloqueado en ACD
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.delegateId.userId}', false);`,
  );
  const delegatedUpgrade = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('evento-post-upgrade-delegado', 'Publicado Post Upgrade', 'Desc', now(), 'UNI', 'Workshop', 'ID', '/img.webp', 'published')
     RETURNING id, status`,
  );
  assert.equal(delegatedUpgrade.rows[0].status, 'published');
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_events
          (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
         VALUES ('evento-post-upgrade-acd', 'Bloqueado ACD', 'Desc', now(), 'UNI', 'Workshop', 'ACD', '/img.webp', 'published')`,
      ),
    /row-level security/,
  );
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");

  // Con ambas migraciones aplicadas, una publicación RPC bajo service_role con claim sub distinto
  // deja exactamente 1 fila de auditoría en cms_audit_logs (sin duplicado del trigger directo).
  const svcDraft = await db.query(
    'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
    [
      JSON.stringify({ ...validEventPayload({ title: 'Evento RPC Service Role Sub' }), slug: 'evento-rpc-sr-sub', status: 'draft' }),
      ACTORS.delegateId.userId,
      ACTORS.delegateId.email,
      ACTORS.delegateId.role,
    ],
  );
  await db.exec(
    `SET ROLE service_role; SELECT set_config('request.jwt.claim.sub', '${ACTORS.admin.userId}', false);`,
  );
  await db.query(
    "SELECT public.cms_event_transition_status($1::uuid, 'draft', 'published', 'approve_publish', $2::uuid, $3::text, 'director')",
    [svcDraft.rows[0].data.id, ACTORS.directorId.userId, ACTORS.directorId.email],
  );
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");

  const publishLogs = await db.query(
    `SELECT action, actor_id, actor_email, metadata->>'source' AS source
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_events' AND entity_id = $1 AND action = 'approve_publish'`,
    [svcDraft.rows[0].data.id],
  );
  assert.deepEqual(publishLogs.rows, [
    {
      action: 'approve_publish',
      actor_id: ACTORS.directorId.userId,
      actor_email: ACTORS.directorId.email,
      source: null,
    },
  ]);

  // Aplicar migración incremental 20261125 y verificar guard `pending_review` para `delegate`
  await db.exec(cmsPendingReviewGuardSql);

  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ACTORS.delegateId.userId}', false);`,
  );
  const pendingEvent = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('evento-pending-guard', 'Evento Pending Guard', 'Desc', now(), 'UNI', 'Workshop', 'ID', '/img.webp', 'pending_review')
     RETURNING id`,
  );
  const pendingEventId = pendingEvent.rows[0].id;

  // Edición de metadatos sin cambio de estado sigue permitida para el delegado
  await db.query("UPDATE public.cms_events SET summary = 'Resumen actualizado en revisión' WHERE id = $1", [
    pendingEventId,
  ]);

  // Cambiar el estado desde pending_review queda bloqueado para el delegado (trigger directo)
  for (const blockedStatus of ['published', 'draft', 'archived']) {
    await assert.rejects(
      () =>
        db.query('UPDATE public.cms_events SET status = $1 WHERE id = $2', [
          blockedStatus,
          pendingEventId,
        ]),
      /forbidden:/,
    );
  }

  // Mismo bloqueo para `cms_projects` en pending_review
  const pendingProject = await db.query(
    `INSERT INTO public.cms_projects
      (slug, title, description, long_description, area_scope, faculty_badge, category, thumbnail_url, status)
     VALUES ('proyecto-pending-guard', 'Proyecto Pending', 'Resumen', 'Detalle', 'ID', 'FIIS', 'Web', '/p.webp', 'pending_review')
     RETURNING id`,
  );
  await assert.rejects(
    () =>
      db.query("UPDATE public.cms_projects SET status = 'published' WHERE id = $1", [
        pendingProject.rows[0].id,
      ]),
    /forbidden:/,
  );
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");

  // También queda bloqueado en la RPC cms_event_transition_status para el delegado
  await assert.rejects(
    () =>
      db.query(
        "SELECT public.cms_event_transition_status($1::uuid, 'pending_review', 'published', 'approve_publish', $2::uuid, $3::text, 'delegate')",
        [pendingEventId, ACTORS.delegateId.userId, ACTORS.delegateId.email],
      ),
    /forbidden:/,
  );

  // Director de ID sí puede aprobar el evento en pending_review
  const directorApproved = await db.query(
    "SELECT public.cms_event_transition_status($1::uuid, 'pending_review', 'published', 'approve_publish', $2::uuid, $3::text, 'director') AS data",
    [pendingEventId, ACTORS.directorId.userId, ACTORS.directorId.email],
  );
  assert.equal(directorApproved.rows[0].data.status, 'published');
});

test('resolveCmsActor reuses middleware locals.user even when request has stale cookie and aligns with CMS-10 helpers', async () => {
  const staleCookieReq = new Request('http://localhost:4321/api/cms/events', {
    headers: { cookie: 'sb-access-token=stale-expired-token-value-123456' },
  });

  // 1. locals.user presente: se reutiliza sin releer la cookie anterior
  const resolved = await auth.resolveCmsActor(staleCookieReq, {
    user: {
      id: ACTORS.dcc.userId,
      email: ACTORS.dcc.email,
      role: 'approver',
      dbRole: 'dcc',
      areaScope: 'ALL',
      canPublish: true,
    },
  });
  assert.deepEqual(resolved, ACTORS.dcc);

  // 2. locals.user === null: rechaza con 401 sin fallback a cookie vieja
  await assert.rejects(
    () => auth.resolveCmsActor(staleCookieReq, { user: null }),
    (err) => err instanceof CmsError && err.status === 401 && err.code === 'unauthorized',
  );

  // 3. Ruta API reutiliza locals.user y devuelve 403 en DELETE para dcc
  const resForbiddenDelete = await detailRoute.DELETE({
    request: new Request('http://localhost:4321/api/cms/events/11111111-1111-4111-8111-111111111111', {
      method: 'DELETE',
      headers: { cookie: 'sb-access-token=stale-expired-token-value-123456' },
    }),
    params: { id: '11111111-1111-4111-8111-111111111111' },
    locals: {
      user: {
        id: ACTORS.dcc.userId,
        email: ACTORS.dcc.email,
        role: 'approver',
        dbRole: 'dcc',
        areaScope: 'ALL',
        canPublish: true,
      },
    },
  });
  assert.equal(resForbiddenDelete.status, 403);

  // 4. Helpers compartidos con CMS-10 (#187)
  assert.deepEqual(auth.mapDbRoleToAppRole('director'), { role: 'approver', canPublish: true });
  assert.deepEqual(auth.mapDbRoleToAppRole('delegate'), { role: 'editor', canPublish: true });
  assert.equal(auth.CMS_AUTH_COOKIES.ACCESS_TOKEN, 'sb-access-token');

  const okRes = clientHelpers.cmsResponse({ ok: true }, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.success, true);
  assert.equal(okBody.data.ok, true);

  const errRes = clientHelpers.cmsError('UNAUTHORIZED', 'No autorizado', 401);
  const errBody = await errRes.json();
  assert.equal(errBody.success, false);
  assert.equal(errBody.error.code, 'UNAUTHORIZED');
});

test('renewed session from CMS-10 middleware keeps Events POST and GET working even when Request carries expired cookie', async (t) => {
  const { repository } = await createPgliteCmsHarness(t);

  const jar = new Map([
    ['sb-access-token', { value: 'expired-access-token-000000' }],
    ['sb-refresh-token', { value: 'valid-refresh-token-111111' }],
  ]);
  const mockCookies = {
    get: (name) => jar.get(name),
    set: (name, value) => jar.set(name, { value }),
    delete: (name) => jar.delete(name),
  };

  // Simula getUser fallando por token expirado y refreshSession renovando con éxito en middleware (#187)
  const renewedUser = await auth.verifyCmsSession(mockCookies, {
    authClient: {
      auth: {
        async getUser() {
          return { data: { user: null }, error: new Error('JWT expired') };
        },
        async refreshSession({ refresh_token }) {
          assert.equal(refresh_token, 'valid-refresh-token-111111');
          return {
            data: {
              user: { id: ACTORS.delegateId.userId },
              session: {
                access_token: 'renewed-access-token-999999',
                refresh_token: 'renewed-refresh-token-888888',
              },
            },
            error: null,
          };
        },
      },
    },
    loadPermissions: async (userId) => {
      assert.equal(userId, ACTORS.delegateId.userId);
      return {
        id: ACTORS.delegateId.userId,
        email: ACTORS.delegateId.email,
        role: 'editor',
        dbRole: 'delegate',
        areaScope: 'ID',
        canPublish: true,
        isActive: true,
        createdAt: '',
        updatedAt: '',
      };
    },
  });

  assert.ok(renewedUser);
  assert.equal(jar.get('sb-access-token')?.value, 'renewed-access-token-999999');
  assert.equal(jar.get('sb-refresh-token')?.value, 'renewed-refresh-token-888888');

  // Request aún conserva la cookie vencida original, pero locals.user trae la sesión recién renovada
  const postRes = await indexRoute.handlePostCmsEvent(
    new Request('http://localhost:4321/api/cms/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: 'sb-access-token=expired-access-token-000000',
      },
      body: JSON.stringify(
        validEventPayload({
          title: 'Evento Con Sesión Renovada',
          slug: 'evento-con-sesion-renovada',
          status: 'published',
        }),
      ),
    }),
    { user: renewedUser },
    repository,
  );
  assert.equal(postRes.status, 201);
  const postBody = await postRes.json();
  assert.equal(postBody.data.status, 'published');
  assert.equal(postBody.data.reviewed_by, ACTORS.delegateId.userId);

  const getRes = await indexRoute.handleGetCmsEvents(
    new Request('http://localhost:4321/api/cms/events?search=Renovada', {
      headers: { cookie: 'sb-access-token=expired-access-token-000000' },
    }),
    { user: renewedUser },
    repository,
  );
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.pagination.total, 1);
  assert.equal(getBody.data[0].slug, 'evento-con-sesion-renovada');
});

test('unified cms.ts contract aligns CMS_ALLOWED_TRANSITIONS_BY_ROLE and getEventsFallback', () => {
  assert.deepEqual(cmsTypes.CMS_ALLOWED_TRANSITIONS_BY_ROLE.delegate.pending_review, []);
  for (const target of ['draft', 'published', 'archived']) {
    assert.throws(
      () => validation.resolveEditorialTransition(ACTORS.delegateId, 'pending_review', target),
      (err) => err instanceof CmsError && err.status === 403 && err.code === 'forbidden',
    );
  }
  assert.equal(
    validation.resolveEditorialTransition(ACTORS.directorId, 'pending_review', 'published'),
    'approve_publish',
  );
  assert.equal(
    validation.resolveEditorialTransition(ACTORS.dcc, 'pending_review', 'draft', {
      reviewComment: 'Corregir descripción antes de publicar.',
    }),
    'reject_to_draft',
  );
  assert.equal(
    validation.resolveEditorialTransition(ACTORS.admin, 'pending_review', 'archived'),
    'archive',
  );

  const fallbackEvents = fallback.getEventsFallback();
  assert.ok(fallbackEvents.length > 0);
  for (const ev of fallbackEvents) {
    assert.equal(typeof ev.slug, 'string');
    assert.equal(typeof ev.title, 'string');
    assert.equal(typeof ev.event_date, 'string');
    assert.equal(typeof ev.thumbnail_url, 'string');
    assert.equal(typeof ev.area_scope, 'string');
    assert.equal(ev.status, 'published');
    assert.ok(cmsTypes.CMS_EVENT_CATEGORIES.includes(ev.category));
    assert.equal(typeof ev.attendees_count, 'number');
    assert.ok(Array.isArray(ev.highlights));
    assert.equal('eventType' in ev, false);
    assert.equal('featuredInHome' in ev, false);
  }
});
