import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const cmsMigrationSql = await readFile(
  new URL('../supabase/migrations/20261122_cms_core.sql', import.meta.url),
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
