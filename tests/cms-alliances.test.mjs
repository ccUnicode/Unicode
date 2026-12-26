import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false },
});
after(() => server.close());

const validation = await server.ssrLoadModule('/src/lib/cms/alliances-validation.ts');
const service = await server.ssrLoadModule('/src/lib/cms/alliances-service.ts');
const auth = await server.ssrLoadModule('/src/lib/cms/auth.ts');
const middleware = await server.ssrLoadModule('/src/lib/cms/middleware.ts');
const fallback = await server.ssrLoadModule('/src/lib/cms/fallback.ts');
const { CmsError } = await server.ssrLoadModule('/src/lib/cms/errors.ts');
const indexRoute = await server.ssrLoadModule('/src/pages/api/cms/alliances/index.ts');
const detailRoute = await server.ssrLoadModule('/src/pages/api/cms/alliances/[id].ts');
const statusRoute = await server.ssrLoadModule('/src/pages/api/cms/alliances/[id]/status.ts');
const uploadRoute = await server.ssrLoadModule('/src/pages/api/cms/media/upload.ts');

const cmsCoreSql = await readFile(
  new URL('../supabase/migrations/20261122_cms_core.sql', import.meta.url),
  'utf8',
);
const cmsAlliancesRpcSql = await readFile(
  new URL('../supabase/migrations/20261126_cms_alliances_rpc.sql', import.meta.url),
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
  directorRrpp: {
    userId: '20000000-0000-4000-8000-000000000003',
    email: 'director.rrpp@ccunicode.org',
    role: 'director',
    area_scope: 'RRPP',
    is_active: true,
  },
  delegateRrpp: {
    userId: '20000000-0000-4000-8000-000000000004',
    email: 'delegado.rrpp@ccunicode.org',
    role: 'delegate',
    area_scope: 'RRPP',
    is_active: true,
  },
  directorId: {
    userId: '20000000-0000-4000-8000-000000000005',
    email: 'director.id@ccunicode.org',
    role: 'director',
    area_scope: 'ID',
    is_active: true,
  },
  delegateGth: {
    userId: '20000000-0000-4000-8000-000000000006',
    email: 'delegado.gth@ccunicode.org',
    role: 'delegate',
    area_scope: 'GTH',
    is_active: true,
  },
};

function actorToLocals(actor) {
  const mapped = auth.mapDbRoleToAppRole(actor.role);
  return {
    user: {
      id: actor.userId,
      email: actor.email,
      role: mapped.role,
      dbRole: actor.role,
      areaScope: actor.area_scope,
      canPublish: mapped.canPublish,
    },
  };
}

function translatePgError(err, fallbackMsg) {
  const msg = err?.message || '';
  if (msg.startsWith('not_found:')) {
    return new CmsError('not_found', msg.slice('not_found:'.length).trim(), 404);
  }
  if (msg.startsWith('forbidden:')) {
    return new CmsError('forbidden', msg.slice('forbidden:'.length).trim(), 403);
  }
  if (msg.startsWith('invalid_transition:')) {
    return new CmsError('invalid_transition', msg.slice('invalid_transition:'.length).trim(), 400);
  }
  if (msg.startsWith('status_conflict:')) {
    return new CmsError('status_conflict', msg.slice('status_conflict:'.length).trim(), 409);
  }
  if (err?.code === '23505') {
    return new CmsError('duplicate_slug', 'Slug duplicado en cms_alliances.', 409);
  }
  if (err?.code === '23514') {
    return new CmsError('validation_error', 'Restricción CHECK incumplida.', 400);
  }
  return new CmsError('database_error', fallbackMsg, 500);
}

async function createAlliancesTestFixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;

  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
  `);
  await db.exec(cmsCoreSql);
  await db.exec(cmsAlliancesRpcSql);

  for (const actor of Object.values(ACTORS)) {
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [
      actor.userId,
      actor.email,
    ]);
    await db.query(
      `INSERT INTO public.cms_user_permissions (user_id, email, role, area_scope, is_active)
       VALUES ($1, $2, $3, $4, $5)`,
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
      if (filters.is_active !== undefined) {
        values.push(filters.is_active);
        conditions.push(`is_active = $${values.length}`);
      }
      if (filters.search) {
        values.push(`%${filters.search}%`);
        conditions.push(`(name ILIKE $${values.length} OR slug ILIKE $${values.length})`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const countRes = await db.query(
        `SELECT count(*)::int AS total FROM public.cms_alliances ${whereClause}`,
        values,
      );
      const offset = (filters.page - 1) * filters.pageSize;
      const rowsRes = await db.query(
        `SELECT * FROM public.cms_alliances ${whereClause}
         ORDER BY display_order ASC, name ASC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, filters.pageSize, offset],
      );

      return {
        rows: rowsRes.rows.map((r) => service.normalizeCmsAllianceRow(r)),
        total: countRes.rows[0].total,
      };
    },

    async getById(id) {
      const res = await db.query('SELECT * FROM public.cms_alliances WHERE id = $1', [id]);
      return res.rows[0] ? service.normalizeCmsAllianceRow(res.rows[0]) : null;
    },

    async create(payload, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_alliance_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
          [JSON.stringify(payload), audit.actorId, audit.actorEmail, audit.actorRole],
        );
        return service.normalizeCmsAllianceRow(res.rows[0].data);
      } catch (err) {
        throw translatePgError(err, 'Error al crear alianza.');
      }
    },

    async update(id, expectedStatus, patch, audit) {
      try {
        const res = await db.query(
          `SELECT public.cms_alliance_update(
             $1::uuid,
             $2::public.cms_content_status,
             $3::jsonb,
             $4::uuid,
             $5::text,
             $6::text[]
           ) AS data`,
          [
            id,
            expectedStatus,
            JSON.stringify(patch),
            audit.actorId,
            audit.actorEmail,
            Object.keys(patch),
          ],
        );
        return service.normalizeCmsAllianceRow(res.rows[0].data);
      } catch (err) {
        throw translatePgError(err, 'Error al actualizar alianza.');
      }
    },

    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      try {
        const res = await db.query(
          `SELECT public.cms_alliance_transition_status(
             $1::uuid,
             $2::public.cms_content_status,
             $3::public.cms_content_status,
             $4::text,
             $5::uuid,
             $6::text,
             $7::text,
             $8::text
           ) AS data`,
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
        return service.normalizeCmsAllianceRow(res.rows[0].data);
      } catch (err) {
        throw translatePgError(err, 'Error al cambiar estado de alianza.');
      }
    },

    async delete(id, audit) {
      try {
        const res = await db.query(
          'SELECT public.cms_alliance_delete($1::uuid, $2::uuid, $3::text) AS data',
          [id, audit.actorId, audit.actorEmail],
        );
        return res.rows[0].data;
      } catch (err) {
        throw translatePgError(err, 'Error al eliminar alianza.');
      }
    },
  };

  const publicRepository = {
    async listPublic() {
      const res = await db.query('SELECT * FROM public.cms_public_alliances');
      return res.rows.map((r) => service.normalizeCmsPublicAllianceRow(r));
    },
  };

  return { db, repository, publicRepository };
}

test('CMS-23: validaciones de calibración visual (logo_scale, logo_brightness), slug y rutas protegidas', () => {
  assert.equal(middleware.isProtectedCmsViewPath('/admin/alliances'), true);
  assert.equal(middleware.isProtectedCmsViewPath('/admin/alliances/edit'), true);
  assert.equal(auth.resolveSafeCmsRedirect('/admin/alliances'), '/admin/alliances');

  const valid = validation.validateCreateAllianceInput({
    name: 'Asociación Científica CiberSec UNI',
    logo_url: 'https://proj.supabase.co/storage/v1/object/public/alliances-logos/rrpp/cibersec.webp',
    website_url: 'https://cibersec.uni.edu.pe',
    logo_scale: '1.8',
    logo_brightness: 250,
    display_order: 2,
    is_active: true,
    status: 'published',
  });

  assert.equal(valid.slug, 'asociacion-cientifica-cibersec-uni');
  assert.equal(valid.logo_scale, 1.8);
  assert.equal(valid.logo_brightness, 250);
  assert.equal(valid.display_order, 2);

  assert.throws(
    () =>
      validation.validateCreateAllianceInput({
        name: 'Escala Fuera de Rango',
        logo_url: '/alliance-logos/cibersec-uni.png',
        logo_scale: 3.6,
      }),
    (err) => err instanceof CmsError && err.code === 'validation_error',
  );

  assert.throws(
    () =>
      validation.validateCreateAllianceInput({
        name: 'Brillo Fuera de Rango',
        logo_url: '/alliance-logos/cibersec-uni.png',
        logo_brightness: 40,
      }),
    (err) => err instanceof CmsError && err.code === 'validation_error',
  );

  assert.throws(
    () =>
      validation.validateCreateAllianceInput({
        name: 'URL Peligrosa',
        logo_url: 'javascript:alert(1)',
      }),
    (err) => err instanceof CmsError && err.code === 'validation_error',
  );

  assert.throws(
    () => validation.validateUpdateAllianceInput({ status: 'published' }),
    (err) => err instanceof CmsError && err.code === 'validation_error',
  );
});

test('CMS-23: permisos RBAC (Admin, DCC, Director y Delegado RRPP), flujo editorial, auditoría y cms_public_alliances', async (t) => {
  const { db, repository, publicRepository } = await createAlliancesTestFixture(t);

  // 1. Áreas ajenas (Director ID, Delegado GTH) bloqueadas con 403
  await assert.rejects(
    () =>
      service.createCmsAlliance(
        ACTORS.directorId,
        {
          name: 'Intento Área ID',
          logo_url: '/alliance-logos/iahe-uni.jpeg',
        },
        repository,
      ),
    (err) => err instanceof CmsError && err.status === 403,
  );

  await assert.rejects(
    () => service.listCmsAlliances(ACTORS.delegateGth, {}, repository),
    (err) => err instanceof CmsError && err.status === 403,
  );

  // 2. Delegado RRPP publica directamente en su área y calibra logo_scale / logo_brightness
  const publishedByDelegate = await service.createCmsAlliance(
    ACTORS.delegateRrpp,
    {
      name: 'Lead UTP',
      slug: 'lead-utp',
      logo_url: '/alliance-logos/lead-utp.jpg',
      website_url: 'https://utp.edu.pe',
      logo_scale: 2.8,
      logo_brightness: 250,
      display_order: 2,
      is_active: true,
      status: 'published',
    },
    repository,
  );

  assert.equal(publishedByDelegate.status, 'published');
  assert.equal(publishedByDelegate.logo_scale, 2.8);
  assert.equal(publishedByDelegate.logo_brightness, 250);
  assert.ok(publishedByDelegate.published_at);

  // 3. Delegado RRPP envía opcionalmente una segunda alianza a pending_review
  const pendingByDelegate = await service.createCmsAlliance(
    ACTORS.delegateRrpp,
    {
      name: 'Data Science Research Peru',
      logo_url: '/alliance-logos/data-science-research-peru.png',
      logo_scale: 0.85,
      logo_brightness: 200,
      display_order: 1,
      status: 'pending_review',
    },
    repository,
  );

  assert.equal(pendingByDelegate.status, 'pending_review');

  // Delegado RRPP no puede auto-aprobar cuando ya está en pending_review
  await assert.rejects(
    () =>
      service.transitionCmsAllianceStatus(
        ACTORS.delegateRrpp,
        pendingByDelegate.id,
        'published',
        undefined,
        repository,
      ),
    (err) => err instanceof CmsError && err.status === 403,
  );

  // Director RRPP devuelve a borrador con comentario obligatorio
  const rejectedToDraft = await service.transitionCmsAllianceStatus(
    ACTORS.directorRrpp,
    pendingByDelegate.id,
    'draft',
    'Ajustar escala visual a 0.90 antes de publicar.',
    repository,
  );
  assert.equal(rejectedToDraft.status, 'draft');

  // Delegado RRPP corrige escala y Director RRPP (o DCC) publica
  await service.updateCmsAlliance(
    ACTORS.delegateRrpp,
    pendingByDelegate.id,
    { logo_scale: 0.9 },
    repository,
  );
  const approvedByDirector = await service.transitionCmsAllianceStatus(
    ACTORS.directorRrpp,
    pendingByDelegate.id,
    'published',
    'Escala validada para el marquee.',
    repository,
  );
  assert.equal(approvedByDirector.status, 'published');
  assert.equal(approvedByDirector.logo_scale, 0.9);

  // 4. DCC crea una alianza inactiva (is_active = false): NO debe salir en cms_public_alliances
  await service.createCmsAlliance(
    ACTORS.dcc,
    {
      name: 'Convenio Pausado',
      logo_url: '/alliance-logos/innova-unmsm.jpeg',
      display_order: 0,
      is_active: false,
      status: 'published',
    },
    repository,
  );

  // 5. Verificar vista pública `cms_public_alliances`: solo activas y publicadas, ordenadas por display_order ASC
  const publicAlliances = await service.getPublicAlliances({
    repository: publicRepository,
    fallbackOnError: false,
  });

  assert.equal(publicAlliances.length, 2);
  assert.deepEqual(
    publicAlliances.map((a) => ({
      slug: a.slug,
      scale: a.logo_scale,
      brightness: a.logo_brightness,
      order: a.display_order,
    })),
    [
      { slug: 'data-science-research-peru', scale: 0.9, brightness: 200, order: 1 },
      { slug: 'lead-utp', scale: 2.8, brightness: 250, order: 2 },
    ],
  );

  // 6. Verificar trazabilidad completa en `public.cms_audit_logs`
  const auditRes = await db.query(
    `SELECT action, area_scope, actor_email, metadata
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_alliances' AND entity_id = $1
     ORDER BY created_at ASC`,
    [pendingByDelegate.id],
  );
  assert.deepEqual(
    auditRes.rows.map((r) => r.action),
    ['create', 'reject_to_draft', 'update', 'approve_publish'],
  );
  assert.ok(auditRes.rows.every((r) => r.area_scope === 'RRPP'));
  assert.equal(
    auditRes.rows[1].metadata.review_comment,
    'Ajustar escala visual a 0.90 antes de publicar.',
  );

  // 7. Eliminación física: bloqueada para DCC / Director RRPP, permitida solo a Admin global
  await assert.rejects(
    () => service.deleteCmsAlliance(ACTORS.dcc, publishedByDelegate.id, repository),
    (err) => err instanceof CmsError && err.status === 403,
  );
  await assert.rejects(
    () => service.deleteCmsAlliance(ACTORS.directorRrpp, publishedByDelegate.id, repository),
    (err) => err instanceof CmsError && err.status === 403,
  );

  const deleted = await service.deleteCmsAlliance(
    ACTORS.admin,
    publishedByDelegate.id,
    repository,
  );
  assert.deepEqual(deleted, { deleted: true, id: publishedByDelegate.id });
});

test('CMS-23: endpoints HTTP /api/cms/alliances/*, subida a alliances-logos y fallback resiliente del Home', async (t) => {
  const { repository } = await createAlliancesTestFixture(t);

  // 1. POST /api/cms/alliances
  const createReq = new Request('http://localhost:4321/api/cms/alliances', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Cibersec UNI',
      logo_url: '/alliance-logos/cibersec-uni.png',
      logo_scale: 1.8,
      logo_brightness: 200,
      display_order: 1,
      status: 'draft',
    }),
  });
  const createRes = await indexRoute.handlePostCmsAlliance(
    createReq,
    actorToLocals(ACTORS.delegateRrpp),
    repository,
  );
  assert.equal(createRes.status, 201);
  const createdJson = await createRes.json();
  assert.equal(createdJson.data.slug, 'cibersec-uni');

  // 2. PATCH /api/cms/alliances/:id (orden y vigencia)
  const patchReq = new Request(`http://localhost:4321/api/cms/alliances/${createdJson.data.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ display_order: 3, logo_brightness: 220 }),
  });
  const patchRes = await detailRoute.handlePatchCmsAlliance(
    patchReq,
    createdJson.data.id,
    actorToLocals(ACTORS.delegateRrpp),
    repository,
  );
  assert.equal(patchRes.status, 200);
  const patchedJson = await patchRes.json();
  assert.equal(patchedJson.data.display_order, 3);
  assert.equal(patchedJson.data.logo_brightness, 220);

  // 3. PATCH /api/cms/alliances/:id/status (publicar)
  const statusReq = new Request(
    `http://localhost:4321/api/cms/alliances/${createdJson.data.id}/status`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'published' }),
    },
  );
  const statusRes = await statusRoute.handlePatchCmsAllianceStatus(
    statusReq,
    createdJson.data.id,
    actorToLocals(ACTORS.delegateRrpp),
    repository,
  );
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.data.status, 'published');

  // 4. GET /api/cms/alliances?status=published
  const listReq = new Request('http://localhost:4321/api/cms/alliances?status=published');
  const listRes = await indexRoute.handleGetCmsAlliances(
    listReq,
    actorToLocals(ACTORS.directorRrpp),
    repository,
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.data.length, 1);

  // 5. Subida multimedia al bucket `alliances-logos` (PNG válido por magic bytes)
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
  let uploadedBucket = null;
  let uploadedPath = null;
  const mockStorageClient = {
    storage: {
      from(bucket) {
        uploadedBucket = bucket;
        return {
          async upload(path) {
            uploadedPath = path;
            return { data: { path }, error: null };
          },
          getPublicUrl(path) {
            return {
              data: {
                publicUrl: `https://mock.supabase.co/storage/v1/object/public/${bucket}/${path}`,
              },
            };
          },
        };
      },
    },
  };

  const uploadForm = new FormData();
  uploadForm.append('file', new Blob([pngBytes], { type: 'image/png' }), 'logo-aliado.png');
  uploadForm.append('bucket', 'alliances-logos');
  uploadForm.append('area', 'RRPP');

  const uploadReq = new Request('http://localhost:4321/api/cms/media/upload', {
    method: 'POST',
    body: uploadForm,
  });
  const uploadRes = await uploadRoute.handlePostCmsMediaUpload(
    uploadReq,
    actorToLocals(ACTORS.delegateRrpp),
    { storageClient: mockStorageClient },
  );
  assert.equal(uploadRes.status, 201);
  assert.equal(uploadedBucket, 'alliances-logos');
  assert.ok(uploadedPath.startsWith('RRPP/'));

  // 6. Fallback de Home cuando falla la consulta pública
  const brokenPublicRepo = {
    async listPublic() {
      throw new Error('Supabase offline');
    },
  };
  const fallbackRows = await service.getPublicAlliances({ repository: brokenPublicRepo });
  assert.equal(fallbackRows.length, fallback.getAlliancesFallback().length);
  assert.ok(fallbackRows.some((item) => item.slug === 'lead-utp' && item.logo_scale === 2.8));
});
