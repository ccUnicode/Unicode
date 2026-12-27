import { getEventFormActionVisibility } from '../lib/cms/editorial-workflow';
import {
  buildEventPayload,
  slugifyEventTitle,
  toDateInputValue,
  validateEventImageFile,
  type CmsEventFormValues,
  type CmsEventViewModel,
} from '../lib/cms/events-ui';
import { getCmsStatusBadgeMeta } from '../lib/cms/navigation';
import type { CmsActor, CmsAreaScope, CmsDbRole, CmsEditorialStatus } from '../types/cms';

type SaveAction = 'draft' | 'pending_review' | 'published';

function extractApiError(json: unknown, fallback: string): string {
  if (!json || typeof json !== 'object') return fallback;
  const err = (json as { error?: unknown }).error;
  if (typeof err === 'string' && err.trim()) return err;
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

function getEl<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function getInputValue(id: string): string {
  return getEl<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id)?.value ?? '';
}

function setInputValue(id: string, value: string): void {
  const el = getEl<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id);
  if (el) el.value = value;
}

function renderStatusBadge(status: CmsEditorialStatus): void {
  const container = getEl('event-status-badge-container');
  if (!container) return;
  const meta = getCmsStatusBadgeMeta(status);
  container.innerHTML = '';

  const badge = document.createElement('span');
  badge.className = `inline-flex items-center gap-1.5 rounded-full border whitespace-nowrap px-2.5 py-1 text-xs ${meta.badgeClass}`;

  const dot = document.createElement('span');
  dot.className = `w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotClass}`;
  dot.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');
  label.textContent = meta.label;

  badge.append(dot, label);
  container.appendChild(badge);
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
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function hideAlert(): void {
  getEl('event-form-alert')?.classList.add('hidden');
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
  setInputValue('event-highlights', Array.isArray(event.highlights) ? event.highlights.join(', ') : '');

  const featuredCheckbox = getEl<HTMLInputElement>('event-featured');
  if (featuredCheckbox) {
    featuredCheckbox.checked = Boolean(event.is_featured);
  }

  renderStatusBadge(event.status);
  updateThumbnailPreview(event.thumbnail_url);
}

export async function uploadEventBannerFile(
  file: File,
  areaScope: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('bucket', 'events-media');
  formData.append('area', areaScope);

  const response = await fetchImpl('/api/cms/media/upload', {
    method: 'POST',
    body: formData,
  });

  const json = await response.json();
  if (!response.ok || !json?.data?.publicUrl) {
    throw new Error(
      extractApiError(json, 'No se pudo subir la imagen a Supabase Storage.'),
    );
  }

  return json.data.publicUrl as string;
}

export interface SubmitCmsEventFormParams {
  values: CmsEventFormValues;
  targetAction: SaveAction;
  currentEventId?: string;
  pendingFile?: File | null;
  fetchImpl?: typeof fetch;
  onUploadStatus?: (message: string) => void;
  onBannerUploaded?: (uploadedUrl: string) => void;
  onEventPersisted?: (persisted: SubmitCmsEventFormResult) => void;
}

export interface SubmitCmsEventFormResult {
  event: CmsEventViewModel;
  uploadedUrl: string | null;
}

/**
 * Envía el formulario de evento: sube el banner si hay un archivo pendiente,
 * guarda los campos vía POST/PATCH, notifica inmediatamente el ID persistido
 * para que un reintento no duplique el evento si falla el cambio de estado, y
 * aplica la transición editorial cuando el estado actual difiere del objetivo.
 */
export async function submitCmsEventForm({
  values,
  targetAction,
  currentEventId,
  pendingFile,
  fetchImpl = fetch,
  onUploadStatus,
  onBannerUploaded,
  onEventPersisted,
}: SubmitCmsEventFormParams): Promise<SubmitCmsEventFormResult> {
  const nextValues: CmsEventFormValues = { ...values };
  let uploadedUrl: string | null = null;

  if (pendingFile) {
    onUploadStatus?.('Subiendo imagen a Supabase Storage...');
    uploadedUrl = await uploadEventBannerFile(pendingFile, nextValues.areaScope, fetchImpl);
    nextValues.thumbnailUrl = uploadedUrl;
    onBannerUploaded?.(uploadedUrl);
    onUploadStatus?.('Imagen subida correctamente.');
  }

  const payload = buildEventPayload(nextValues);
  const endpoint = currentEventId ? `/api/cms/events/${currentEventId}` : '/api/cms/events';
  const method = currentEventId ? 'PATCH' : 'POST';

  const saveRes = await fetchImpl(endpoint, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const saveJson = await saveRes.json();
  if (!saveRes.ok || !saveJson?.data) {
    throw new Error(extractApiError(saveJson, 'Error al guardar los datos del evento.'));
  }

  let savedEvent = saveJson.data as CmsEventViewModel;
  onEventPersisted?.({ event: savedEvent, uploadedUrl });

  if (savedEvent.status !== targetAction) {
    const statusRes = await fetchImpl(`/api/cms/events/${savedEvent.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: targetAction }),
    });
    const statusJson = await statusRes.json();
    if (!statusRes.ok || !statusJson?.data) {
      throw new Error(
        extractApiError(
          statusJson,
          'Evento guardado, pero falló el cambio de estado editorial.',
        ),
      );
    }
    savedEvent = statusJson.data as CmsEventViewModel;
  }

  return { event: savedEvent, uploadedUrl };
}

export function initCmsEventForm(): void {
  const root = getEl('cms-event-form-root');
  if (!root || root.dataset.cmsBound === 'true') return;
  root.dataset.cmsBound = 'true';

  const mode = (root.dataset.mode === 'edit' ? 'edit' : 'create') as 'create' | 'edit';
  const actorRole = (root.dataset.actorRole || 'delegate') as CmsDbRole;
  const actorArea = (root.dataset.actorArea || root.dataset.userArea || 'ID') as CmsAreaScope;
  const actor: CmsActor = {
    userId: 'session',
    email: '',
    role: actorRole,
    area_scope: actorArea,
    is_active: true,
  };
  let currentEventId = root.dataset.eventId || '';
  let currentStatus: CmsEditorialStatus = 'draft';
  let currentAreaScope: CmsAreaScope = actorArea;
  let slugEditedManually = mode === 'edit';
  let pendingFile: File | null = null;
  let previewObjectUrl: string | null = null;

  function syncFormActions(status: CmsEditorialStatus, areaScope: CmsAreaScope): void {
    currentStatus = status;
    currentAreaScope = areaScope;
    const visibility = getEventFormActionVisibility(actor, mode, status, areaScope);

    const publishBtn = getEl<HTMLButtonElement>('btn-publish-direct');
    if (publishBtn) {
      publishBtn.classList.toggle('hidden', !visibility.showPublishDirect);
      publishBtn.textContent = visibility.publishLabel;
    }

    getEl('btn-submit-review')?.classList.toggle('hidden', !visibility.showSubmitReview);
    getEl('btn-save-draft')?.classList.toggle('hidden', !visibility.showSaveDraft);
    getEl('btn-return-draft')?.classList.toggle('hidden', !visibility.showReturnToDraft);
    getEl('btn-archive-event')?.classList.toggle('hidden', !visibility.showArchive);
    getEl('btn-restore-event')?.classList.toggle('hidden', !visibility.showRestore);
    getEl('event-awaiting-review-notice')?.classList.toggle(
      'hidden',
      !visibility.showAwaitingReviewNotice,
    );
    getEl('approver-extra-actions')?.classList.toggle(
      'hidden',
      !(visibility.showReturnToDraft || visibility.showArchive || visibility.showRestore),
    );
  }

  const form = getEl<HTMLFormElement>('cms-event-form');
  const loadingEl = getEl('event-form-loading');
  const titleInput = getEl<HTMLInputElement>('event-title');
  const slugInput = getEl<HTMLInputElement>('event-slug');
  const fileInput = getEl<HTMLInputElement>('event-thumbnail-file');
  const urlInput = getEl<HTMLInputElement>('event-thumbnail-url');
  const uploadStatus = getEl('event-upload-status');
  const areaSelect = getEl<HTMLSelectElement>('event-area-scope');

  syncFormActions(currentStatus, (areaSelect?.value as CmsAreaScope) || currentAreaScope);
  areaSelect?.addEventListener('change', () => {
    syncFormActions(currentStatus, (areaSelect.value as CmsAreaScope) || actorArea);
  });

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
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
    }
    previewObjectUrl = URL.createObjectURL(file);
    updateThumbnailPreview(previewObjectUrl);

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
      'btn-restore-event',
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
    if (!values.title.trim() || !values.description.trim() || !values.eventDate || !values.location.trim()) {
      showAlert('Completa los campos obligatorios: título, descripción, fecha de inicio y ubicación.', 'error');
      return;
    }

    if (!values.thumbnailUrl.trim() && !pendingFile) {
      showAlert('Selecciona o ingresa una imagen de banner para el evento.', 'error');
      return;
    }

    await setSavingState(true);

    try {
      const { event: savedEvent, uploadedUrl } = await submitCmsEventForm({
        values,
        targetAction,
        currentEventId: currentEventId || undefined,
        pendingFile,
        onUploadStatus: (message) => {
          if (uploadStatus) {
            uploadStatus.textContent = message;
            uploadStatus.classList.remove('hidden');
          }
        },
        onBannerUploaded: (url) => {
          setInputValue('event-thumbnail-url', url);
          updateThumbnailPreview(url);
          pendingFile = null;
        },
        onEventPersisted: ({ event: persistedEvent }) => {
          currentEventId = persistedEvent.id;
          slugEditedManually = true;
          renderStatusBadge(persistedEvent.status);
          syncFormActions(persistedEvent.status, persistedEvent.area_scope as CmsAreaScope);
        },
      });

      if (uploadedUrl) {
        setInputValue('event-thumbnail-url', uploadedUrl);
        updateThumbnailPreview(uploadedUrl);
        pendingFile = null;
      }

      currentEventId = savedEvent.id;

      renderStatusBadge(savedEvent.status);
      syncFormActions(savedEvent.status, savedEvent.area_scope as CmsAreaScope);
      const successMessages: Record<SaveAction, string> = {
        draft: 'Borrador guardado correctamente.',
        pending_review: 'Evento enviado a revisión correctamente.',
        published: 'Evento publicado directamente en ccunicode.org.',
      };
      showAlert(successMessages[targetAction], 'success');

      if (mode === 'create') {
        setTimeout(() => {
          window.location.href = `/admin/events/${savedEvent.id}`;
        }, 700);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error inesperado al guardar el evento.';
      showAlert(message, 'error');
    } finally {
      await setSavingState(false);
    }
  }

  async function transitionStatus(nextStatus: CmsEditorialStatus, reviewComment?: string): Promise<void> {
    if (!currentEventId) return;
    hideAlert();
    await setSavingState(true);

    try {
      const res = await fetch(`/api/cms/events/${currentEventId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          ...(reviewComment ? { review_comment: reviewComment } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.data) {
        throw new Error(extractApiError(json, 'No se pudo actualizar el estado del evento.'));
      }

      const updated = json.data as CmsEventViewModel;
      renderStatusBadge(updated.status);
      syncFormActions(updated.status, updated.area_scope as CmsAreaScope);
      showAlert(`Estado actualizado a ${getCmsStatusBadgeMeta(updated.status).label}.`, 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al cambiar el estado.';
      showAlert(message, 'error');
    } finally {
      await setSavingState(false);
    }
  }

  getEl('btn-save-draft')?.addEventListener('click', () => handleSave('draft'));
  getEl('btn-submit-review')?.addEventListener('click', () => handleSave('pending_review'));
  getEl('btn-publish-direct')?.addEventListener('click', () => handleSave('published'));
  getEl('btn-archive-event')?.addEventListener('click', () => transitionStatus('archived'));
  getEl('btn-restore-event')?.addEventListener('click', () => transitionStatus('draft'));

  const rejectModal = getEl<HTMLDialogElement>('event-reject-modal');
  getEl('btn-return-draft')?.addEventListener('click', () => {
    rejectModal?.showModal();
    document.body.style.overflow = 'hidden';
  });

  getEl('confirm-return-draft-btn')?.addEventListener('click', async () => {
    const comment = getInputValue('event-review-comment').trim();
    if (comment.length < 5) {
      showAlert('Ingresa un comentario de revisión de al menos 5 caracteres para devolver a borrador.', 'error');
      return;
    }
    rejectModal?.close();
    await transitionStatus('draft', comment);
  });

  if (mode === 'edit' && currentEventId) {
    (async () => {
      try {
        const res = await fetch(`/api/cms/events/${currentEventId}`);
        const json = await res.json();
        if (!res.ok || !json?.data) {
          throw new Error(extractApiError(json, 'No se pudo cargar el evento solicitado.'));
        }
        const loadedEvent = json.data as CmsEventViewModel;
        populateForm(loadedEvent);
        syncFormActions(loadedEvent.status, loadedEvent.area_scope as CmsAreaScope);
        loadingEl?.classList.add('hidden');
        form?.classList.remove('hidden');
      } catch (error) {
        loadingEl?.classList.add('hidden');
        const message = error instanceof Error ? error.message : 'Error cargando evento.';
        showAlert(message, 'error');
      }
    })();
  }
}
