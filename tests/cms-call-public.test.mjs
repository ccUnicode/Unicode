import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const callPublic = await server.ssrLoadModule('/src/lib/cms/call-public.ts');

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

  const vm = callPublic.buildPublicCallViewModel(recruitment, sampleCmsSettings, Date.parse('2026-12-06T12:00:00Z'));

  assert.equal(vm.isOpen, true);
  assert.equal(vm.isUpcoming, false);
  assert.equal(vm.showDetails, true);
  assert.equal(vm.title, 'Convocatoria 2026-2');
  assert.equal(vm.subtitle, 'Únete a UNICODE 2026-2');
  assert.equal(vm.bannerImageUrl, 'https://example.com/call-banner.webp');
  assert.deepEqual(
    vm.scheduleStages.map((s) => s.id),
    ['stage-1', 'stage-2']
  );
  // RRPP is disabled in recruitment_config; DCC is disabled in cmsSettings -> only ID remains
  assert.deepEqual(
    vm.areaRequirements.map((a) => a.areaId),
    ['ID']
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

  const vm = callPublic.buildPublicCallViewModel(recruitment, sampleCmsSettings, Date.parse('2026-12-06T12:00:00Z'));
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

  const vm = callPublic.buildPublicCallViewModel(recruitment, sampleCmsSettings, Date.parse('2026-12-06T12:00:00Z'));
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
