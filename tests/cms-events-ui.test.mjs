import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const eventsUi = await server.ssrLoadModule('/src/lib/cms/events-ui.ts');

test('slugifyEventTitle generates clean kebab-case slugs without accents', () => {
  assert.equal(
    eventsUi.slugifyEventTitle('Taller de Introducción a IA & Visión!'),
    'taller-de-introduccion-a-ia-vision'
  );
  assert.equal(eventsUi.slugifyEventTitle('   Frontiers   2026  '), 'frontiers-2026');
});

test('date input helpers convert between ISO-8601 and YYYY-MM-DD', () => {
  assert.equal(eventsUi.toDateInputValue('2026-12-15T00:00:00Z'), '2026-12-15');
  assert.equal(eventsUi.toDateInputValue(null), '');
  assert.equal(eventsUi.fromDateInputToIso('2026-12-15'), '2026-12-15T00:00:00Z');
  assert.equal(eventsUi.fromDateInputToIso(''), null);
});

test('validateEventImageFile enforces WebP/PNG and 5 MB limit', () => {
  assert.deepEqual(eventsUi.validateEventImageFile({ type: 'image/webp', size: 1024 * 1024 }), {
    valid: true,
  });
  assert.deepEqual(eventsUi.validateEventImageFile({ type: 'image/png', size: 5 * 1024 * 1024 }), {
    valid: true,
  });

  const badType = eventsUi.validateEventImageFile({ type: 'image/jpeg', size: 500_000 });
  assert.equal(badType.valid, false);
  assert.match(badType.error, /WebP/);

  const tooLarge = eventsUi.validateEventImageFile({ type: 'image/webp', size: 6 * 1024 * 1024 });
  assert.equal(tooLarge.valid, false);
  assert.match(tooLarge.error, /5 MB/);
});

test('buildEventPayload maps form fields to CMS-13 API contract', () => {
  const payload = eventsUi.buildEventPayload({
    title: 'Workshop de Astro',
    slug: '',
    summary: 'Resumen breve',
    description: 'Descripción completa del evento.',
    eventDate: '2026-12-20',
    endDate: '',
    displayDate: '20 Dic 2026',
    timeRange: '10:00 AM - 12:00 PM',
    location: 'Auditorio FIIS',
    category: 'Workshop',
    areaScope: 'id',
    speaker: 'Ana Pérez',
    thumbnailUrl: 'https://example.com/banner.webp',
    externalUrl: 'https://lu.ma/unicode-astro',
    attendeesCount: '45',
    highlightsText: 'Certificado\nNetworking, Demos',
    isFeatured: true,
  });

  assert.equal(payload.slug, 'workshop-de-astro');
  assert.equal(payload.event_date, '2026-12-20T00:00:00Z');
  assert.equal(payload.end_date, null);
  assert.equal(payload.area_scope, 'ID');
  assert.equal(payload.attendees_count, 45);
  assert.deepEqual(payload.highlights, ['Certificado', 'Networking', 'Demos']);
  assert.equal(payload.is_featured, true);
});
