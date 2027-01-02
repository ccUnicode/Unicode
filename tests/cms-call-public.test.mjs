import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const callPublic = await server.ssrLoadModule('/src/lib/cms/call-public.ts');
const callService = await server.ssrLoadModule('/src/lib/cms/call-service.ts');

const sampleCmsSettings = {
  enabled: true,
  title: 'Convocatoria CMS',
  subtitle: 'Únete a UNICODE 2026-2',
  heroDescription: 'Descripción administrada desde el CMS.',
  opensAt: '2026-12-01T05:00:00Z',
  closesAt: '2026-12-20T04:59:59Z',
  extensionAt: null,
  scheduleStages: [
    {
      id: 'stage-2',
      title: 'Entrevistas',
      description: 'Evaluación por directores.',
      startDate: '2026-12-12T05:00:00Z',
      endDate: '2026-12-18T05:00:00Z',
      status: 'upcoming',
      order: 2,
    },
    {
      id: 'stage-1',
      title: 'Inscripciones',
      description: 'Registro en línea.',
      startDate: '2026-12-01T05:00:00Z',
      endDate: '2026-12-11T05:00:00Z',
      status: 'active',
      order: 1,
    },
  ],
  areaRequirements: [
    {
      areaId: 'ID',
      name: 'Investigación y Desarrollo',
      description: 'Software e IA.',
      requirements: ['6 horas semanales'],
      profiles: ['Frontend', 'Backend'],
      quota: 5,
      enabled: true,
    },
    {
      areaId: 'RRPP',
      name: 'Relaciones Públicas',
      description: 'Alianzas.',
      requirements: ['Comunicación efectiva'],
      profiles: ['Gestor de Alianzas'],
      quota: 3,
      enabled: true,
    },
    {
      areaId: 'DCC',
      name: 'Comunicación y Contenido',
      description: 'Diseño.',
      requirements: ['Portafolio'],
      profiles: ['Diseñador'],
      enabled: false,
    },
  ],
  registrationUrl: '/postular',
  bannerImageUrl: 'https://example.com/call-banner.webp',
};

// Función RPC homóloga de CMS-16 (#192) para probar el ciclo real guardar etapa -> proponer -> aprobar en PostgreSQL
const CMS16_SAVE_AREA_PROFILE_SQL = `
create or replace function public.recruitment_save_area_profile(
  p_area text,
  p_profile jsonb,
  p_mode text,
  p_actor text,
  p_expected_revision integer default null
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  c recruitment_config;
  all_profiles jsonb;
  existing_profile jsonb;
  next_profile jsonb;
  proposal_obj jsonb;
begin
  select * into c from recruitment_config where singleton for update;
  all_profiles := coalesce(c.settings->'areaProfiles', '{}'::jsonb);
  existing_profile := all_profiles->p_area;

  if p_mode = 'publish' then
    next_profile := jsonb_build_object(
      'areaId', p_area,
      'summary', coalesce(p_profile->>'summary', ''),
      'whatWeLookFor', coalesce(p_profile->'whatWeLookFor', '[]'::jsonb),
      'weValue', coalesce(p_profile->'weValue', '[]'::jsonb),
      'whatYouWin', coalesce(p_profile->'whatYouWin', '[]'::jsonb),
      'status', 'published',
      'updatedBy', p_actor,
      'updatedAt', now(),
      'proposal', null
    );
  elsif p_mode = 'propose' then
    if existing_profile is null then
      existing_profile := coalesce(
        p_profile->'baseProfile',
        jsonb_build_object(
          'areaId', p_area,
          'summary', '',
          'whatWeLookFor', '[]'::jsonb,
          'weValue', '[]'::jsonb,
          'whatYouWin', '[]'::jsonb
        )
      );
    end if;
    proposal_obj := jsonb_build_object(
      'summary', coalesce(p_profile->>'summary', ''),
      'whatWeLookFor', coalesce(p_profile->'whatWeLookFor', '[]'::jsonb),
      'weValue', coalesce(p_profile->'weValue', '[]'::jsonb),
      'whatYouWin', coalesce(p_profile->'whatYouWin', '[]'::jsonb),
      'proposedBy', p_actor,
      'proposedAt', now(),
      'note', coalesce(p_profile->>'note', '')
    );
    next_profile := existing_profile || jsonb_build_object(
      'areaId', p_area,
      'status', 'pending_review',
      'proposal', proposal_obj
    );
  elsif p_mode = 'approve' then
    proposal_obj := existing_profile->'proposal';
    next_profile := jsonb_build_object(
      'areaId', p_area,
      'summary', coalesce(nullif(p_profile->>'summary', ''), proposal_obj->>'summary', ''),
      'whatWeLookFor', coalesce(p_profile->'whatWeLookFor', proposal_obj->'whatWeLookFor', '[]'::jsonb),
      'weValue', coalesce(p_profile->'weValue', proposal_obj->'weValue', '[]'::jsonb),
      'whatYouWin', coalesce(p_profile->'whatYouWin', proposal_obj->'whatYouWin', '[]'::jsonb),
      'status', 'published',
      'updatedBy', p_actor,
      'updatedAt', now(),
      'proposal', null
    );
  end if;

  update recruitment_config
  set
    settings = c.settings || jsonb_build_object('areaProfiles', all_profiles || jsonb_build_object(p_area, next_profile)),
    revision = revision + 1,
    updated_at = now()
  where singleton;

  return (select settings || jsonb_build_object('revision', revision) from recruitment_config where singleton);
end;
$$;
`;

async function createRecruitmentDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;

  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.applicants (id uuid primary key, first_name text not null, email text not null);
  `);

  const migrationDir = new URL('../supabase/migrations/', import.meta.url);
  const files = (await readdir(migrationDir))
    .filter((name) => name.startsWith('202610') && name.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const sql = await readFile(new URL(file, migrationDir), 'utf8');
    await db.exec(sql);
  }
  await db.exec(CMS16_SAVE_AREA_PROFILE_SQL);
  return db;
}

test('buildPublicCallViewModel exposes open call details, sorted stages, and enabled areas only', () => {
  const recruitment = {
    available: true,
    deploymentReady: true,
    config: {
      title: 'Convocatoria 2026-2',
      enabled: true,
      opensAt: '2026-12-01T05:00:00Z',
      closesAt: '2026-12-20T04:59:59Z',
      extensionAt: null,
      areas: [
        { id: 'ID', enabled: true },
        { id: 'RRPP', enabled: false },
        { id: 'DCC', enabled: true },
      ],
    },
  };

  const vm = callPublic.buildPublicCallViewModel(
    recruitment,
    sampleCmsSettings,
    Date.parse('2026-12-06T12:00:00Z'),
  );

  assert.equal(vm.isOpen, true);
  assert.equal(vm.isUpcoming, false);
  assert.equal(vm.showDetails, true);
  assert.equal(vm.title, 'Convocatoria 2026-2');
  assert.equal(vm.subtitle, 'Únete a UNICODE 2026-2');
  assert.equal(vm.bannerImageUrl, 'https://example.com/call-banner.webp');
  assert.deepEqual(
    vm.scheduleStages.map((s) => s.id),
    ['stage-1', 'stage-2'],
  );
  assert.deepEqual(
    vm.areaRequirements.map((a) => a.areaId),
    ['ID'],
  );
});

test('buildPublicCallViewModel hides details when call is closed and not upcoming', () => {
  const recruitment = {
    available: false,
    deploymentReady: true,
    config: {
      title: 'Convocatoria Cerrada',
      enabled: false,
      opensAt: null,
      closesAt: null,
      extensionAt: null,
      areas: [{ id: 'ID', enabled: true }],
    },
  };

  const vm = callPublic.buildPublicCallViewModel(
    recruitment,
    sampleCmsSettings,
    Date.parse('2026-12-06T12:00:00Z'),
  );
  assert.equal(vm.isOpen, false);
  assert.equal(vm.isUpcoming, false);
  assert.equal(vm.showDetails, false);
});

test('buildPublicCallViewModel marks upcoming call when enabled with future opensAt', () => {
  const recruitment = {
    available: false,
    deploymentReady: true,
    config: {
      title: 'Próxima Convocatoria',
      enabled: true,
      opensAt: '2026-12-15T05:00:00Z',
      closesAt: '2026-12-30T05:00:00Z',
      extensionAt: null,
      areas: [{ id: 'ID', enabled: true }],
    },
  };

  const vm = callPublic.buildPublicCallViewModel(
    recruitment,
    sampleCmsSettings,
    Date.parse('2026-12-06T12:00:00Z'),
  );
  assert.equal(vm.isOpen, false);
  assert.equal(vm.isUpcoming, true);
  assert.equal(vm.showDetails, true);
});

test('formatCallDateRange formats valid ISO dates and handles missing dates gracefully', () => {
  const range = callPublic.formatCallDateRange('2026-12-01T12:00:00Z', '2026-12-15T12:00:00Z');
  assert.match(range, /2026/);
  assert.match(range, /–/);
  assert.equal(callPublic.formatCallDateRange('', ''), 'Por confirmar');
});

test('CMS-19 + CMS-16 flow: saves stageDates, keeps pending areaProfiles proposal hidden on /call, and exposes profile after approval', async (t) => {
  const db = await createRecruitmentDb(t);
  const nowMs = Date.parse('2026-12-06T12:00:00Z');

  // 1. Guardar etapa en `stageDates`, `applicationLinks` y `publicCall` en `recruitment_config`
  await db.query(
    `UPDATE public.recruitment_config
     SET settings = settings || $1::jsonb,
         revision = revision + 1
     WHERE singleton`,
    [
      JSON.stringify({
        enabled: true,
        title: 'Convocatoria General 2026-2',
        opensAt: '2026-12-01T05:00:00Z',
        closesAt: '2026-12-25T05:00:00Z',
        minAvailabilityHours: 4,
        areas: [
          { id: 'ID', name: 'Investigación y Desarrollo', enabled: true },
          { id: 'ACD', name: 'Académica', enabled: true },
        ],
        applicationLinks: {
          publicCallPath: '/call',
          applicationFormPath: '/postular',
          externalFormUrl: 'https://forms.gle/unicode-convocatoria-2026',
          guideUrl: null,
        },
        publicCall: {
          subtitle: 'Construye tecnología e impacto desde la UNI',
        },
        stageDates: [
          {
            id: 'etapa-inscripcion',
            name: '1.ª Etapa · Inscripción y Video',
            startsAt: '2026-12-01T05:00:00Z',
            endsAt: '2026-12-10T05:00:00Z',
            description: 'Registro en línea y envío de video.',
          },
          {
            id: 'etapa-entrevistas',
            name: '2.ª Etapa · Entrevistas con Directores',
            startsAt: '2026-12-12T05:00:00Z',
            endsAt: '2026-12-18T05:00:00Z',
            description: 'Conversación con cada dirección.',
          },
        ],
      }),
    ],
  );

  // 2. Publicar perfil inicial de ID, luego enviar propuesta pendiente en ID y propuesta sin base publicada en ACD
  await db.query(
    `SELECT public.recruitment_save_area_profile('ID', $1::jsonb, 'publish', 'gth@ccunicode.org')`,
    [
      JSON.stringify({
        summary: 'Perfil publicado oficial de ID.',
        whatWeLookFor: ['Interés en desarrollo web y algoritmos'],
        weValue: ['Conocimientos de Git'],
        whatYouWin: ['Mentoría en proyectos reales'],
      }),
    ],
  );

  await db.query(
    `SELECT public.recruitment_save_area_profile('ID', $1::jsonb, 'propose', 'director.id@ccunicode.org')`,
    [
      JSON.stringify({
        summary: 'BORRADOR PENDIENTE SECRETO DE ID',
        whatWeLookFor: ['Requisito no aprobado de Rust cuántico'],
        weValue: ['Propuesta oculta'],
        whatYouWin: ['Beneficio aún en revisión'],
        note: 'Propuesta pendiente de validación por GTH',
      }),
    ],
  );

  await db.query(
    `SELECT public.recruitment_save_area_profile('ACD', $1::jsonb, 'propose', 'director.acd@ccunicode.org')`,
    [
      JSON.stringify({
        summary: 'PROPUESTA INICIAL ACD SIN BASE PUBLICADA',
        whatWeLookFor: ['Docencia competitiva no aprobada'],
        weValue: [],
        whatYouWin: [],
        note: 'Primera propuesta de ACD',
      }),
    ],
  );

  // 3. Consultar `recruitment_public_config()` + settings reales tal como los recibe `/call`
  const pubBeforeRes = await db.query('SELECT public.recruitment_public_config() AS snapshot');
  const rawSettingsBeforeRes = await db.query(
    'SELECT settings FROM public.recruitment_config WHERE singleton',
  );

  const normalizedBefore = callService.normalizeCallPublicSettings(
    rawSettingsBeforeRes.rows[0].settings,
    nowMs,
  );
  const vmBefore = callPublic.buildPublicCallViewModel(
    pubBeforeRes.rows[0].snapshot,
    normalizedBefore,
    nowMs,
  );

  // Verifica que las etapas guardadas en `stageDates` se muestran ordenadas y con estado calculado
  assert.deepEqual(
    vmBefore.scheduleStages.map((s) => ({ id: s.id, title: s.title, status: s.status })),
    [
      {
        id: 'etapa-inscripcion',
        title: '1.ª Etapa · Inscripción y Video',
        status: 'active',
      },
      {
        id: 'etapa-entrevistas',
        title: '2.ª Etapa · Entrevistas con Directores',
        status: 'upcoming',
      },
    ],
  );

  // Verifica que solo aparece la versión publicada de ID y NUNCA se expone ninguna `proposal` pendiente
  assert.equal(vmBefore.areaRequirements.length, 1);
  assert.equal(vmBefore.areaRequirements[0].areaId, 'ID');
  assert.equal(vmBefore.areaRequirements[0].description, 'Perfil publicado oficial de ID.');
  assert.deepEqual(vmBefore.areaRequirements[0].requirements, [
    'Interés en desarrollo web y algoritmos',
  ]);
  const serializedBefore = JSON.stringify(vmBefore);
  assert.equal(serializedBefore.includes('BORRADOR PENDIENTE SECRETO DE ID'), false);
  assert.equal(serializedBefore.includes('Rust cuántico'), false);
  assert.equal(serializedBefore.includes('PROPUESTA INICIAL ACD SIN BASE PUBLICADA'), false);

  // 4. GTH aprueba los perfiles de ID y ACD -> ahora sí deben mostrarse en `/call`
  await db.query(
    `SELECT public.recruitment_save_area_profile('ID', '{}'::jsonb, 'approve', 'gth@ccunicode.org')`,
  );
  await db.query(
    `SELECT public.recruitment_save_area_profile('ACD', $1::jsonb, 'approve', 'gth@ccunicode.org')`,
    [
      JSON.stringify({
        summary: 'Perfil aprobado oficial de Académica.',
        whatWeLookFor: ['Pasión por enseñar talleres y programación competitiva'],
      }),
    ],
  );

  const pubAfterRes = await db.query('SELECT public.recruitment_public_config() AS snapshot');
  const rawSettingsAfterRes = await db.query(
    'SELECT settings FROM public.recruitment_config WHERE singleton',
  );
  const normalizedAfter = callService.normalizeCallPublicSettings(
    rawSettingsAfterRes.rows[0].settings,
    nowMs,
  );
  const vmAfter = callPublic.buildPublicCallViewModel(
    pubAfterRes.rows[0].snapshot,
    normalizedAfter,
    nowMs,
  );

  assert.deepEqual(
    vmAfter.areaRequirements.map((a) => ({
      areaId: a.areaId,
      description: a.description,
      requirements: a.requirements,
    })),
    [
      {
        areaId: 'ID',
        description: 'BORRADOR PENDIENTE SECRETO DE ID',
        requirements: ['Requisito no aprobado de Rust cuántico'],
      },
      {
        areaId: 'ACD',
        description: 'Perfil aprobado oficial de Académica.',
        requirements: ['Pasión por enseñar talleres y programación competitiva'],
      },
    ],
  );
});

test('CMS-19 Hero & Cards share configured registrationUrl and display saved subtitle when open, scheduled, and closed', async () => {
  const customUrl = 'https://forms.gle/unicode-postulacion';
  const savedSubtitle = 'Construye tecnología e impacto desde la UNI';
  const nowMs = Date.parse('2026-12-06T12:00:00Z');

  // 1. Convocatoria ABIERTA
  const openRecruitment = {
    available: true,
    deploymentReady: true,
    config: {
      title: 'Convocatoria 2026-2',
      enabled: true,
      opensAt: '2026-12-01T05:00:00Z',
      closesAt: '2026-12-20T05:00:00Z',
      extensionAt: null,
      areas: [{ id: 'ID', enabled: true }],
    },
  };
  const openVm = callPublic.buildPublicCallViewModel(
    openRecruitment,
    { ...sampleCmsSettings, subtitle: savedSubtitle, registrationUrl: customUrl },
    nowMs,
  );
  const openHero = callPublic.resolveHeroCallPresentation(
    {
      recruitment: openRecruitment,
      subtitle: openVm.subtitle,
      heroDescription: openVm.heroDescription,
      bannerImageUrl: openVm.bannerImageUrl,
      registrationUrl: openVm.registrationUrl,
    },
    nowMs,
  );

  assert.equal(openVm.registrationUrl, customUrl);
  assert.equal(openHero.ctaHref, openVm.registrationUrl);
  assert.equal(openHero.isExternalCta, true);
  assert.equal(openHero.titleLine, 'Convocatoria 2026-2');
  assert.equal(openHero.subtitleLine, savedSubtitle);

  // 2. Convocatoria PROGRAMADA (`isUpcoming`)
  const upcomingRecruitment = {
    available: false,
    deploymentReady: true,
    config: {
      title: 'Convocatoria 2027-1',
      enabled: true,
      opensAt: '2026-12-15T05:00:00Z',
      closesAt: '2026-12-28T05:00:00Z',
      extensionAt: null,
      areas: [{ id: 'ID', enabled: true }],
    },
  };
  const upcomingVm = callPublic.buildPublicCallViewModel(
    upcomingRecruitment,
    { ...sampleCmsSettings, subtitle: savedSubtitle, registrationUrl: '/postular?origen=call' },
    nowMs,
  );
  const upcomingHero = callPublic.resolveHeroCallPresentation(
    {
      recruitment: upcomingRecruitment,
      subtitle: upcomingVm.subtitle,
      registrationUrl: upcomingVm.registrationUrl,
    },
    nowMs,
  );

  assert.equal(upcomingHero.isUpcoming, true);
  assert.equal(upcomingHero.titleLine, 'Convocatoria 2027-1');
  assert.equal(upcomingHero.subtitleLine, savedSubtitle);
  assert.equal(upcomingHero.ctaHref, '/postular?origen=call');
  assert.equal(upcomingHero.isExternalCta, false);

  // 3. Verificar que call.astro pasa `registrationUrl={viewModel.registrationUrl}` tanto a HeroCall como a CallAreaRequirements
  const callAstroSource = await readFile(
    new URL('../src/pages/call.astro', import.meta.url),
    'utf8',
  );
  const matches = callAstroSource.match(/registrationUrl=\{viewModel\.registrationUrl\}/g) ?? [];
  assert.equal(matches.length, 2);
});
