import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from 'vite';

process.env.ADMIN_PASSWORD ||= 'test-admin-password-32-characters-long';
process.env.ADMIN_DEMO_PASSWORD ||= 'test-demo-password-32-characters-long';

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false } });
after(() => server.close());
const validation = await server.ssrLoadModule('/src/lib/recruitment/validation.ts');
const { sessionStore, canEditAllAreaProfiles, managesRecruitment } = await server.ssrLoadModule('/src/lib/session-store.ts');
const { DEFAULT_APPLICATION_LINKS, DEFAULT_AREA_PROFILES, DEFAULT_RECRUITMENT_STAGES, mergeRecruitmentDefaults } = await server.ssrLoadModule('/src/lib/recruitment/area-profiles-defaults.ts');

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

test('CMS-16: Roles y permisos de edición de requisitos por área (GTH/DCC vs Director de Área)', async () => {
  const adminToken = await sessionStore.createToken({ role: 'admin' });
  const gthToken = await sessionStore.createToken({ role: 'director', email: 'gth@uni.pe', area: 'GTH' });
  const dccToken = await sessionStore.createToken({ role: 'director', email: 'dcc@uni.pe', area: 'DCC' });
  const idToken = await sessionStore.createToken({ role: 'director', email: 'id@uni.pe', area: 'ID' });
  const demoToken = await sessionStore.createToken({ role: 'demo' });

  const adminSession = await sessionStore.verify(adminToken);
  const gthSession = await sessionStore.verify(gthToken);
  const dccSession = await sessionStore.verify(dccToken);
  const idSession = await sessionStore.verify(idToken);
  const demoSession = await sessionStore.verify(demoToken);

  assert.equal(canEditAllAreaProfiles(adminSession), true);
  assert.equal(canEditAllAreaProfiles(gthSession), true);
  assert.equal(canEditAllAreaProfiles(dccSession), true);
  assert.equal(canEditAllAreaProfiles(idSession), false);
  assert.equal(canEditAllAreaProfiles(demoSession), false);

  // Verificar que managesRecruitment sigue intacto para GTH/admin/demo y false para DCC/ID
  assert.equal(managesRecruitment(gthSession), true);
  assert.equal(managesRecruitment(dccSession), false);
  assert.equal(managesRecruitment(idSession), false);
});

test('CMS-16: Validación de stageDates, applicationLinks y areaProfiles en recruitment_config', () => {
  const stages = validation.validateStageDates([
    { id: 's1', name: 'Inscripción', startsAt: '2026-10-01T05:00:00.000Z', endsAt: '2026-10-10T05:00:00.000Z', description: 'Etapa 1' },
  ]);
  assert.equal(stages.length, 1);

  assert.throws(
    () => validation.validateStageDates([
      { id: 's1', name: 'Inválida', startsAt: '2026-10-10T05:00:00.000Z', endsAt: '2026-10-01T05:00:00.000Z' },
    ]),
    /posterior al inicio/
  );

  const links = validation.validateApplicationLinks({
    publicCallPath: '/call',
    applicationFormPath: '/postular',
    externalFormUrl: 'https://forms.gle/unicode2026',
    guideUrl: 'https://ccunicode.org/guia.pdf',
  });
  assert.equal(links.publicCallPath, '/call');
  assert.equal(links.externalFormUrl, 'https://forms.gle/unicode2026');

  assert.throws(
    () => validation.validateApplicationLinks({ publicCallPath: 'https://evil.example', applicationFormPath: '/postular' }),
    /iniciar con \//
  );

  const merged = mergeRecruitmentDefaults({});
  assert.equal(merged.stageDates.length, DEFAULT_RECRUITMENT_STAGES.length);
  assert.equal(merged.applicationLinks.publicCallPath, DEFAULT_APPLICATION_LINKS.publicCallPath);
  assert.ok(merged.areaProfiles.ID.whatWeLookFor.length > 0);
  assert.equal(merged.areaProfiles.FIN.status, 'published');
});

test('CMS-16 SQL: Propuesta de área, aprobación/rechazo por GTH/DCC e historial de revisiones', async t => {
  const db = await createDb(t);

  // 1. Director de ID propone requisitos para ID
  const proposeRes = await db.query(
    `SELECT public.recruitment_save_area_profile($1, $2::jsonb, $3, $4, $5) AS res`,
    [
      'ID',
      JSON.stringify({
        summary: 'Buscamos devs fullstack y entusiastas de IA.',
        whatWeLookFor: ['Conocimientos de TypeScript o Python', 'Ganas de investigar'],
        weValue: ['Experiencia con Git'],
        whatYouWin: ['Mentoría técnica directa'],
        note: 'Propuesta para convocatoria 2026-2',
        baseProfile: DEFAULT_AREA_PROFILES.ID,
      }),
      'propose',
      'gabriel@uni.pe',
      null,
    ]
  );

  const afterPropose = proposeRes.rows[0].res.config;
  assert.equal(afterPropose.areaProfiles.ID.status, 'pending_review');
  assert.equal(afterPropose.areaProfiles.ID.proposal.proposedBy, 'gabriel@uni.pe');
  assert.equal(afterPropose.areaProfiles.ID.proposal.note, 'Propuesta para convocatoria 2026-2');
  // Los datos publicados previos se preservan hasta que GTH/DCC apruebe
  assert.deepEqual(afterPropose.areaProfiles.ID.whatWeLookFor, DEFAULT_AREA_PROFILES.ID.whatWeLookFor);

  // 2. DCC aprueba la propuesta y la publica
  const approveRes = await db.query(
    `SELECT public.recruitment_save_area_profile($1, $2::jsonb, $3, $4, $5) AS res`,
    [
      'ID',
      JSON.stringify({ note: 'Aprobado por DCC' }),
      'approve',
      'dcc@uni.pe',
      afterPropose.revision,
    ]
  );

  const afterApprove = approveRes.rows[0].res.config;
  assert.equal(afterApprove.areaProfiles.ID.status, 'published');
  assert.equal(afterApprove.areaProfiles.ID.proposal, null);
  assert.equal(afterApprove.areaProfiles.ID.updatedBy, 'dcc@uni.pe');
  assert.deepEqual(afterApprove.areaProfiles.ID.whatWeLookFor, ['Conocimientos de TypeScript o Python', 'Ganas de investigar']);

  // 3. GTH edita y publica directamente requisitos de RRPP (1 paso)
  const publishRes = await db.query(
    `SELECT public.recruitment_save_area_profile($1, $2::jsonb, $3, $4, $5) AS res`,
    [
      'RRPP',
      JSON.stringify({
        summary: 'Gestión de alianzas corporativas y ponentes.',
        whatWeLookFor: ['Habilidades de negociación', 'Comunicación asertiva'],
        weValue: ['Red de contactos en tech'],
        whatYouWin: ['Networking directo con líderes'],
        note: 'Actualización directa GTH',
      }),
      'publish',
      'gth@uni.pe',
      afterApprove.revision,
    ]
  );
  assert.equal(publishRes.rows[0].res.config.areaProfiles.RRPP.status, 'published');

  // 4. Consultar historial de revisiones
  const historyRes = await db.query(`SELECT public.recruitment_config_history(20) AS res`);
  const events = historyRes.rows[0].res.events;
  assert.equal(events.length, 3);
  assert.equal(events[0].actor, 'gth@uni.pe');
  assert.equal(events[0].kind, 'area_profile');
  assert.equal(events[1].actor, 'dcc@uni.pe');
  assert.equal(events[1].kind, 'area_profile');
  assert.equal(events[2].actor, 'gabriel@uni.pe');
  assert.equal(events[2].kind, 'area_profile_proposal');
});
