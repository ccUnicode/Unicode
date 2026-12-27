import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const cmsMigrationSql = await readFile(
  new URL('../supabase/migrations/20261122_cms_core.sql', import.meta.url),
  'utf8',
);
const cmsStorageBucketsSql = await readFile(
  new URL('../supabase/migrations/20261126_cms_storage_buckets.sql', import.meta.url),
  'utf8',
);

const USERS = {
  admin: {
    id: '30000000-0000-4000-8000-000000000001',
    email: 'admin.db@ccunicode.org',
    role: 'admin',
    area: 'ALL',
  },
  dcc: {
    id: '30000000-0000-4000-8000-000000000002',
    email: 'dcc.db@ccunicode.org',
    role: 'dcc',
    area: 'ALL',
  },
  directorId: {
    id: '30000000-0000-4000-8000-000000000003',
    email: 'director.id.db@ccunicode.org',
    role: 'director',
    area: 'ID',
  },
  delegateId: {
    id: '30000000-0000-4000-8000-000000000004',
    email: 'delegado.id.db@ccunicode.org',
    role: 'delegate',
    area: 'ID',
  },
};

async function createCmsDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
  `);
  await db.exec(cmsMigrationSql);
  await db.exec(cmsStorageBucketsSql);

  for (const user of Object.values(USERS)) {
    await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [user.id, user.email]);
    await db.query(
      'INSERT INTO public.cms_user_permissions (user_id, email, role, area_scope, is_active) VALUES ($1, $2, $3, $4, true)',
      [user.id, user.email, user.role, user.area],
    );
  }

  return db;
}

async function asAuthenticated(db, userId) {
  await db.exec(
    `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`,
  );
}

async function resetSession(db) {
  await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);");
}

test('cms_audit_logs binds actor identity to active session and records event history alongside operations', async (t) => {
  const db = await createCmsDb(t);

  // 1. Escrituras directas en cms_events registran automáticamente el actor real de la sesión
  await asAuthenticated(db, USERS.delegateId.id);
  const created = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('evento-sesion-real', 'Evento Sesión Real', 'Descripción', now(), 'FIIS', 'Workshop', 'ID', '/img.webp', 'draft')
     RETURNING id`,
  );
  const eventId = created.rows[0].id;

  await db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [eventId]);

  // 2. No se permite suplantar actor_id ni actor_email en cms_audit_logs
  const fakeProjectId = '40000000-0000-4000-8000-000000000001';
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_audit_logs
          (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
         VALUES ('cms_projects', $1, 'create', NULL, 'draft', $2, $3, 'ID', '{}'::jsonb)`,
        [fakeProjectId, USERS.admin.id, USERS.admin.email],
      ),
    /row-level security/,
  );

  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_audit_logs
          (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
         VALUES ('cms_projects', $1, 'create', NULL, 'draft', $2, $3, 'ID', '{}'::jsonb)`,
        [fakeProjectId, USERS.delegateId.id, 'suplantado@ccunicode.org'],
      ),
    /row-level security/,
  );

  // 3. No se permiten inserciones manuales en cms_audit_logs para cms_events (incluso con identidad propia)
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_audit_logs
          (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
         VALUES ('cms_events', $1, 'submit_review', 'draft', 'pending_review', $2, $3, 'ID', '{}'::jsonb)`,
        [eventId, USERS.delegateId.id, USERS.delegateId.email],
      ),
    /row-level security/,
  );

  // 4. Inserción directa para otra entidad sí pasa únicamente con el actor real de la sesión y su área
  await db.query(
    `INSERT INTO public.cms_audit_logs
      (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
     VALUES ('cms_projects', $1, 'create', NULL, 'draft', $2, $3, 'ID', '{}'::jsonb)`,
    [fakeProjectId, USERS.delegateId.id, USERS.delegateId.email],
  );
  await resetSession(db);

  // 5. Eliminación directa por admin también registra auditoría junto a la operación
  await asAuthenticated(db, USERS.admin.id);
  await db.query('DELETE FROM public.cms_events WHERE id = $1', [eventId]);
  await resetSession(db);

  const eventAudit = await db.query(
    `SELECT action, from_status, to_status, actor_id, actor_email, metadata->>'operation' AS operation
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_events' AND entity_id = $1
     ORDER BY created_at ASC, id ASC`,
    [eventId],
  );
  assert.deepEqual(eventAudit.rows, [
    {
      action: 'create',
      from_status: null,
      to_status: 'draft',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
      operation: null,
    },
    {
      action: 'submit_review',
      from_status: 'draft',
      to_status: 'pending_review',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
      operation: null,
    },
    {
      action: 'archive',
      from_status: 'pending_review',
      to_status: null,
      actor_id: USERS.admin.id,
      actor_email: USERS.admin.email,
      operation: 'hard_delete',
    },
  ]);
});

test('cms_events enforces editorial transition matrix at database level and rejects invalid jumps', async (t) => {
  const db = await createCmsDb(t);

  await asAuthenticated(db, USERS.directorId.id);
  const created = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('evento-matriz-bd', 'Evento Matriz BD', 'Descripción', now(), 'FIIS', 'Charla', 'ID', '/img.webp', 'published')
     RETURNING id`,
  );
  const eventId = created.rows[0].id;

  // Saltos inválidos: published -> pending_review y archived -> pending_review deben fallar en BD
  await assert.rejects(
    () => db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [eventId]),
    /invalid_transition/,
  );

  await db.query("UPDATE public.cms_events SET status = 'archived' WHERE id = $1", [eventId]);
  await assert.rejects(
    () => db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [eventId]),
    /invalid_transition/,
  );

  // Saltos válidos: archived -> draft -> published
  await db.query("UPDATE public.cms_events SET status = 'draft' WHERE id = $1", [eventId]);
  await db.query("UPDATE public.cms_events SET status = 'published' WHERE id = $1", [eventId]);
  await resetSession(db);

  // También se valida para DCC/Admin (ámbito ALL)
  await asAuthenticated(db, USERS.dcc.id);
  await assert.rejects(
    () => db.query("UPDATE public.cms_events SET status = 'pending_review' WHERE id = $1", [eventId]),
    /invalid_transition/,
  );
  await resetSession(db);

  const finalRow = await db.query('SELECT status FROM public.cms_events WHERE id = $1', [eventId]);
  assert.equal(finalRow.rows[0].status, 'published');
});

test('event RPCs derive actor_email from cms_user_permissions and validate transition action consistency', async (t) => {
  const db = await createCmsDb(t);

  const payload = JSON.stringify({
    slug: 'rpc-identidad-real',
    title: 'RPC Identidad Real',
    description: 'Descripción',
    event_date: '2026-12-20T18:00:00Z',
    location: 'FIIS',
    category: 'Workshop',
    area_scope: 'ID',
    thumbnail_url: '/img.webp',
    status: 'draft',
  });

  // 1. Correo que no coincide con v_actor.email debe ser rechazado
  await assert.rejects(
    () =>
      db.query(
        'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text)',
        [payload, USERS.delegateId.id, USERS.admin.email, 'delegate'],
      ),
    /forbidden:/,
  );

  // 2. Creación válida persiste v_actor.email y v_actor.role reales
  const created = await db.query(
    'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
    [payload, USERS.delegateId.id, USERS.delegateId.email, 'admin'],
  );
  const eventId = created.rows[0].data.id;

  // 3. p_action inconsistente con la transición (draft -> pending_review con approve_publish) falla
  await assert.rejects(
    () =>
      db.query(
        "SELECT public.cms_event_transition_status($1::uuid, 'draft', 'pending_review', 'approve_publish', $2::uuid, $3::text, 'delegate')",
        [eventId, USERS.delegateId.id, USERS.delegateId.email],
      ),
    /invalid_transition:/,
  );

  // 4. Transición válida con correo inconsistente también falla
  await assert.rejects(
    () =>
      db.query(
        "SELECT public.cms_event_transition_status($1::uuid, 'draft', 'pending_review', 'submit_review', $2::uuid, $3::text, 'delegate')",
        [eventId, USERS.delegateId.id, 'otro@ccunicode.org'],
      ),
    /forbidden:/,
  );

  // 5. Transición válida registra actor_email y role desde v_actor
  await db.query(
    "SELECT public.cms_event_transition_status($1::uuid, 'draft', 'pending_review', 'submit_review', $2::uuid, $3::text, 'admin')",
    [eventId, USERS.delegateId.id, USERS.delegateId.email],
  );

  const logs = await db.query(
    `SELECT action, actor_email, metadata->>'role' AS role
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_events' AND entity_id = $1
     ORDER BY created_at ASC, id ASC`,
    [eventId],
  );
  assert.deepEqual(logs.rows, [
    { action: 'create', actor_email: USERS.delegateId.email, role: 'delegate' },
    { action: 'submit_review', actor_email: USERS.delegateId.email, role: 'delegate' },
  ]);
});

test('direct same-status event updates are audited once with real session actor and RPC update does not duplicate', async (t) => {
  const db = await createCmsDb(t);

  await asAuthenticated(db, USERS.delegateId.id);
  const created = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('evento-edicion-directa', 'Título Inicial', 'Descripción', now(), 'FIIS', 'Workshop', 'ID', '/img.webp', 'draft')
     RETURNING id`,
  );
  const eventId = created.rows[0].id;

  // Edición directa conservando el mismo estado ('draft')
  await db.query(
    "UPDATE public.cms_events SET title = 'Título Editado Directo' WHERE id = $1",
    [eventId],
  );
  await resetSession(db);

  // Actualización mediante RPC en el mismo estado ('draft') no debe duplicar la fila 'update'
  await db.query(
    "SELECT public.cms_event_update($1::uuid, 'draft', $2::jsonb, $3::uuid, $4::text, ARRAY['title']::text[])",
    [
      eventId,
      JSON.stringify({ title: 'Título Editado RPC' }),
      USERS.delegateId.id,
      USERS.delegateId.email,
    ],
  );

  const logs = await db.query(
    `SELECT action, from_status, to_status, actor_id, actor_email, metadata->>'title' AS title, metadata->>'source' AS source
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_events' AND entity_id = $1 AND action = 'update'
     ORDER BY created_at ASC, id ASC`,
    [eventId],
  );
  assert.deepEqual(logs.rows, [
    {
      action: 'update',
      from_status: 'draft',
      to_status: 'draft',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
      title: 'Título Editado Directo',
      source: 'direct_table_write',
    },
    {
      action: 'update',
      from_status: 'draft',
      to_status: 'draft',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
      title: 'Título Editado RPC',
      source: null,
    },
  ]);
});

test('delegate can publish and update directly within own area_scope, remains blocked in other areas and on DELETE, and logs publisher in cms_audit_logs', async (t) => {
  const db = await createCmsDb(t);

  const delegateRrpp = {
    id: '30000000-0000-4000-8000-000000000005',
    email: 'delegado.rrpp.db@ccunicode.org',
  };
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [
    delegateRrpp.id,
    delegateRrpp.email,
  ]);
  await db.query(
    "INSERT INTO public.cms_user_permissions (user_id, email, role, area_scope, is_active) VALUES ($1, $2, 'delegate', 'RRPP', true)",
    [delegateRrpp.id, delegateRrpp.email],
  );

  // Admin seeds an event in ACD to test cross-area UPDATE protection
  await asAuthenticated(db, USERS.admin.id);
  const acdEvent = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('evento-acd-protegido', 'Evento ACD Original', 'Descripción', now(), 'FIIS', 'Charla', 'ACD', '/img.webp', 'draft')
     RETURNING id`,
  );
  const acdEventId = acdEvent.rows[0].id;
  await resetSession(db);

  // 1. Delegado ID publica y actualiza directamente en cms_events dentro de ID
  await asAuthenticated(db, USERS.delegateId.id);
  const createdId = await db.query(
    `INSERT INTO public.cms_events
      (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
     VALUES ('evento-delegado-id-pub', 'Evento Delegado ID', 'Descripción', now(), 'FIIS', 'Workshop', 'ID', '/img.webp', 'published')
     RETURNING id, status, published_at`,
  );
  assert.equal(createdId.rows[0].status, 'published');
  assert.ok(createdId.rows[0].published_at);
  const idEventId = createdId.rows[0].id;

  await db.query(
    "UPDATE public.cms_events SET title = 'Evento Delegado ID Editado' WHERE id = $1",
    [idEventId],
  );
  await db.query("UPDATE public.cms_events SET status = 'archived' WHERE id = $1", [idEventId]);
  await db.query("UPDATE public.cms_events SET status = 'published' WHERE id = $1", [idEventId]);

  // 2. Delegado ID sigue bloqueado para insertar/actualizar en ACD y para DELETE en ID
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_events
          (slug, title, description, event_date, location, category, area_scope, thumbnail_url, status)
         VALUES ('evento-delegado-acd-bloqueado', 'Evento Bloqueado', 'Descripción', now(), 'FIIS', 'Workshop', 'ACD', '/img.webp', 'published')`,
      ),
    /row-level security/,
  );

  const crossAreaUpdate = await db.query(
    "UPDATE public.cms_events SET title = 'Intento Cruce Area' WHERE id = $1 RETURNING id",
    [acdEventId],
  );
  assert.equal(crossAreaUpdate.rows.length, 0);

  const deleteAttempt = await db.query(
    'DELETE FROM public.cms_events WHERE id = $1 RETURNING id',
    [idEventId],
  );
  assert.equal(deleteAttempt.rows.length, 0);

  // 3. Delegado ID puede publicar y actualizar en cms_projects (ID) y cms_board_members (ID, director/lead)
  const projectId = await db.query(
    `INSERT INTO public.cms_projects
      (slug, title, description, long_description, area_scope, faculty_badge, category, thumbnail_url, status)
     VALUES ('proyecto-delegado-id', 'Proyecto ID', 'Resumen', 'Detalle', 'ID', 'FIIS', 'Web', '/p.webp', 'published')
     RETURNING id, status`,
  );
  assert.equal(projectId.rows[0].status, 'published');
  await db.query("UPDATE public.cms_projects SET status = 'archived' WHERE id = $1", [
    projectId.rows[0].id,
  ]);
  await db.query("UPDATE public.cms_projects SET status = 'published' WHERE id = $1", [
    projectId.rows[0].id,
  ]);
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_projects
          (slug, title, description, long_description, area_scope, faculty_badge, category, thumbnail_url, status)
         VALUES ('proyecto-acd-bloqueado', 'Proyecto ACD', 'Resumen', 'Detalle', 'ACD', 'FIIS', 'Web', '/p.webp', 'published')`,
      ),
    /row-level security/,
  );

  const leadMember = await db.query(
    `INSERT INTO public.cms_board_members
      (full_name, role_title, member_type, area_scope, photo_url, status)
     VALUES ('Lead ID', 'Encargado ID', 'lead', 'ID', '/m.webp', 'published')
     RETURNING id, status`,
  );
  assert.equal(leadMember.rows[0].status, 'published');
  await db.query("UPDATE public.cms_board_members SET status = 'draft' WHERE id = $1", [
    leadMember.rows[0].id,
  ]);
  await db.query("UPDATE public.cms_board_members SET status = 'published' WHERE id = $1", [
    leadMember.rows[0].id,
  ]);
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_board_members
          (full_name, role_title, member_type, area_scope, photo_url, status)
         VALUES ('Lead ACD', 'Encargado ACD', 'lead', 'ACD', '/m.webp', 'published')`,
      ),
    /row-level security/,
  );
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_board_members
          (full_name, role_title, member_type, area_scope, photo_url, status)
         VALUES ('Presidente No Permitido', 'Presidente', 'president', 'ALL', '/m.webp', 'published')`,
      ),
    /row-level security/,
  );

  // 4. Delegado ID puede registrar approve_publish en cms_audit_logs para su área (no para ACD)
  await db.query(
    `INSERT INTO public.cms_audit_logs
      (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
     VALUES ('cms_projects', $1, 'approve_publish', 'draft', 'published', $2, $3, 'ID', '{}'::jsonb)`,
    [projectId.rows[0].id, USERS.delegateId.id, USERS.delegateId.email],
  );
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_audit_logs
          (entity_type, entity_id, action, from_status, to_status, actor_id, actor_email, area_scope, metadata)
         VALUES ('cms_projects', $1, 'approve_publish', 'draft', 'published', $2, $3, 'ACD', '{}'::jsonb)`,
        [projectId.rows[0].id, USERS.delegateId.id, USERS.delegateId.email],
      ),
    /row-level security/,
  );

  // 5. Delegado ID sigue bloqueado en cms_alliances (exclusivo de Admin, DCC y RRPP)
  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO public.cms_alliances
          (slug, name, logo_url, status)
         VALUES ('alianza-bloqueada-id', 'Alianza ID', '/a.webp', 'published')`,
      ),
    /row-level security/,
  );
  await resetSession(db);

  // 6. Delegado RRPP sí puede publicar y actualizar en cms_alliances
  await asAuthenticated(db, delegateRrpp.id);
  const alliance = await db.query(
    `INSERT INTO public.cms_alliances
      (slug, name, logo_url, status)
     VALUES ('alianza-rrpp-pub', 'Alianza RRPP', '/a.webp', 'published')
     RETURNING id, status`,
  );
  assert.equal(alliance.rows[0].status, 'published');
  await db.query("UPDATE public.cms_alliances SET status = 'archived' WHERE id = $1", [
    alliance.rows[0].id,
  ]);
  await db.query("UPDATE public.cms_alliances SET status = 'published' WHERE id = $1", [
    alliance.rows[0].id,
  ]);
  await resetSession(db);

  // 7. RPCs de cms_events permiten publicación directa a delegate en su área y bloquean otras áreas
  const rpcPublished = await db.query(
    'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
    [
      JSON.stringify({
        slug: 'evento-rpc-delegado-pub',
        title: 'Evento RPC Delegado',
        description: 'Descripción',
        event_date: '2026-12-22T18:00:00Z',
        location: 'FIIS',
        category: 'Workshop',
        area_scope: 'ID',
        thumbnail_url: '/img.webp',
        status: 'published',
      }),
      USERS.delegateId.id,
      USERS.delegateId.email,
      'delegate',
    ],
  );
  assert.equal(rpcPublished.rows[0].data.status, 'published');

  const rpcDraft = await db.query(
    'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
    [
      JSON.stringify({
        slug: 'evento-rpc-delegado-transicion',
        title: 'Evento RPC Transición',
        description: 'Descripción',
        event_date: '2026-12-23T18:00:00Z',
        location: 'FIIS',
        category: 'Workshop',
        area_scope: 'ID',
        thumbnail_url: '/img.webp',
        status: 'draft',
      }),
      USERS.delegateId.id,
      USERS.delegateId.email,
      'delegate',
    ],
  );
  const rpcTransitioned = await db.query(
    "SELECT public.cms_event_transition_status($1::uuid, 'draft', 'published', 'approve_publish', $2::uuid, $3::text, 'delegate') AS data",
    [rpcDraft.rows[0].data.id, USERS.delegateId.id, USERS.delegateId.email],
  );
  assert.equal(rpcTransitioned.rows[0].data.status, 'published');
  assert.equal(rpcTransitioned.rows[0].data.reviewed_by, USERS.delegateId.id);

  await assert.rejects(
    () =>
      db.query(
        'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text)',
        [
          JSON.stringify({
            slug: 'evento-rpc-acd-bloqueado',
            title: 'Evento RPC ACD',
            description: 'Descripción',
            event_date: '2026-12-24T18:00:00Z',
            location: 'FIIS',
            category: 'Workshop',
            area_scope: 'ACD',
            thumbnail_url: '/img.webp',
            status: 'published',
          }),
          USERS.delegateId.id,
          USERS.delegateId.email,
          'delegate',
        ],
      ),
    /forbidden:/,
  );

  // 8. Verificar que cms_audit_logs registró quién publicó y que el evento ACD sigue intacto
  const auditRows = await db.query(
    `SELECT action, from_status, to_status, actor_id, actor_email
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_events' AND entity_id = $1
     ORDER BY created_at ASC, id ASC`,
    [idEventId],
  );
  assert.deepEqual(auditRows.rows, [
    {
      action: 'create',
      from_status: null,
      to_status: 'published',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
    },
    {
      action: 'update',
      from_status: 'published',
      to_status: 'published',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
    },
    {
      action: 'archive',
      from_status: 'published',
      to_status: 'archived',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
    },
    {
      action: 'approve_publish',
      from_status: 'archived',
      to_status: 'published',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
    },
  ]);

  const acdCheck = await db.query('SELECT title FROM public.cms_events WHERE id = $1', [acdEventId]);
  assert.equal(acdCheck.rows[0].title, 'Evento ACD Original');

  const idStillExists = await db.query('SELECT status FROM public.cms_events WHERE id = $1', [
    idEventId,
  ]);
  assert.equal(idStillExists.rows[0].status, 'published');

  // 9. Verificar que Proyectos, Directiva y Alianzas también auditaron automáticamente en la misma operación
  const projectAudit = await db.query(
    `SELECT action, from_status, to_status, actor_id, actor_email, metadata->>'source' AS source
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_projects' AND entity_id = $1 AND metadata->>'source' = 'direct_table_write'
     ORDER BY created_at ASC, id ASC`,
    [projectId.rows[0].id],
  );
  assert.deepEqual(
    projectAudit.rows.map((r) => [r.action, r.from_status, r.to_status, r.actor_id, r.actor_email]),
    [
      ['create', null, 'published', USERS.delegateId.id, USERS.delegateId.email],
      ['archive', 'published', 'archived', USERS.delegateId.id, USERS.delegateId.email],
      ['approve_publish', 'archived', 'published', USERS.delegateId.id, USERS.delegateId.email],
    ],
  );

  const boardAudit = await db.query(
    `SELECT action, from_status, to_status, actor_id, actor_email
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_board_members' AND entity_id = $1
     ORDER BY created_at ASC, id ASC`,
    [leadMember.rows[0].id],
  );
  assert.deepEqual(
    boardAudit.rows.map((r) => [r.action, r.from_status, r.to_status, r.actor_id, r.actor_email]),
    [
      ['create', null, 'published', USERS.delegateId.id, USERS.delegateId.email],
      ['reject_to_draft', 'published', 'draft', USERS.delegateId.id, USERS.delegateId.email],
      ['approve_publish', 'draft', 'published', USERS.delegateId.id, USERS.delegateId.email],
    ],
  );

  const allianceAudit = await db.query(
    `SELECT action, from_status, to_status, actor_id, actor_email, area_scope
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_alliances' AND entity_id = $1
     ORDER BY created_at ASC, id ASC`,
    [alliance.rows[0].id],
  );
  assert.deepEqual(
    allianceAudit.rows.map((r) => [
      r.action,
      r.from_status,
      r.to_status,
      r.actor_id,
      r.actor_email,
      r.area_scope,
    ]),
    [
      ['create', null, 'published', delegateRrpp.id, delegateRrpp.email, 'RRPP'],
      ['archive', 'published', 'archived', delegateRrpp.id, delegateRrpp.email, 'RRPP'],
      ['approve_publish', 'archived', 'published', delegateRrpp.id, delegateRrpp.email, 'RRPP'],
    ],
  );
});

test('RPC suppression avoids duplicate audit rows when service_role carries a sub claim and still blocks authenticated SET bypass', async (t) => {
  const db = await createCmsDb(t);

  const created = await db.query(
    'SELECT public.cms_event_create($1::jsonb, $2::uuid, $3::text, $4::text) AS data',
    [
      JSON.stringify({
        slug: 'evento-service-role-sub',
        title: 'Evento Service Role Sub',
        description: 'Descripción',
        event_date: '2026-12-25T18:00:00Z',
        location: 'FIIS',
        category: 'Workshop',
        area_scope: 'ID',
        thumbnail_url: '/img.webp',
        status: 'draft',
      }),
      USERS.delegateId.id,
      USERS.delegateId.email,
      'delegate',
    ],
  );
  const eventId = created.rows[0].data.id;

  // 1. service_role con claim sub distinto de p_actor_id no debe duplicar la fila de auditoría
  await db.exec(
    `SET ROLE service_role; SELECT set_config('request.jwt.claim.sub', '${USERS.admin.id}', false);`,
  );
  await db.query(
    "SELECT public.cms_event_transition_status($1::uuid, 'draft', 'published', 'approve_publish', $2::uuid, $3::text, 'director')",
    [eventId, USERS.directorId.id, USERS.directorId.email],
  );
  await resetSession(db);

  const transitionLogs = await db.query(
    `SELECT action, actor_id, actor_email, metadata->>'source' AS source
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_events' AND entity_id = $1 AND action = 'approve_publish'
     ORDER BY created_at ASC, id ASC`,
    [eventId],
  );
  assert.deepEqual(transitionLogs.rows, [
    {
      action: 'approve_publish',
      actor_id: USERS.directorId.id,
      actor_email: USERS.directorId.email,
      source: null,
    },
  ]);

  // 2. Una sesión authenticated no puede omitir la auditoría forzando app.cms_audit_handled = 'true'
  await asAuthenticated(db, USERS.delegateId.id);
  await db.exec("SELECT set_config('app.cms_audit_handled', 'true', false);");
  await db.query("UPDATE public.cms_events SET title = 'Intento Bypass Audit' WHERE id = $1", [
    eventId,
  ]);
  await db.exec("SELECT set_config('app.cms_audit_handled', '', false);");
  await resetSession(db);

  const updateLogs = await db.query(
    `SELECT action, actor_id, actor_email, metadata->>'source' AS source
     FROM public.cms_audit_logs
     WHERE entity_type = 'cms_events' AND entity_id = $1 AND action = 'update'`,
    [eventId],
  );
  assert.deepEqual(updateLogs.rows, [
    {
      action: 'update',
      actor_id: USERS.delegateId.id,
      actor_email: USERS.delegateId.email,
      source: 'direct_table_write',
    },
  ]);
});

test('storage buckets migration provisions all 4 CMS buckets and enforces area_scope RLS on storage.objects', async (t) => {
  const db = await createCmsDb(t);

  const buckets = await db.query(
    `SELECT id, public, file_size_limit::int AS file_size_limit, allowed_mime_types
     FROM storage.buckets
     ORDER BY id ASC`,
  );
  assert.deepEqual(buckets.rows, [
    {
      id: 'alliances-logos',
      public: true,
      file_size_limit: 2097152,
      allowed_mime_types: ['image/webp', 'image/png'],
    },
    {
      id: 'events-media',
      public: true,
      file_size_limit: 5242880,
      allowed_mime_types: ['image/webp', 'image/png'],
    },
    {
      id: 'institutional-media',
      public: true,
      file_size_limit: 5242880,
      allowed_mime_types: ['image/webp', 'image/png'],
    },
    {
      id: 'projects-media',
      public: true,
      file_size_limit: 5242880,
      allowed_mime_types: ['image/webp', 'image/png'],
    },
  ]);

  // Delegado ID puede subir bajo ID/ y queda bloqueado bajo ACD/
  await asAuthenticated(db, USERS.delegateId.id);
  const inserted = await db.query(
    `INSERT INTO storage.objects (bucket_id, name, metadata)
     VALUES ('events-media', 'ID/banner.webp', '{"mimetype":"image/webp"}'::jsonb)
     RETURNING bucket_id, name`,
  );
  assert.deepEqual(inserted.rows[0], { bucket_id: 'events-media', name: 'ID/banner.webp' });

  await assert.rejects(
    () =>
      db.query(
        `INSERT INTO storage.objects (bucket_id, name, metadata)
         VALUES ('events-media', 'ACD/banner.webp', '{"mimetype":"image/webp"}'::jsonb)`,
      ),
    /row-level security/,
  );
  await resetSession(db);

  // Lectura pública (anon) puede ver el banner subido
  await db.exec('SET ROLE anon;');
  const publicRead = await db.query(
    "SELECT name FROM storage.objects WHERE bucket_id = 'events-media' AND name = 'ID/banner.webp'",
  );
  assert.equal(publicRead.rows.length, 1);
  await resetSession(db);
});
