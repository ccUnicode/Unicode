import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
});

after(() => server.close());

const eventsUi = await server.ssrLoadModule('/src/lib/cms/events-ui.ts');
const workflow = await server.ssrLoadModule('/src/lib/cms/editorial-workflow.ts');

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

test('CmsEventForm action visibility exposes publish, optional review, archive and restore for delegate and restricts return-to-draft to approvers', async () => {
  const delegateId = {
    userId: '00000000-0000-4000-8000-000000000004',
    email: 'delegado.id@ccunicode.org',
    role: 'delegate',
    area_scope: 'ID',
    is_active: true,
  };
  const directorId = {
    userId: '00000000-0000-4000-8000-000000000003',
    email: 'director.id@ccunicode.org',
    role: 'director',
    area_scope: 'ID',
    is_active: true,
  };

  // Delegado al CREAR (draft en su área ID): publica directo, guarda borrador y puede enviar a revisión opcionalmente
  const delegateCreate = workflow.getEventFormActionVisibility(delegateId, 'create', 'draft', 'ID');
  assert.equal(delegateCreate.showPublishDirect, true);
  assert.equal(delegateCreate.publishLabel, 'Publicar Directamente');
  assert.equal(delegateCreate.showSubmitReview, true);
  assert.equal(delegateCreate.showSaveDraft, true);
  assert.equal(delegateCreate.showReturnToDraft, false);
  assert.equal(delegateCreate.showArchive, false);
  assert.equal(delegateCreate.showRestore, false);
  assert.equal(delegateCreate.showAwaitingReviewNotice, false);

  // Delegado al EDITAR borrador en ID
  const delegateEditDraft = workflow.getEventFormActionVisibility(delegateId, 'edit', 'draft', 'ID');
  assert.equal(delegateEditDraft.showPublishDirect, true);
  assert.equal(delegateEditDraft.showSubmitReview, true);
  assert.equal(delegateEditDraft.showSaveDraft, true);
  assert.equal(delegateEditDraft.showArchive, true);
  assert.equal(delegateEditDraft.showReturnToDraft, false);
  assert.equal(delegateEditDraft.showRestore, false);

  // Delegado al EDITAR publicado en ID
  const delegateEditPub = workflow.getEventFormActionVisibility(delegateId, 'edit', 'published', 'ID');
  assert.equal(delegateEditPub.showSaveDraft, true);
  assert.equal(delegateEditPub.showArchive, true);
  assert.equal(delegateEditPub.showPublishDirect, false);
  assert.equal(delegateEditPub.showSubmitReview, false);
  assert.equal(delegateEditPub.showReturnToDraft, false);
  assert.equal(delegateEditPub.showRestore, false);

  // Delegado al EDITAR archivado en ID
  const delegateEditArch = workflow.getEventFormActionVisibility(delegateId, 'edit', 'archived', 'ID');
  assert.equal(delegateEditArch.showPublishDirect, true);
  assert.equal(delegateEditArch.showRestore, true);
  assert.equal(delegateEditArch.showSaveDraft, false);
  assert.equal(delegateEditArch.showArchive, false);
  assert.equal(delegateEditArch.showReturnToDraft, false);

  // Delegado al ver evento en pending_review en ID: solo aviso de espera, sin aprobar ni devolver
  const delegateEditPending = workflow.getEventFormActionVisibility(
    delegateId,
    'edit',
    'pending_review',
    'ID',
  );
  assert.equal(delegateEditPending.showAwaitingReviewNotice, true);
  assert.equal(delegateEditPending.showPublishDirect, false);
  assert.equal(delegateEditPending.showSubmitReview, false);
  assert.equal(delegateEditPending.showSaveDraft, false);
  assert.equal(delegateEditPending.showReturnToDraft, false);
  assert.equal(delegateEditPending.showArchive, false);
  assert.equal(delegateEditPending.showRestore, false);

  // Delegado en otra área (ACD): todas las acciones ocultas
  for (const status of ['draft', 'pending_review', 'published', 'archived']) {
    const crossArea = workflow.getEventFormActionVisibility(delegateId, 'edit', status, 'ACD');
    assert.equal(crossArea.showPublishDirect, false);
    assert.equal(crossArea.showSubmitReview, false);
    assert.equal(crossArea.showSaveDraft, false);
    assert.equal(crossArea.showReturnToDraft, false);
    assert.equal(crossArea.showArchive, false);
    assert.equal(crossArea.showRestore, false);
    assert.equal(crossArea.showAwaitingReviewNotice, false);
  }

  // Director al editar pending_review en ID: sí puede aprobar, devolver a borrador o archivar
  const directorEditPending = workflow.getEventFormActionVisibility(
    directorId,
    'edit',
    'pending_review',
    'ID',
  );
  assert.equal(directorEditPending.showPublishDirect, true);
  assert.equal(directorEditPending.publishLabel, 'Aprobar y Publicar');
  assert.equal(directorEditPending.showReturnToDraft, true);
  assert.equal(directorEditPending.showArchive, true);
  assert.equal(directorEditPending.showAwaitingReviewNotice, false);

  // Verificar que el formulario real y su script consumen getEventFormActionVisibility y no user.canPublish
  const formSource = await readFile(
    new URL('../src/components/cms/CmsEventForm.astro', import.meta.url),
    'utf8',
  );
  const scriptSource = await readFile(
    new URL('../src/scripts/cms-event-form.ts', import.meta.url),
    'utf8',
  );
  assert.match(formSource, /getEventFormActionVisibility/);
  assert.doesNotMatch(formSource, /user\.canPublish/);
  assert.match(formSource, /id="btn-restore-event"/);
  assert.match(formSource, /id="btn-submit-review"/);
  assert.match(formSource, /id="btn-return-draft"/);
  assert.match(scriptSource, /getEventFormActionVisibility/);
  assert.match(scriptSource, /btn-restore-event/);
});
