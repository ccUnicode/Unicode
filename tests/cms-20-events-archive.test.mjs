import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migrationDirectory = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = (await readdir(migrationDirectory)).filter(name => name.endsWith('.sql')).sort();
const migrations = await Promise.all(migrationFiles.map(name => readFile(new URL(name, migrationDirectory), 'utf8')));

async function createDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.applicants (id uuid primary key, first_name text not null, email text not null);
  `);
  for (const [index, migration] of migrations.entries()) {
    try {
      await db.exec(migration);
    } catch (error) {
      throw new Error(`Migration ${migrationFiles[index]} failed: ${error.message}`);
    }
  }
  return db;
}

test('CMS-20 SQL: Archivar y restaurar eventos en cms_events preservando íntegramente los datos', async t => {
  const db = await createDb(t);

  // 1. Crear evento publicado
  const savedRes = await db.query(
    `SELECT public.cms_event_save($1, $2, $3, $4, $5, $6, $7, $8) AS res`,
    [
      null,
      'Tech Day 2026',
      'Jornada de IA, Data y Cloud en la UNI.',
      'ID',
      'published',
      'https://cdn.example/techday.webp',
      '2026-04-18T14:00:00Z',
      'Auditorio CTIC - UNI',
    ]
  );

  const created = savedRes.rows[0].res.event;
  assert.equal(created.title, 'Tech Day 2026');
  assert.equal(created.status, 'published');
  assert.equal(created.area, 'ID');

  // 2. Director de otra área (RRPP) no puede archivar evento de ID
  await assert.rejects(
    async () => {
      await db.query(
        `SELECT public.cms_event_archive($1, $2, $3, $4)`,
        [created.id, 'rrpp@uni.pe', 'Intento externo', 'RRPP']
      );
    },
    /forbidden/i
  );

  // 3. Archivar evento desde GTH / ID (scope null = global o 'ID')
  const archivedRes = await db.query(
    `SELECT public.cms_event_archive($1, $2, $3, $4) AS res`,
    [created.id, 'gabriel@uni.pe', 'Evento concluido exitosamente', 'ID']
  );

  const archived = archivedRes.rows[0].res.event;
  assert.equal(archived.status, 'archived');
  assert.equal(archived.previousStatus, 'published');
  assert.equal(archived.archivedBy, 'gabriel@uni.pe');
  assert.equal(archived.archiveReason, 'Evento concluido exitosamente');
  assert.ok(archived.archivedAt);
  // Datos originales preservados íntegros
  assert.equal(archived.title, 'Tech Day 2026');
  assert.equal(archived.description, 'Jornada de IA, Data y Cloud en la UNI.');
  assert.equal(archived.location, 'Auditorio CTIC - UNI');
  assert.equal(archived.imageUrl, 'https://cdn.example/techday.webp');

  // 4. Listar filtrando por archivados
  const listArchived = await db.query(
    `SELECT public.cms_events_list($1, $2) AS res`,
    ['archived', null]
  );
  assert.equal(listArchived.rows[0].res.events.length, 1);
  assert.equal(listArchived.rows[0].res.events[0].id, created.id);

  // 5. Restaurar evento y verificar retorno a su estado previo ('published')
  const restoredRes = await db.query(
    `SELECT public.cms_event_restore($1, $2, $3, $4) AS res`,
    [created.id, 'gth@uni.pe', null, null]
  );

  const restored = restoredRes.rows[0].res.event;
  assert.equal(restored.status, 'published');
  assert.equal(restored.previousStatus, null);
  assert.equal(restored.archivedAt, null);
  assert.equal(restored.archivedBy, null);
  assert.equal(restored.archiveReason, '');
  assert.equal(restored.title, 'Tech Day 2026');
  assert.equal(restored.description, 'Jornada de IA, Data y Cloud en la UNI.');
});

test('CMS-20 SQL: Consulta completa y filtrada de recruitment_config_events', async t => {
  const db = await createDb(t);

  await db.query(
    `INSERT INTO public.recruitment_config_events (actor, kind, before_value, after_value) VALUES
     ('gth@uni.pe', 'configuration', '{"enabled": false}'::jsonb, '{"enabled": true}'::jsonb),
     ('gth@uni.pe', 'directors', '[]'::jsonb, '[{"email":"a@uni.pe"}]'::jsonb),
     ('dcc@uni.pe', 'area_profile', '{"area":"ID"}'::jsonb, '{"area":"ID","mode":"publish"}'::jsonb)`
  );

  const allEvents = await db.query(`SELECT public.recruitment_config_history(50, null) AS res`);
  assert.equal(allEvents.rows[0].res.events.length, 3);

  const onlyDirectors = await db.query(`SELECT public.recruitment_config_history(50, 'directors') AS res`);
  assert.equal(onlyDirectors.rows[0].res.events.length, 1);
  assert.equal(onlyDirectors.rows[0].res.events[0].kind, 'directors');
});
