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

const validation = await server.ssrLoadModule('/src/lib/cms/projects-validation.ts');
const service = await server.ssrLoadModule('/src/lib/cms/projects-service.ts');
const reviewQueue = await server.ssrLoadModule('/src/lib/cms/review-queue-service.ts');
const projectsAdminScript = await server.ssrLoadModule('/src/scripts/cms-projects-admin.ts');
const { CmsError } = await server.ssrLoadModule('/src/lib/cms/errors.ts');
const indexRoute = await server.ssrLoadModule('/src/pages/api/cms/projects/index.ts');
const detailRoute = await server.ssrLoadModule('/src/pages/api/cms/projects/[id].ts');
const statusRoute = await server.ssrLoadModule('/src/pages/api/cms/projects/[id]/status.ts');

const cmsCoreSql = await readFile(
  new URL('../supabase/migrations/20261122_cms_core.sql', import.meta.url),
  'utf8',
);
const cmsAuditHardeningSql = await readFile(
  new URL('../supabase/migrations/20261124_cms_events_rpc_and_audit_hardening.sql', import.meta.url),
  'utf8',
);
const cmsPendingGuardSql = await readFile(
  new URL('../supabase/migrations/20261125_cms_pending_review_delegate_guard.sql', import.meta.url),
  'utf8',
);
const cmsProjectsRpcsSql = await readFile(
  new URL('../supabase/migrations/20261127_cms_projects_rpcs.sql', import.meta.url),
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
};

function normalizePgRow(row) {
  const out = { ...row };
  for (const key of ['published_at', 'created_at', 'updated_at']) {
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
    return new CmsError(
      'invalid_transition',
      message.slice('invalid_transition:'.length).trim(),
      400,
    );
  }
  if (message.startsWith('status_conflict:')) {
    return new CmsError('status_conflict', message.slice('status_conflict:'.length).trim(), 409);
  }
  if (err?.code === '23505') {
    return new CmsError('duplicate_slug', 'Ya existe un proyecto registrado con ese slug.', 409, {
      slug: 'El slug ya está en uso.',
    });
  }
  if (err?.code === '23514' || err?.code === '22P02' || err?.code === '22003') {
    return new CmsError('validation_error', fallbackMessage || message, 400);
  }
  return new CmsError('database_error', fallbackMessage || message, 500);
}

async function createPgliteProjectsHarness(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;

  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO authenticated;
  `);

  await db.exec(cmsCoreSql);
  await db.exec(cmsAuditHardeningSql);
  await db.exec(cmsPendingGuardSql);
  await db.exec(cmsProjectsRpcsSql);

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

  const repository = {
    async list(filters) {
      const conditions = [];
      const values = [];

      if (filters.status) {
        values.push(filters.status);
        conditions.push(`status = $${values.length}`);
      }
      if (filters.project_status) {
        values.push(filters.project_status);
        conditions.push(`project_status = $${values.length}`);
      }
      if (filters.area_scope) {
        values.push(filters.area_scope);
        conditions.push(`area_scope = $${values.length}`);
      }
      if (filters.category) {
        values.push(filters.category);
        conditions.push(`category = $${values.length}`);
      }
      if (typeof filters.is_featured === 'boolean') {
        values.push(filters.is_featured);
        conditions.push(`is_featured = $${values.length}`);
      }
      if (filters.search) {
        values.push(`%${filters.search}%`);
        const idx = values.length;
        conditions.push(
          `(title ILIKE $${idx} OR slug ILIKE $${idx} OR faculty_badge ILIKE $${idx} OR COALESCE(category, '') ILIKE $${idx})`,
        );
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const countRes = await db.query(
        `SELECT COUNT(*)::int AS total FROM public.cms_projects ${where}`,
        values,
      );
      const total = countRes.rows[0]?.total ?? 0;

      const offset = (filters.page - 1) * filters.pageSize;
      values.push(filters.pageSize, offset);
      const rowsRes = await db.query(
        `SELECT * FROM public.cms_projects ${where}
         ORDER BY is_featured DESC, display_order ASC, created_at DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values,
      );

      return {
        rows: rowsRes.rows.map(normalizePgRow),
        total,
      };
    },

    async getById(id) {
      const res = await db.query('SELECT * FROM public.cms_projects WHERE id = $1', [id]);
      return res.rows[0] ? normalizePgRow(res.rows[0]) : null;
    },

    async create(payload, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_project_create($1::jsonb, $2::uuid, $3, $4) AS row',
          [JSON.stringify(payload), audit.actorId, audit.actorEmail, audit.actorRole],
        );
        return normalizePgRow(res.rows[0].row);
      } catch (err) {
        throw translatePgError(err, 'No se pudo crear el proyecto.');
      }
    },

    async update(id, expectedStatus, patch, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_project_update($1::uuid, $2::public.cms_content_status, $3::jsonb, $4::uuid, $5, $6::text[]) AS row',
          [
            id,
            expectedStatus,
            JSON.stringify(patch),
            audit.actorId,
            audit.actorEmail,
            Object.keys(patch),
          ],
        );
        return normalizePgRow(res.rows[0].row);
      } catch (err) {
        throw translatePgError(err, 'No se pudo actualizar el proyecto.');
      }
    },

    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      try {
        const res = await db.query(
          `SELECT public.cms_project_transition_status(
            $1::uuid, $2::public.cms_content_status, $3::public.cms_content_status,
            $4, $5::uuid, $6, $7, $8
          ) AS row`,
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
        return normalizePgRow(res.rows[0].row);
      } catch (err) {
        throw translatePgError(err, 'No se pudo actualizar el estado del proyecto.');
      }
    },

    async delete(id, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_project_delete($1::uuid, $2::uuid, $3) AS result',
          [id, audit.actorId, audit.actorEmail],
        );
        return res.rows[0].result;
      } catch (err) {
        throw translatePgError(err, 'No se pudo eliminar el proyecto.');
      }
    },
  };

  const reviewQueueRepository = {
    async listPending(filters) {
      const conditions = [`status = 'pending_review'`];
      const values = [];
      if (filters.area_scope) {
        values.push(filters.area_scope);
        conditions.push(`area_scope = $${values.length}`);
      }
      const where = `WHERE ${conditions.join(' AND ')}`;
      const res = await db.query(
        `SELECT * FROM public.cms_projects ${where} ORDER BY updated_at ASC`,
        values,
      );
      const rows = res.rows.map(normalizePgRow);
      const items = rows.map((row) => ({
        entity_type: 'cms_projects',
        entity_id: row.id,
        slug: row.slug,
        title: row.title,
        area_scope: row.area_scope,
        status: row.status,
        created_by: row.created_by,
        submitted_at: row.updated_at,
        summary: row.description,
        event_date: null,
        category: row.category ?? row.faculty_badge,
        latest_audit: null,
      }));
      return {
        rows: items,
        total: items.length,
      };
    },
  };

  return { db, repository, reviewQueueRepository };
}

function validProjectInput(overrides = {}) {
  return {
    title: 'Unicore Analytics',
    description: 'Plataforma de analítica estudiantil desarrollada en ID.',
    long_description:
      'Unicore Analytics centraliza métricas académicas y proyectos colaborativos de la comunidad UNICODE.',
    area_scope: 'ID',
    faculty_badge: 'ID',
    project_status: 'Active',
    category: 'Plataforma Web',
    is_featured: true,
    display_order: 1,
    thumbnail_url: 'https://cdn.ccunicode.org/projects/unicore-analytics.webp',
    image_position: 'top',
    screenshots: [
      'https://cdn.ccunicode.org/projects/unicore-screen-1.webp',
      '/projects-images/unicore-screen-2.webp',
    ],
    team: [
      {
        name: 'Ana Torres',
        linkedin: 'ana-torres-uni',
        image: '/projects-images/ana.webp',
      },
      {
        name: 'Carlos Díaz',
        linkedin: 'https://www.linkedin.com/in/carlos-diaz/',
        image: null,
      },
    ],
    tech_stack: ['Astro', 'TypeScript', 'Supabase', 'Astro'],
    external_url: 'https://unicore.ccunicode.org',
    repo_url: 'https://github.com/ccunicode/unicore-analytics',
    ...overrides,
  };
}

test('projects-validation validates required fields, team, screenshots, image_position and unsafe URLs', () => {
  assert.equal(validation.generateProjectSlug('  SGA Unicode 2026! '), 'sga-unicode-2026');

  const validated = validation.validateCreateProjectInput(
    validProjectInput({ faculty_badge: undefined }),
  );
  assert.equal(validated.slug, 'unicore-analytics');
  assert.equal(validated.faculty_badge, 'ID');
  assert.deepEqual(validated.tech_stack, ['Astro', 'TypeScript', 'Supabase']);
  assert.equal(validated.image_position, 'top');

  // Missing required fields
  assert.throws(
    () => validation.validateCreateProjectInput({ title: '' }),
    (err) => err instanceof CmsError && err.status === 400 && err.code === 'validation_error',
  );

  // Invalid image_position
  assert.throws(
    () => validation.validateCreateProjectInput(validProjectInput({ image_position: 'diagonal' })),
    (err) => err instanceof CmsError && err.status === 400,
  );

  // Unsafe javascript: and data: URLs in thumbnail, screenshots, external_url, repo_url, team
  assert.throws(
    () =>
      validation.validateCreateProjectInput(
        validProjectInput({ thumbnail_url: 'javascript:alert(1)' }),
      ),
    (err) => err instanceof CmsError && err.status === 400,
  );

  assert.throws(
    () =>
      validation.validateCreateProjectInput(
        validProjectInput({ screenshots: ['data:text/html,<script>alert(1)</script>'] }),
      ),
    (err) => err instanceof CmsError && err.status === 400,
  );

  assert.throws(
    () =>
      validation.validateCreateProjectInput(
        validProjectInput({
          team: [{ name: 'Malicious', linkedin: 'javascript:alert(1)' }],
        }),
      ),
    (err) => err instanceof CmsError && err.status === 400,
  );

  assert.throws(
    () =>
      validation.validateCreateProjectInput(
        validProjectInput({
          team: [{ name: '' }],
        }),
      ),
    (err) => err instanceof CmsError && err.status === 400,
  );

  // Status forbidden in PATCH update payload
  assert.throws(
    () => validation.validateUpdateProjectInput({ status: 'published' }),
    (err) => err instanceof CmsError && err.status === 400,
  );
});

test('delegate and director publish directly in own area with atomic audit logs and are blocked cross-area or on DELETE', async (t) => {
  const { db, repository } = await createPgliteProjectsHarness(t);

  // Delegate in ID publishes directly in ID
  const createdByDelegate = await service.createCmsProject(
    ACTORS.delegateId,
    validProjectInput({ status: 'published' }),
    repository,
  );
  assert.equal(createdByDelegate.status, 'published');
  assert.equal(createdByDelegate.created_by, ACTORS.delegateId.userId);
  assert.equal(createdByDelegate.reviewed_by, ACTORS.delegateId.userId);
  assert.ok(createdByDelegate.published_at);

  // Exactly 1 audit log row (no duplicate direct trigger write)
  const auditRes = await db.query(
    `SELECT * FROM public.cms_audit_logs WHERE entity_type = 'cms_projects' AND entity_id = $1`,
    [createdByDelegate.id],
  );
  assert.equal(auditRes.rows.length, 1);
  assert.equal(auditRes.rows[0].action, 'create');
  assert.equal(auditRes.rows[0].actor_id, ACTORS.delegateId.userId);
  assert.equal(auditRes.rows[0].actor_email, ACTORS.delegateId.email);
  assert.equal(auditRes.rows[0].to_status, 'published');

  // Duplicate slug -> 409 Conflict
  await assert.rejects(
    () =>
      service.createCmsProject(
        ACTORS.directorId,
        validProjectInput({ slug: createdByDelegate.slug }),
        repository,
      ),
    (err) => err instanceof CmsError && err.status === 409 && err.code === 'duplicate_slug',
  );

  // Delegate in ID cannot create or read/mutate ACD
  await assert.rejects(
    () =>
      service.createCmsProject(
        ACTORS.delegateId,
        validProjectInput({ slug: 'acd-proj', area_scope: 'ACD' }),
        repository,
      ),
    (err) => err instanceof CmsError && err.status === 403,
  );

  // Director ACD cannot read ID project
  await assert.rejects(
    () => service.getCmsProjectById(ACTORS.directorAcd, createdByDelegate.id, repository),
    (err) => err instanceof CmsError && err.status === 403,
  );

  // Delegate & Director cannot DELETE (admin-only)
  await assert.rejects(
    () => service.deleteCmsProject(ACTORS.delegateId, createdByDelegate.id, repository),
    (err) => err instanceof CmsError && err.status === 403,
  );
  await assert.rejects(
    () => service.deleteCmsProject(ACTORS.directorId, createdByDelegate.id, repository),
    (err) => err instanceof CmsError && err.status === 403,
  );
  await assert.rejects(
    () => service.deleteCmsProject(ACTORS.dcc, createdByDelegate.id, repository),
    (err) => err instanceof CmsError && err.status === 403,
  );

  // DCC can edit across any area
  const updatedByDcc = await service.updateCmsProject(
    ACTORS.dcc,
    createdByDelegate.id,
    { title: 'Unicore Analytics v2', faculty_badge: 'I+D' },
    repository,
  );
  assert.equal(updatedByDcc.title, 'Unicore Analytics v2');
  assert.equal(updatedByDcc.faculty_badge, 'I+D');

  // Admin can DELETE and leaves hard_delete audit log
  await service.deleteCmsProject(ACTORS.admin, createdByDelegate.id, repository);
  const deletedRow = await repository.getById(createdByDelegate.id);
  assert.equal(deletedRow, null);

  const deleteAuditRes = await db.query(
    `SELECT * FROM public.cms_audit_logs
     WHERE entity_type = 'cms_projects' AND entity_id = $1 AND action = 'archive'`,
    [createdByDelegate.id],
  );
  assert.equal(deleteAuditRes.rows.length, 1);
  assert.equal(deleteAuditRes.rows[0].metadata.operation, 'hard_delete');
});

test('optional 2-step pending_review works in review queue for cms_projects and locks delegate edits', async (t) => {
  const { repository, reviewQueueRepository } = await createPgliteProjectsHarness(t);

  // Delegate creates draft and sends to pending_review
  const draft = await service.createCmsProject(
    ACTORS.delegateId,
    validProjectInput({ slug: 'proyecto-en-revision', status: 'draft' }),
    repository,
  );
  const pending = await service.transitionCmsProjectStatus(
    ACTORS.delegateId,
    draft.id,
    'pending_review',
    undefined,
    repository,
  );
  assert.equal(pending.status, 'pending_review');

  // Delegate cannot edit or transition while in pending_review
  await assert.rejects(
    () =>
      service.updateCmsProject(
        ACTORS.delegateId,
        draft.id,
        { title: 'Intento de edición' },
        repository,
      ),
    (err) => err instanceof CmsError && err.status === 403,
  );
  await assert.rejects(
    () =>
      service.transitionCmsProjectStatus(
        ACTORS.delegateId,
        draft.id,
        'published',
        undefined,
        repository,
      ),
    (err) => err instanceof CmsError && err.status === 403,
  );

  // Appears in review queue for directorId, NOT for directorAcd
  const queueForId = await reviewQueue.listPendingReviewItems(
    ACTORS.directorId,
    { entity_type: 'cms_projects' },
    reviewQueueRepository,
  );
  assert.equal(queueForId.data.length, 1);
  assert.equal(queueForId.data[0].entity_id, draft.id);

  const queueForAcd = await reviewQueue.listPendingReviewItems(
    ACTORS.directorAcd,
    { entity_type: 'cms_projects' },
    reviewQueueRepository,
  );
  assert.equal(queueForAcd.data.length, 0);

  // Rejecting without comment fails with 400
  await assert.rejects(
    () =>
      reviewQueue.decideReviewItem(
        ACTORS.directorId,
        'cms_projects',
        draft.id,
        'reject',
        undefined,
        { projectsRepository: repository },
      ),
    (err) => err instanceof CmsError && err.status === 400,
  );

  // Director rejects with comment -> returns to draft
  const rejected = await reviewQueue.decideReviewItem(
    ACTORS.directorId,
    'cms_projects',
    draft.id,
    'reject',
    'Agregar capturas reales del sistema.',
    { projectsRepository: repository },
  );
  assert.equal(rejected.data.status, 'draft');
  assert.equal(rejected.action, 'reject_to_draft');

  // Delegate resubmits -> Director approves in 1 click -> published
  await service.transitionCmsProjectStatus(
    ACTORS.delegateId,
    draft.id,
    'pending_review',
    undefined,
    repository,
  );
  const approved = await reviewQueue.decideReviewItem(
    ACTORS.directorId,
    'cms_projects',
    draft.id,
    'approve',
    undefined,
    { projectsRepository: repository },
  );
  assert.equal(approved.data.status, 'published');
  assert.equal(approved.action, 'approve_publish');
});

test('cms_public_projects view exposes only published projects ordered and filtered by area, with fallback when unconfigured', async (t) => {
  const { db, repository } = await createPgliteProjectsHarness(t);

  await service.createCmsProject(
    ACTORS.admin,
    validProjectInput({
      slug: 'pub-id-featured',
      title: 'ID Destacado',
      area_scope: 'ID',
      is_featured: true,
      display_order: 2,
      status: 'published',
    }),
    repository,
  );
  await service.createCmsProject(
    ACTORS.admin,
    validProjectInput({
      slug: 'pub-acd-regular',
      title: 'ACD Regular',
      area_scope: 'ACD',
      faculty_badge: 'ACD',
      is_featured: false,
      display_order: 1,
      status: 'published',
    }),
    repository,
  );
  await service.createCmsProject(
    ACTORS.admin,
    validProjectInput({
      slug: 'draft-hidden',
      title: 'Borrador Oculto',
      area_scope: 'ID',
      status: 'draft',
    }),
    repository,
  );
  await service.createCmsProject(
    ACTORS.admin,
    validProjectInput({
      slug: 'pending-hidden',
      title: 'Revisión Oculta',
      area_scope: 'ID',
      status: 'pending_review',
    }),
    repository,
  );
  await service.createCmsProject(
    ACTORS.admin,
    validProjectInput({
      slug: 'archived-hidden',
      title: 'Archivado Oculto',
      area_scope: 'ID',
      status: 'archived',
    }),
    repository,
  );

  // Query real Postgres view as anon
  await db.exec('SET ROLE anon;');
  const allPublic = await db.query('SELECT * FROM public.cms_public_projects');
  await db.exec('RESET ROLE;');

  assert.equal(allPublic.rows.length, 2);
  assert.equal(allPublic.rows[0].slug, 'pub-id-featured');
  assert.equal(allPublic.rows[1].slug, 'pub-acd-regular');

  const mapped = service.mapPublicProjectRowToFrontend(normalizePgRow(allPublic.rows[0]));
  assert.equal(mapped.area, 'id');
  assert.equal(mapped.faculty, 'ID');
  assert.equal(mapped.isFeatured, true);
  assert.equal(mapped.imagePosition, 'top');
  assert.deepEqual(mapped.techStack, ['Astro', 'TypeScript', 'Supabase']);
  assert.equal(mapped.repoUrl, 'https://github.com/ccunicode/unicore-analytics');

  // Public reader with custom client reading PGlite rows filtered by area
  const fakePublicClient = {
    from() {
      let areaFilter = null;
      const chain = {
        select() {
          return chain;
        },
        eq(col, val) {
          if (col === 'area_scope') areaFilter = val;
          return chain;
        },
        order() {
          return chain;
        },
        async then(resolve) {
          const rows = allPublic.rows
            .map(normalizePgRow)
            .filter((r) => (!areaFilter ? true : r.area_scope === areaFilter));
          resolve({ data: rows, error: null });
        },
      };
      return chain;
    },
  };

  const idOnly = await service.listPublicCmsProjects({ area: 'id', client: fakePublicClient });
  assert.equal(idOnly.length, 1);
  assert.equal(idOnly[0].slug, 'pub-id-featured');

  // Fallback when Supabase is unconfigured
  const prevUrl = process.env.PUBLIC_SUPABASE_URL;
  const prevAnon = process.env.PUBLIC_SUPABASE_ANON_KEY;
  delete process.env.PUBLIC_SUPABASE_URL;
  delete process.env.PUBLIC_SUPABASE_ANON_KEY;
  try {
    const fallbackResult = await service.listPublicCmsProjectsWithSource({ area: 'id' });
    assert.equal(fallbackResult.source, 'fallback');
    assert.ok(fallbackResult.projects.length > 0);
    assert.ok(fallbackResult.projects.every((p) => p.area === 'id'));
  } finally {
    if (prevUrl !== undefined) process.env.PUBLIC_SUPABASE_URL = prevUrl;
    if (prevAnon !== undefined) process.env.PUBLIC_SUPABASE_ANON_KEY = prevAnon;
  }
});

test('HTTP API handlers (/api/cms/projects/*) enforce auth, status codes and editorial transitions', async (t) => {
  const { repository } = await createPgliteProjectsHarness(t);

  // 401 without session
  const unauthRes = await indexRoute.handleGetCmsProjects(
    new Request('http://localhost/api/cms/projects'),
    {},
    repository,
  );
  assert.equal(unauthRes.status, 401);

  // 201 POST create
  const createRes = await indexRoute.handlePostCmsProject(
    new Request('http://localhost/api/cms/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validProjectInput({ slug: 'http-proj-1' })),
    }),
    { cmsActor: ACTORS.delegateId },
    repository,
  );
  assert.equal(createRes.status, 201);
  const createBody = await createRes.json();
  const projectId = createBody.data.id;
  assert.equal(createBody.data.slug, 'http-proj-1');
  assert.equal(createBody.data.status, 'draft');

  // 409 duplicate slug
  const dupRes = await indexRoute.handlePostCmsProject(
    new Request('http://localhost/api/cms/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validProjectInput({ slug: 'http-proj-1' })),
    }),
    { cmsActor: ACTORS.delegateId },
    repository,
  );
  assert.equal(dupRes.status, 409);

  // 200 GET list
  const listRes = await indexRoute.handleGetCmsProjects(
    new Request('http://localhost/api/cms/projects?search=http-proj-1'),
    { cmsActor: ACTORS.delegateId },
    repository,
  );
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.length, 1);

  // 200 PATCH detail
  const patchRes = await detailRoute.handlePatchCmsProject(
    new Request(`http://localhost/api/cms/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'HTTP Proj Updated' }),
    }),
    projectId,
    { cmsActor: ACTORS.delegateId },
    repository,
  );
  assert.equal(patchRes.status, 200);
  const patchBody = await patchRes.json();
  assert.equal(patchBody.data.title, 'HTTP Proj Updated');

  // 200 PATCH status -> published by delegate in own area
  const pubRes = await statusRoute.handlePatchCmsProjectStatus(
    new Request(`http://localhost/api/cms/projects/${projectId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'published' }),
    }),
    projectId,
    { cmsActor: ACTORS.delegateId },
    repository,
  );
  assert.equal(pubRes.status, 200);
  const pubBody = await pubRes.json();
  assert.equal(pubBody.data.status, 'published');

  // 403 DELETE by delegate
  const forbiddenDelRes = await detailRoute.handleDeleteCmsProject(
    new Request(`http://localhost/api/cms/projects/${projectId}`, { method: 'DELETE' }),
    projectId,
    { cmsActor: ACTORS.delegateId },
    repository,
  );
  assert.equal(forbiddenDelRes.status, 403);

  // 200 DELETE by admin
  const adminDelRes = await detailRoute.handleDeleteCmsProject(
    new Request(`http://localhost/api/cms/projects/${projectId}`, { method: 'DELETE' }),
    projectId,
    { cmsActor: ACTORS.admin },
    repository,
  );
  assert.equal(adminDelRes.status, 200);

  // 404 after delete
  const notFoundRes = await detailRoute.handleGetCmsProjectById(
    new Request(`http://localhost/api/cms/projects/${projectId}`),
    projectId,
    { cmsActor: ACTORS.admin },
    repository,
  );
  assert.equal(notFoundRes.status, 404);
});

test('submitCmsProjectForm preserves persisted ID on retry and transitions published -> draft', async () => {
  const calls = [];
  let statusFailOnce = true;
  let currentServerStatus = 'draft';

  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    if (url === '/api/cms/projects' && init.method === 'POST') {
      currentServerStatus = 'draft';
      return new Response(
        JSON.stringify({
          data: { id: 'proj-uuid-1', status: currentServerStatus, area_scope: 'ID', title: 'Test' },
        }),
        { status: 201 },
      );
    }
    if (url === '/api/cms/projects/proj-uuid-1' && init.method === 'PATCH') {
      return new Response(
        JSON.stringify({
          data: { id: 'proj-uuid-1', status: currentServerStatus, area_scope: 'ID', title: 'Test' },
        }),
        { status: 200 },
      );
    }
    if (url === '/api/cms/projects/proj-uuid-1/status' && init.method === 'PATCH') {
      if (statusFailOnce) {
        statusFailOnce = false;
        return new Response(JSON.stringify({ error: { message: 'Temporary error' } }), {
          status: 500,
        });
      }
      const parsed = JSON.parse(init.body);
      currentServerStatus = parsed.status;
      return new Response(
        JSON.stringify({
          data: { id: 'proj-uuid-1', status: currentServerStatus, area_scope: 'ID', title: 'Test' },
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected fetch: ${init.method} ${url}`);
  };

  const formValues = {
    title: 'Proyecto Retry',
    slug: 'proyecto-retry',
    description: 'Desc',
    longDescription: 'Long desc',
    projectStatus: 'Active',
    facultyBadge: 'ID',
    areaScope: 'ID',
    category: 'Web',
    isFeatured: false,
    displayOrder: '0',
    thumbnailUrl: 'https://cdn.ccunicode.org/p.webp',
    imagePosition: 'center',
    screenshots: [],
    team: [],
    techStackText: 'Astro, TypeScript',
    externalUrl: '',
    repoUrl: '',
  };

  let trackedId = '';
  await assert.rejects(() =>
    projectsAdminScript.submitCmsProjectForm({
      values: formValues,
      targetAction: 'published',
      fetchImpl: mockFetch,
      onProjectPersisted: ({ project }) => {
        trackedId = project.id;
      },
    }),
  );
  assert.equal(trackedId, 'proj-uuid-1');

  // Retry uses PATCH on same ID (never second POST)
  const retryResult = await projectsAdminScript.submitCmsProjectForm({
    values: formValues,
    targetAction: 'published',
    currentProjectId: trackedId,
    fetchImpl: mockFetch,
  });
  assert.equal(retryResult.project.status, 'published');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
  assert.equal(
    calls.filter((c) => c.url === '/api/cms/projects/proj-uuid-1' && c.method === 'PATCH').length,
    1,
  );

  // Saving a published project as draft explicitly transitions published -> draft
  const draftResult = await projectsAdminScript.submitCmsProjectForm({
    values: formValues,
    targetAction: 'draft',
    currentProjectId: trackedId,
    fetchImpl: mockFetch,
  });
  assert.equal(draftResult.project.status, 'draft');
});
