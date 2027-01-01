import {
  buildEventPayload,
  slugifyEventTitle,
  toDateInputValue,
  validateEventImageFile,
  type CmsEventFormValues,
  type CmsEventViewModel,
} from '../lib/cms/events-ui';
import { getCmsStatusBadgeMeta } from '../lib/cms/navigation';
import type { CmsEditorialStatus } from '../types/cms';

export type SaveAction = 'save' | 'pending_review' | 'published';

export interface CmsEventFormEnv {
  doc?: Document;
  win?: Window;
  fetchFn?: typeof fetch;
  navigateTo?: (url: string) => void;
}

function extractApiErrorMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback;
  const record = payload as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error.trim()) {
    return record.error.trim();
  }
  if (record.error && typeof record.error === 'object') {
    const msg = (record.error as Record<string, unknown>).message;
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim();
    }
  }
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  return fallback;
}

export function buildSaveSuccessMessage(options: {
  mode: 'create' | 'edit';
  previousStatus: CmsEditorialStatus;
  finalStatus: CmsEditorialStatus;
}): string {
  const { mode, previousStatus, finalStatus } = options;

  if (finalStatus === 'published') {
    return previousStatus !== 'published'
      ? 'Evento publicado directamente en ccunicode.org.'
      : 'Cambios guardados en el evento publicado.';
  }

  if (finalStatus === 'pending_review') {
    return previousStatus !== 'pending_review'
      ? 'Evento enviado a revisión correctamente.'
      : 'Cambios guardados (estado actual: En Revisión).';
  }

  if (finalStatus === 'archived') {
    return previousStatus !== 'archived'
      ? 'Evento archivado correctamente.'
      : 'Cambios guardados (estado actual: Archivado).';
  }

  return mode === 'create'
    ? 'Borrador guardado correctamente.'
    : previousStatus !== 'draft'
      ? 'Evento devuelto a borrador correctamente.'
      : 'Borrador guardado correctamente.';
}

async function uploadBannerFile(
  file: File,
  areaScope: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('bucket', 'events-media');
  formData.append('area', areaScope);

  const response = await fetchFn('/api/cms/media/upload', {
    method: 'POST',
    body: formData,
  });

  const json = await response.json();
  if (!response.ok || !json?.data?.publicUrl) {
    throw new Error(
      extractApiErrorMessage(json, 'No se pudo subir la imagen a Supabase Storage.'),
    );
  }

  return json.data.publicUrl as string;
}

export function initCmsEventForm(env: CmsEventFormEnv = {}) {
  const doc = env.doc ?? document;
  const win = env.win ?? window;
  const fetchFn = env.fetchFn ?? win.fetch.bind(win);
  const navigateTo =
    env.navigateTo ??
    ((url: string) => {
      win.location.href = url;
    });

  function getEl<T extends HTMLElement>(id: string): T | null {
    return doc.getElementById(id) as T | null;
  }

  function getInputValue(id: string): string {
    return getEl<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id)?.value ?? '';
  }

  function setInputValue(id: string, value: string): void {
    const el = getEl<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id);
    if (el) el.value = value;
  }

  const root = getEl('cms-event-form-root');
  if (!root || root.dataset.cmsBound === 'true') return null;
  root.dataset.cmsBound = 'true';

  const initialMode = (root.dataset.mode === 'edit' ? 'edit' : 'create') as 'create' | 'edit';
  const canPublish = root.dataset.canPublish === 'true';
  let currentMode: 'create' | 'edit' = initialMode;
  let currentEventId = root.dataset.eventId || '';
  let currentStatus: CmsEditorialStatus = 'draft';
  let slugEditedManually = initialMode === 'edit';
  let pendingFile: File | null = null;
  let previewObjectUrl: string | null = null;
  let uploadedUrlPendingEventSave: string | null = null;

  const form = getEl<HTMLFormElement>('cms-event-form');
  const loadingEl = getEl('event-form-loading');
  const titleInput = getEl<HTMLInputElement>('event-title');
  const slugInput = getEl<HTMLInputElement>('event-slug');
  const fileInput = getEl<HTMLInputElement>('event-thumbnail-file');
  const urlInput = getEl<HTMLInputElement>('event-thumbnail-url');
  const uploadStatus = getEl('event-upload-status');

  function renderStatusBadge(status: CmsEditorialStatus): void {
    const container = getEl('event-status-badge-container');
    if (!container) return;
    const meta = getCmsStatusBadgeMeta(status);
    container.innerHTML = '';

    const badge = doc.createElement('span');
    badge.className = `inline-flex items-center gap-1.5 rounded-full border whitespace-nowrap px-2.5 py-1 text-xs ${meta.badgeClass}`;

    const dot = doc.createElement('span');
    dot.className = `w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotClass}`;
    dot.setAttribute('aria-hidden', 'true');

    const label = doc.createElement('span');
    label.textContent = meta.label;

    badge.append(dot, label);
    container.appendChild(badge);
  }

  function syncActionButtons(status: CmsEditorialStatus): void {
    const isEdit = Boolean(currentEventId) || currentMode === 'edit';
    const saveDraftBtn = getEl<HTMLButtonElement>('btn-save-draft');
    const publishBtn = getEl<HTMLButtonElement>('btn-publish-direct');
    const submitReviewBtn = getEl<HTMLButtonElement>('btn-submit-review');
    const extraContainer = getEl('approver-extra-actions');
    const returnDraftBtn = getEl<HTMLButtonElement>('btn-return-draft');
    const archiveBtn = getEl<HTMLButtonElement>('btn-archive-event');

    if (saveDraftBtn) {
      saveDraftBtn.textContent =
        isEdit && status !== 'draft' ? 'Guardar Cambios' : 'Guardar Borrador';
    }

    if (publishBtn) {
      const shouldShowPublish = canPublish && status !== 'published';
      publishBtn.classList.toggle('hidden', !shouldShowPublish);
      publishBtn.textContent =
        status === 'pending_review' ? 'Aprobar y Publicar' : 'Publicar Directamente';
    }

    if (submitReviewBtn) {
      const shouldShowSubmitReview = !canPublish && status === 'draft';
      submitReviewBtn.classList.toggle('hidden', !shouldShowSubmitReview);
    }

    if (extraContainer) {
      const showReturnDraft = isEdit && canPublish && status !== 'draft';
      const showArchive = isEdit && canPublish && status !== 'archived';

      returnDraftBtn?.classList.toggle('hidden', !showReturnDraft);
      archiveBtn?.classList.toggle('hidden', !showArchive);
      extraContainer.classList.toggle('hidden', !showReturnDraft && !showArchive);
    }
  }

  function showAlert(message: string, variant: 'error' | 'success'): void {
    const box = getEl('event-form-alert');
    const text = getEl('event-form-alert-text');
    if (!box || !text) return;

    text.textContent = message;
    box.className =
      variant === 'error'
        ? 'rounded-2xl border p-4 text-sm flex items-start justify-between gap-3 border-red-500/40 bg-red-500/10 text-red-300'
        : 'rounded-2xl border p-4 text-sm flex items-start justify-between gap-3 border-[#75D32D]/40 bg-[#75D32D]/10 text-[#94e65a]';
    box.classList.remove('hidden');
    if (typeof box.scrollIntoView === 'function') {
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function hideAlert(): void {
    getEl('event-form-alert')?.classList.add('hidden');
  }

  function revokePreviewObjectUrl(): void {
    if (previewObjectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
  }

  function updateThumbnailPreview(url: string): void {
    const img = getEl<HTMLImageElement>('event-thumbnail-preview');
    const placeholder = getEl('event-thumbnail-placeholder');
    if (!img || !placeholder) return;

    const trimmed = url.trim();
    if (!trimmed) {
      img.src = '';
      img.classList.add('hidden');
      placeholder.classList.remove('hidden');
      return;
    }

    img.src = trimmed;
    img.classList.remove('hidden');
    placeholder.classList.add('hidden');
  }

  function readFormValues(): CmsEventFormValues {
    return {
      title: getInputValue('event-title'),
      slug: getInputValue('event-slug'),
      summary: getInputValue('event-summary'),
      description: getInputValue('event-description'),
      eventDate: getInputValue('event-date'),
      endDate: getInputValue('event-end-date'),
      displayDate: getInputValue('event-display-date'),
      timeRange: getInputValue('event-time-range'),
      location: getInputValue('event-location'),
      category: getInputValue('event-category'),
      areaScope: getInputValue('event-area-scope'),
      speaker: getInputValue('event-speaker'),
      thumbnailUrl: getInputValue('event-thumbnail-url'),
      externalUrl: getInputValue('event-external-url'),
      attendeesCount: getInputValue('event-attendees'),
      highlightsText: getInputValue('event-highlights'),
      isFeatured: Boolean(getEl<HTMLInputElement>('event-featured')?.checked),
    };
  }

  function populateForm(event: CmsEventViewModel): void {
    currentStatus = event.status;
    setInputValue('event-title', event.title);
    setInputValue('event-slug', event.slug);
    setInputValue('event-summary', event.summary ?? '');
    setInputValue('event-description', event.description);
    setInputValue('event-date', toDateInputValue(event.event_date));
    setInputValue('event-end-date', toDateInputValue(event.end_date));
    setInputValue('event-display-date', event.display_date ?? '');
    setInputValue('event-time-range', event.time_range ?? '');
    setInputValue('event-location', event.location);
    setInputValue('event-category', event.category);
    setInputValue('event-area-scope', event.area_scope);
    setInputValue('event-speaker', event.speaker ?? '');
    setInputValue('event-thumbnail-url', event.thumbnail_url);
    setInputValue('event-external-url', event.external_url ?? '');
    setInputValue('event-attendees', String(event.attendees_count ?? 0));
    setInputValue(
      'event-highlights',
      Array.isArray(event.highlights) ? event.highlights.join(', ') : '',
    );

    const featuredCheckbox = getEl<HTMLInputElement>('event-featured');
    if (featuredCheckbox) {
      featuredCheckbox.checked = Boolean(event.is_featured);
    }

    renderStatusBadge(event.status);
    syncActionButtons(event.status);
    updateThumbnailPreview(event.thumbnail_url);
  }

  getEl('event-form-alert-close')?.addEventListener('click', hideAlert);

  titleInput?.addEventListener('input', () => {
    if (!slugEditedManually && slugInput) {
      slugInput.value = slugifyEventTitle(titleInput.value);
    }
  });

  slugInput?.addEventListener('input', () => {
    slugEditedManually = slugInput.value.trim().length > 0;
  });

  urlInput?.addEventListener('input', () => {
    pendingFile = null;
    uploadedUrlPendingEventSave = null;
    revokePreviewObjectUrl();
    updateThumbnailPreview(urlInput.value);
  });

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;

    const check = validateEventImageFile(file);
    if (!check.valid) {
      showAlert(check.error || 'Archivo inválido.', 'error');
      fileInput.value = '';
      return;
    }

    hideAlert();
    pendingFile = file;
    uploadedUrlPendingEventSave = null;
    revokePreviewObjectUrl();

    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      previewObjectUrl = URL.createObjectURL(file);
      updateThumbnailPreview(previewObjectUrl);
    }

    if (uploadStatus) {
      uploadStatus.textContent = `Archivo listo para subir: ${file.name}`;
      uploadStatus.classList.remove('hidden');
    }
  });

  async function setSavingState(isSaving: boolean): Promise<void> {
    const actionIds = [
      'btn-publish-direct',
      'btn-submit-review',
      'btn-save-draft',
      'btn-return-draft',
      'btn-archive-event',
    ];
    for (const id of actionIds) {
      const btn = getEl<HTMLButtonElement>(id);
      if (btn) btn.disabled = isSaving;
    }
  }

  async function handleSave(targetAction: SaveAction): Promise<void> {
    hideAlert();
    if (!form) return;

    const values = readFormValues();
    if (!values.thumbnailUrl.trim() && uploadedUrlPendingEventSave) {
      values.thumbnailUrl = uploadedUrlPendingEventSave;
      setInputValue('event-thumbnail-url', uploadedUrlPendingEventSave);
    }

    if (
      !values.title.trim() ||
      !values.description.trim() ||
      !values.eventDate ||
      !values.location.trim()
    ) {
      showAlert(
        'Completa los campos obligatorios: título, descripción, fecha de inicio y ubicación.',
        'error',
      );
      return;
    }

    if (!values.thumbnailUrl.trim() && !pendingFile) {
      showAlert('Selecciona o ingresa una imagen de banner para el evento.', 'error');
      return;
    }

    await setSavingState(true);
    const wasCreateMode = !currentEventId && currentMode === 'create';
    const previousStatus = currentStatus;

    try {
      if (pendingFile) {
        if (uploadStatus) {
          uploadStatus.textContent = 'Subiendo imagen a Supabase Storage...';
          uploadStatus.classList.remove('hidden');
        }
        const uploadedUrl = await uploadBannerFile(pendingFile, values.areaScope, fetchFn);
        values.thumbnailUrl = uploadedUrl;
        uploadedUrlPendingEventSave = uploadedUrl;
        setInputValue('event-thumbnail-url', uploadedUrl);
        revokePreviewObjectUrl();
        updateThumbnailPreview(uploadedUrl);
        pendingFile = null;
        if (fileInput) fileInput.value = '';
        if (uploadStatus) {
          uploadStatus.textContent = 'Imagen subida correctamente.';
          uploadStatus.classList.remove('hidden');
        }
      }

      const payload = buildEventPayload(values);
      const endpoint = currentEventId ? `/api/cms/events/${currentEventId}` : '/api/cms/events';
      const method = currentEventId ? 'PATCH' : 'POST';

      const saveRes = await fetchFn(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const saveJson = await saveRes.json();
      if (!saveRes.ok || !saveJson?.data) {
        throw new Error(
          extractApiErrorMessage(saveJson, 'Error al guardar los datos del evento.'),
        );
      }

      let savedEvent = saveJson.data as CmsEventViewModel;
      currentEventId = savedEvent.id;
      currentMode = 'edit';

      if (
        (targetAction === 'published' || targetAction === 'pending_review') &&
        savedEvent.status !== targetAction
      ) {
        const statusRes = await fetchFn(`/api/cms/events/${savedEvent.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: targetAction }),
        });
        const statusJson = await statusRes.json();
        if (!statusRes.ok || !statusJson?.data) {
          currentStatus = savedEvent.status;
          renderStatusBadge(savedEvent.status);
          syncActionButtons(savedEvent.status);
          throw new Error(
            extractApiErrorMessage(
              statusJson,
              'Evento guardado, pero falló el cambio de estado editorial.',
            ),
          );
        }
        savedEvent = statusJson.data as CmsEventViewModel;
      }

      uploadedUrlPendingEventSave = null;
      currentStatus = savedEvent.status;
      renderStatusBadge(savedEvent.status);
      syncActionButtons(savedEvent.status);

      showAlert(
        buildSaveSuccessMessage({
          mode: wasCreateMode ? 'create' : 'edit',
          previousStatus,
          finalStatus: savedEvent.status,
        }),
        'success',
      );

      if (wasCreateMode) {
        setTimeout(() => {
          navigateTo(`/admin/events/${savedEvent.id}`);
        }, 700);
      }
    } catch (error) {
      if (uploadedUrlPendingEventSave && uploadStatus) {
        uploadStatus.textContent =
          'Imagen ya subida y conservada; al reintentar se reutilizará sin volver a subir.';
        uploadStatus.classList.remove('hidden');
      }
      const message =
        error instanceof Error ? error.message : 'Error inesperado al guardar el evento.';
      showAlert(message, 'error');
    } finally {
      await setSavingState(false);
    }
  }

  async function transitionStatus(
    nextStatus: CmsEditorialStatus,
    reviewComment?: string,
  ): Promise<void> {
    if (!currentEventId) return;
    hideAlert();
    await setSavingState(true);
    const previousStatus = currentStatus;

    try {
      const res = await fetchFn(`/api/cms/events/${currentEventId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          ...(reviewComment ? { review_comment: reviewComment } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.data) {
        throw new Error(
          extractApiErrorMessage(json, 'No se pudo actualizar el estado del evento.'),
        );
      }

      const updated = json.data as CmsEventViewModel;
      currentStatus = updated.status;
      renderStatusBadge(updated.status);
      syncActionButtons(updated.status);

      if (updated.status === 'draft' && previousStatus !== 'draft') {
        showAlert('Evento devuelto a borrador correctamente.', 'success');
      } else {
        showAlert(
          `Estado actualizado a ${getCmsStatusBadgeMeta(updated.status).label}.`,
          'success',
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al cambiar el estado.';
      showAlert(message, 'error');
    } finally {
      await setSavingState(false);
    }
  }

  getEl('btn-save-draft')?.addEventListener('click', () => {
    void handleSave('save');
  });
  getEl('btn-submit-review')?.addEventListener('click', () => {
    void handleSave('pending_review');
  });
  getEl('btn-publish-direct')?.addEventListener('click', () => {
    void handleSave('published');
  });
  getEl('btn-archive-event')?.addEventListener('click', () => {
    void transitionStatus('archived');
  });

  const rejectModal = getEl<HTMLDialogElement>('event-reject-modal');
  getEl('btn-return-draft')?.addEventListener('click', () => {
    rejectModal?.showModal();
    doc.body.style.overflow = 'hidden';
  });

  getEl('confirm-return-draft-btn')?.addEventListener('click', async () => {
    const comment = getInputValue('event-review-comment').trim();
    rejectModal?.close();
    doc.body.style.overflow = '';
    await transitionStatus('draft', comment || undefined);
  });

  syncActionButtons(currentStatus);

  const initialLoadPromise =
    initialMode === 'edit' && currentEventId
      ? (async () => {
          try {
            const res = await fetchFn(`/api/cms/events/${currentEventId}`);
            const json = await res.json();
            if (!res.ok || !json?.data) {
              throw new Error(
                extractApiErrorMessage(json, 'No se pudo cargar el evento solicitado.'),
              );
            }
            populateForm(json.data as CmsEventViewModel);
            loadingEl?.classList.add('hidden');
            form?.classList.remove('hidden');
          } catch (error) {
            loadingEl?.classList.add('hidden');
            const message = error instanceof Error ? error.message : 'Error cargando evento.';
            showAlert(message, 'error');
          }
        })()
      : Promise.resolve();

  return {
    handleSave,
    transitionStatus,
    setPendingFile: (file: File | null) => {
      pendingFile = file;
    },
    getCurrentStatus: () => currentStatus,
    initialLoadPromise,
  };
}
