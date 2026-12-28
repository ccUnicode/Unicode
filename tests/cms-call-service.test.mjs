import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'vite';
import { PGlite } from '@electric-sql/pglite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const callService = await server.ssrLoadModule('/src/lib/cms/call-service.ts');
const fallbackModule = await server.ssrLoadModule('/src/lib/cms/fallback.ts');

const GTH_DIRECTOR = {
  id: 'user-director-gth',
  email: 'director.gth@ccunicode.org',
  role: 'approver',
  dbRole: 'director',
  areaScope: 'GTH',
  canPublish: true,
};

async function createCallTestDatabase(t) {
  const db = new PGlite();
  t.after(() => db.close());

  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');

  const migrationDir = new URL('../supabase/migrations/', import.meta.url);
  const files = (await readdir(migrationDir)).filter((name) => name.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationDir), 'utf8');
    await db.exec(sql);
  }
  return db;
}

function makePgRpcExecutor(db) {
  return async (name, args) => {
    try {
      const result = await db.query(
        `SELECT public.${name}($1::integer, $2::jsonb, $3::text, $4::text) AS payload`,
        [
          args.p_expected_revision,
          JSON.stringify(args.p_patch),
          args.p_actor,
          args.p_reason,
        ]
      );
      return { data: result.rows[0].payload, error: null };
    } catch (err) {
      return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
    }
  };
}

test('getCallAdminConfig throws 503 error on DB failure while getCallPublicConfig returns safe fallback', async () => {
  const failingClient = {
    from() {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        async single() {
          return { data: null, error: { message: 'connection timeout' } };
        },
      };
    },
    async rpc() {
      return { data: null, error: { message: 'unused' } };
    },
  };

  await assert.rejects(
    async () => {
      await callService.getCallAdminConfig({ client: failingClient });
    },
    (err) => {
      assert.equal(err.code, 'DATABASE_ERROR');
      assert.equal(err.status, 503);
      return true;
    }
  );

  const publicResult = await callService.getCallPublicConfig({ client: failingClient });
  assert.deepEqual(publicResult.settings.title, fallbackModule.getCallConfigFallback().title);
  assert.equal(publicResult.revision, 1);
});

test('updateCallPublicConfig validates RBAC, audit reason, dates, scheduleStages, areaRequirements and URLs', async () => {
  const unauthorizedEditor = {
    id: 'user-delegate',
    email: 'delegado@ccunicode.org',
    role: 'editor',
    areaScope: 'GTH',
    canPublish: true,
  };

  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        { settings: { enabled: true }, reason: 'Apertura' },
        unauthorizedEditor
      ),
    (err) => err.code === 'FORBIDDEN_AREA' && err.status === 403
  );

  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        { settings: { enabled: true }, reason: '   ' },
        GTH_DIRECTOR
      ),
    (err) => err.code === 'VALIDATION_ERROR' && err.status === 422
  );

  // Fecha sin zona horaria rechazada
  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        { settings: { opensAt: '2026-12-10T09:00:00' }, reason: 'Ajuste' },
        GTH_DIRECTOR
      ),
    (err) => err.code === 'VALIDATION_ERROR' && err.status === 422
  );

  // URL javascript: rechazada
  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        { settings: { registrationUrl: 'javascript:alert(1)' }, reason: 'Ajuste' },
        GTH_DIRECTOR
      ),
    (err) => err.code === 'VALIDATION_ERROR' && err.status === 422
  );

  // Etapa de cronograma con startDate > endDate rechazada
  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        {
          settings: {
            scheduleStages: [
              {
                id: 's1',
                title: 'Etapa inválida',
                startDate: '2026-12-20T09:00:00-05:00',
                endDate: '2026-12-10T09:00:00-05:00',
                status: 'upcoming',
                order: 1,
              },
            ],
          },
          reason: 'Ajuste',
        },
        GTH_DIRECTOR
      ),
    (err) => err.code === 'VALIDATION_ERROR' && err.status === 422
  );

  // Área desconocida en areaRequirements rechazada
  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        {
          settings: {
            areaRequirements: [
              {
                areaId: 'INVALID',
                name: 'Área falsa',
                description: 'Desc',
                requirements: ['Req'],
                profiles: ['Dev'],
                enabled: true,
              },
            ],
          },
          reason: 'Ajuste',
        },
        GTH_DIRECTOR
      ),
    (err) => err.code === 'VALIDATION_ERROR' && err.status === 422
  );
});

test('concurrent saves execute in a single SQL transaction: one succeeds, one returns 409, and only one audit row is written', async (t) => {
  const db = await createCallTestDatabase(t);
  const executeRpc = makePgRpcExecutor(db);

  const initialRow = await db.query('SELECT revision FROM public.recruitment_config WHERE singleton');
  const startRevision = Number(initialRow.rows[0].revision);

  const opensAt = '2026-12-01T09:00:00-05:00';
  const closesAt = '2026-12-30T23:59:59-05:00';

  // Intentar abrir sin fechas debe fallar en SQL y no insertar en recruitment_config_events
  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        {
          expectedRevision: startRevision,
          settings: { enabled: true, opensAt: null, closesAt: null },
          reason: 'Intento sin fechas',
        },
        GTH_DIRECTOR,
        { executeRpc }
      ),
    (err) => err.code === 'VALIDATION_ERROR' && err.status === 422
  );

  const eventsAfterFailedOpen = await db.query(
    "SELECT count(*)::int AS total FROM public.recruitment_config_events WHERE kind = 'cms_call_settings'"
  );
  assert.equal(eventsAfterFailedOpen.rows[0].total, 0);

  // Dos guardados simultáneos apuntando a la misma revisión
  const [saveA, saveB] = await Promise.allSettled([
    callService.updateCallPublicConfig(
      {
        expectedRevision: startRevision,
        settings: { enabled: true, title: 'Convocatoria A', opensAt, closesAt },
        reason: 'Guardado simultáneo A',
      },
      GTH_DIRECTOR,
      { executeRpc }
    ),
    callService.updateCallPublicConfig(
      {
        expectedRevision: startRevision,
        settings: { enabled: true, title: 'Convocatoria B', opensAt, closesAt },
        reason: 'Guardado simultáneo B',
      },
      GTH_DIRECTOR,
      { executeRpc }
    ),
  ]);

  const fulfilled = [saveA, saveB].filter((r) => r.status === 'fulfilled');
  const rejected = [saveA, saveB].filter((r) => r.status === 'rejected');

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(fulfilled[0].value.revision, startRevision + 1);
  assert.equal(rejected[0].reason.code, 'CONCURRENCY_CONFLICT');
  assert.equal(rejected[0].reason.status, 409);

  // Verificar que quedó un solo cambio en el historial de auditoría
  const eventsAfterConcurrent = await db.query(
    "SELECT actor, kind, after_value->>'_auditReason' AS reason FROM public.recruitment_config_events WHERE kind = 'cms_call_settings'"
  );
  assert.equal(eventsAfterConcurrent.rows.length, 1);
  assert.equal(eventsAfterConcurrent.rows[0].actor, GTH_DIRECTOR.email);
});

test('extending closesAt/extensionAt via updateCallPublicConfig reactivates expired drafts', async (t) => {
  const db = await createCallTestDatabase(t);
  const executeRpc = makePgRpcExecutor(db);

  const expiredId = randomUUID();
  await db.query(
    `INSERT INTO public.recruitment_applications (id, token_hash, data, questions, status)
     VALUES ($1, 'hash-expired', '{"email":"postulante@uni.pe"}'::jsonb, '[{},{},{},{}]'::jsonb, 'expired')`,
    [expiredId]
  );

  const initialRow = await db.query('SELECT revision FROM public.recruitment_config WHERE singleton');
  const startRevision = Number(initialRow.rows[0].revision);

  const now = Date.now();
  const opensAt = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
  const closesAt = new Date(now + 2 * 24 * 60 * 60 * 1000).toISOString();
  const extensionAt = new Date(now + 5 * 24 * 60 * 60 * 1000).toISOString();

  await callService.updateCallPublicConfig(
    {
      expectedRevision: startRevision,
      settings: {
        enabled: true,
        opensAt,
        closesAt,
        extensionAt,
      },
      reason: 'Prórroga de convocatoria desde el CMS',
    },
    GTH_DIRECTOR,
    { executeRpc }
  );

  const appRow = await db.query('SELECT status FROM public.recruitment_applications WHERE id = $1', [expiredId]);
  assert.equal(appRow.rows[0].status, 'incomplete');

  const eventRow = await db.query(
    'SELECT from_status, to_status FROM public.recruitment_events WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1',
    [expiredId]
  );
  assert.equal(eventRow.rows[0].from_status, 'expired');
  assert.equal(eventRow.rows[0].to_status, 'incomplete');
});

test('opening rules use recruitment areas, require expectedRevision and keep the RPC private', async (t) => {
  const db = await createCallTestDatabase(t);
  const executeRpc = makePgRpcExecutor(db);
  const dates = { opensAt: '2026-12-01T09:00:00-05:00', closesAt: '2026-12-30T23:59:59-05:00' };

  await assert.rejects(
    () => callService.updateCallPublicConfig({ settings: { title: 'Sin revisión' }, reason: 'Ajuste' }, GTH_DIRECTOR, { executeRpc }),
    (err) => err.status === 422 && err.details.field === 'expectedRevision'
  );

  await db.query(
    `UPDATE public.recruitment_config SET settings = jsonb_set(settings, '{areas}',
       (SELECT jsonb_agg(area || '{"enabled":false}'::jsonb) FROM jsonb_array_elements(settings->'areas') area)) WHERE singleton`
  );
  const { rows } = await db.query('SELECT revision FROM public.recruitment_config WHERE singleton');
  const expectedRevision = Number(rows[0].revision);
  const areaRequirements = [
    { areaId: 'ID', name: 'I+D', description: '', requirements: [], profiles: [], enabled: true },
  ];

  await assert.rejects(
    () =>
      callService.updateCallPublicConfig(
        { expectedRevision, settings: { enabled: true, ...dates, areaRequirements }, reason: 'Apertura' },
        GTH_DIRECTOR,
        { executeRpc }
      ),
    (err) => err.status === 422
  );

  const grants = await db.query(
    `SELECT has_function_privilege(role, 'public.recruitment_cms_update_call_config(integer,jsonb,text,text)', 'EXECUTE') AS allowed
     FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) role`
  );
  assert.deepEqual(grants.rows.map((row) => row.allowed), [false, false, true]);
});

test('saving the general recruitment config keeps the CMS publicCall settings', async (t) => {
  const db = await createCallTestDatabase(t);
  const publicCall = { subtitle: 'Súmate', registrationUrl: 'https://ccunicode.org/postula' };
  await db.query(
    `UPDATE recruitment_config SET settings = settings || jsonb_build_object('publicCall', $1::jsonb) WHERE singleton`,
    [JSON.stringify(publicCall)]
  );

  const { rows } = await db.query('SELECT settings, revision FROM recruitment_config');
  // El panel envía la configuración validada, sin publicCall
  const { publicCall: _ignored, previewKeyHash: _hash, ...general } = rows[0].settings;
  await db.query('SELECT recruitment_update_config($1::jsonb, $2::text)', [
    JSON.stringify({ ...general, title: 'Título desde el panel', revision: rows[0].revision }),
    'panel',
  ]);

  const saved = (await db.query('SELECT settings FROM recruitment_config')).rows[0].settings;
  assert.equal(saved.title, 'Título desde el panel');
  assert.deepEqual(saved.publicCall, publicCall);
});
