import { getEventFormActionVisibility } from '../lib/cms/editorial-workflow';
import { getCmsStatusBadgeMeta } from '../lib/cms/navigation';
import type {
  CmsActor,
  CmsAreaScope,
  CmsContentStatus,
  CmsDbRole,
  CmsProjectImagePosition,
  CmsProjectOperationalStatus,
  CmsProjectRow,
  CmsProjectTeamMember,
} from '../types/cms';

export type ProjectSaveAction = 'draft' | 'pending_review' | 'published';

export interface CmsProjectFormValues {
  title: string;
  slug: string;
  description: string;
  longDescription: string;
  projectStatus: CmsProjectOperationalStatus;
  facultyBadge: string;
  areaScope: CmsAreaScope;
  category: string;
  isFeatured: boolean;
  displayOrder: string;
  thumbnailUrl: string;
  imagePosition: CmsProjectImagePosition;
  screenshots: string[];
  team: CmsProjectTeamMember[];
  techStackText: string;
  externalUrl: string;
  repoUrl: string;
}

export interface SubmitCmsProjectFormParams {
  values: CmsProjectFormValues;
  targetAction: ProjectSaveAction;
  currentProjectId?: string;
  pendingFile?: File | null;
  fetchImpl?: typeof fetch;
  onUploadStatus?: (message: string) => void;
  onThumbnailUploaded?: (uploadedUrl: string) => void;
  onProjectPersisted?: (persisted: SubmitCmsProjectFormResult) => void;
}

export interface SubmitCmsProjectFormResult {
  project: CmsProjectRow;
  uploadedUrl: string | null;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/webp']);
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

export function slugifyProjectTitle(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 160);
}

export function validateProjectImageFile(file: File): { valid: boolean; error?: string } {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    return {
      valid: false,
      error: 'Solo se permiten imágenes PNG o WebP para el portafolio de proyectos.',
    };
  }
  if (file.size <= 0 || file.size > MAX_IMAGE_SIZE_BYTES) {
    return {
      valid: false,
      error: 'La imagen debe pesar máximo 5 MB.',
    };
  }
  return { valid: true };
}

export function buildProjectPayload(values: CmsProjectFormValues): Record<string, unknown> {
  const techStack = Array.from(
    new Set(
      values.techStackText
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );

  const screenshots = values.screenshots
    .map((url) => url.trim())
    .filter((url) => url.length > 0);

  const team = values.team
    .map((member) => ({
      name: member.name.trim(),
      linkedin: member.linkedin?.trim() ? member.linkedin.trim() : null,
      image: member.image?.trim() ? member.image.trim() : null,
    }))
    .filter((member) => member.name.length > 0);

  const parsedOrder = Number.parseInt(values.displayOrder, 10);

  return {
    title: values.title.trim(),
    ...(values.slug.trim() ? { slug: values.slug.trim() } : {}),
    description: values.description.trim(),
    long_description: values.longDescription.trim(),
    project_status: values.projectStatus,
    faculty_badge: values.facultyBadge.trim() || values.areaScope,
    area_scope: values.areaScope,
    category: values.category.trim() || null,
    is_featured: Boolean(values.isFeatured),
    display_order: Number.isNaN(parsedOrder) || parsedOrder < 0 ? 0 : parsedOrder,
    thumbnail_url: values.thumbnailUrl.trim(),
    image_position: values.imagePosition,
    screenshots,
    team,
    tech_stack: techStack,
    external_url: values.externalUrl.trim() || null,
    repo_url: values.repoUrl.trim() || null,
  };
}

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

export async function uploadProjectMediaFile(
  file: File,
  areaScope: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('bucket', 'projects-media');
  formData.append('area', areaScope);

  const response = await fetchImpl('/api/cms/media/upload', {
    method: 'POST',
    body: formData,
  });

  const json: unknown = await response.json();
  const publicUrl =
    json &&
    typeof json === 'object' &&
    'data' in json &&
    json.data &&
    typeof json.data === 'object' &&
    'publicUrl' in json.data &&
    typeof (json.data as { publicUrl?: unknown }).publicUrl === 'string'
      ? (json.data as { publicUrl: string }).publicUrl
      : null;

  if (!response.ok || !publicUrl) {
    throw new Error(extractApiError(json, 'No se pudo subir la imagen a Supabase Storage.'));
  }

  return publicUrl;
}

/**
 * Envía el formulario de proyecto: sube portada si hay archivo pendiente,
 * guarda vía POST/PATCH, conserva el ID inmediatamente para evitar duplicados
 * en reintentos y aplica la transición editorial si el estado actual difiere.
 */
export async function submitCmsProjectForm({
  values,
  targetAction,
  currentProjectId,
  pendingFile,
  fetchImpl = fetch,
  onUploadStatus,
  onThumbnailUploaded,
  onProjectPersisted,
}: SubmitCmsProjectFormParams): Promise<SubmitCmsProjectFormResult> {
  const nextValues: CmsProjectFormValues = { ...values };
  let uploadedUrl: string | null = null;

  if (pendingFile) {
    onUploadStatus?.('Subiendo imagen de portada a projects-media...');
    uploadedUrl = await uploadProjectMediaFile(pendingFile, nextValues.areaScope, fetchImpl);
    nextValues.thumbnailUrl = uploadedUrl;
    onThumbnailUploaded?.(uploadedUrl);
    onUploadStatus?.('Imagen subida correctamente.');
  }

  const payload = buildProjectPayload(nextValues);
  const endpoint = currentProjectId ? `/api/cms/projects/${currentProjectId}` : '/api/cms/projects';
  const method = currentProjectId ? 'PATCH' : 'POST';

  const saveRes = await fetchImpl(endpoint, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const saveJson: unknown = await saveRes.json();
  const savedData =
    saveJson && typeof saveJson === 'object' && 'data' in saveJson
      ? (saveJson as { data?: CmsProjectRow }).data
      : undefined;

  if (!saveRes.ok || !savedData) {
    throw new Error(extractApiError(saveJson, 'Error al guardar los datos del proyecto.'));
  }

  let savedProject: CmsProjectRow = savedData;
  onProjectPersisted?.({ project: savedProject, uploadedUrl });

  if (savedProject.status !== targetAction) {
    const statusRes = await fetchImpl(`/api/cms/projects/${savedProject.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: targetAction }),
    });
    const statusJson: unknown = await statusRes.json();
    const transitionedData =
      statusJson && typeof statusJson === 'object' && 'data' in statusJson
        ? (statusJson as { data?: CmsProjectRow }).data
        : undefined;

    if (!statusRes.ok || !transitionedData) {
      throw new Error(
        extractApiError(
          statusJson,
          'Proyecto guardado, pero falló el cambio de estado editorial.',
        ),
      );
    }
    savedProject = transitionedData;
  }

  return { project: savedProject, uploadedUrl };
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

function showAlert(message: string, variant: 'error' | 'success'): void {
  const box = getEl('project-form-alert');
  const text = getEl('project-form-alert-text');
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
  getEl('project-form-alert')?.classList.add('hidden');
}

function renderStatusBadge(status: CmsContentStatus): void {
  const container = getEl('project-status-badge-container');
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

function updateThumbnailPreview(url: string): void {
  const img = getEl<HTMLImageElement>('project-thumbnail-preview');
  const placeholder = getEl('project-thumbnail-placeholder');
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

function createScreenshotRow(url = ''): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'flex items-center gap-2';
  row.dataset.screenshotRow = 'true';

  const input = document.createElement('input');
  input.type = 'text';
  input.value = url;
  input.placeholder = 'https://... o /projects-images/...';
  input.dataset.screenshotInput = 'true';
  input.className =
    'flex-1 rounded-xl bg-black/50 border border-zinc-800 px-3.5 py-2 text-sm text-white placeholder-zinc-500 focus:border-[#75D32D] focus:outline-none';

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.textContent = 'Quitar';
  removeBtn.className =
    'px-3 py-2 rounded-xl border border-zinc-700 text-xs text-zinc-300 hover:border-red-500/60 hover:text-red-300 transition-colors cursor-pointer';
  removeBtn.addEventListener('click', () => {
    row.remove();
  });

  row.append(input, removeBtn);
  return row;
}

function createTeamMemberRow(member?: CmsProjectTeamMember): HTMLDivElement {
  const row = document.createElement('div');
  row.className =
    'grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_auto] gap-2 p-3 rounded-xl bg-black/30 border border-zinc-800/80';
  row.dataset.teamRow = 'true';

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.value = member?.name ?? '';
  nameInput.placeholder = 'Nombre completo *';
  nameInput.dataset.teamField = 'name';
  nameInput.className =
    'rounded-lg bg-black/60 border border-zinc-800 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-[#75D32D] focus:outline-none';

  const linkedinInput = document.createElement('input');
  linkedinInput.type = 'text';
  linkedinInput.value = member?.linkedin ?? '';
  linkedinInput.placeholder = 'LinkedIn (slug o URL https://...)';
  linkedinInput.dataset.teamField = 'linkedin';
  linkedinInput.className =
    'rounded-lg bg-black/60 border border-zinc-800 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-[#75D32D] focus:outline-none';

  const imageInput = document.createElement('input');
  imageInput.type = 'text';
  imageInput.value = member?.image ?? '';
  imageInput.placeholder = 'Foto (URL o /ruta.webp)';
  imageInput.dataset.teamField = 'image';
  imageInput.className =
    'rounded-lg bg-black/60 border border-zinc-800 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-[#75D32D] focus:outline-none';

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.textContent = 'Quitar';
  removeBtn.className =
    'px-3 py-2 rounded-lg border border-zinc-700 text-xs text-zinc-300 hover:border-red-500/60 hover:text-red-300 transition-colors cursor-pointer';
  removeBtn.addEventListener('click', () => {
    row.remove();
  });

  row.append(nameInput, linkedinInput, imageInput, removeBtn);
  return row;
}

function readScreenshotsFromDom(): string[] {
  const container = getEl('project-screenshots-list');
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLInputElement>('[data-screenshot-input]'))
    .map((input) => input.value.trim())
    .filter((value) => value.length > 0);
}

function readTeamFromDom(): CmsProjectTeamMember[] {
  const container = getEl('project-team-list');
  if (!container) return [];
  const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-team-row]'));
  const members: CmsProjectTeamMember[] = [];
  for (const row of rows) {
    const name =
      row.querySelector<HTMLInputElement>('[data-team-field="name"]')?.value.trim() ?? '';
    const linkedin =
      row.querySelector<HTMLInputElement>('[data-team-field="linkedin"]')?.value.trim() ?? '';
    const image =
      row.querySelector<HTMLInputElement>('[data-team-field="image"]')?.value.trim() ?? '';
    if (!name && !linkedin && !image) continue;
    members.push({
      name,
      linkedin: linkedin || null,
      image: image || null,
    });
  }
  return members;
}

function renderScreenshotsList(urls: string[]): void {
  const container = getEl('project-screenshots-list');
  if (!container) return;
  container.innerHTML = '';
  for (const url of urls) {
    container.appendChild(createScreenshotRow(url));
  }
}

function renderTeamList(members: CmsProjectTeamMember[]): void {
  const container = getEl('project-team-list');
  if (!container) return;
  container.innerHTML = '';
  for (const member of members) {
    container.appendChild(createTeamMemberRow(member));
  }
}

export function initCmsProjectsAdmin(): void {
  const root = getEl('cms-projects-admin-root');
  if (!root || root.dataset.cmsBound === 'true') return;
  root.dataset.cmsBound = 'true';

  const actorRole = (root.dataset.actorRole || 'delegate') as CmsDbRole;
  const actorArea = (root.dataset.actorArea || 'ID') as CmsAreaScope;
  const actor: CmsActor = {
    userId: 'session',
    email: '',
    role: actorRole,
    area_scope: actorArea,
    is_active: true,
  };

  let mode: 'create' | 'edit' = 'create';
  let currentProjectId = '';
  let currentStatus: CmsContentStatus = 'draft';
  let currentAreaScope: CmsAreaScope = actorArea === 'ALL' ? 'ID' : actorArea;
  let slugEditedManually = false;
  let pendingFile: File | null = null;
  let previewObjectUrl: string | null = null;

  const titleInput = getEl<HTMLInputElement>('project-title');
  const slugInput = getEl<HTMLInputElement>('project-slug');
  const areaSelect = getEl<HTMLSelectElement>('project-area-scope');
  const facultyBadgeInput = getEl<HTMLInputElement>('project-faculty-badge');
  const fileInput = getEl<HTMLInputElement>('project-thumbnail-file');
  const urlInput = getEl<HTMLInputElement>('project-thumbnail-url');
  const uploadStatus = getEl('project-upload-status');
  const formHeading = getEl('project-form-heading');
  const cancelEditBtn = getEl('btn-cancel-edit-project');

  function syncFormActions(status: CmsContentStatus, areaScope: CmsAreaScope): void {
    currentStatus = status;
    currentAreaScope = areaScope;
    const visibility = getEventFormActionVisibility(actor, mode, status, areaScope);

    const publishBtn = getEl<HTMLButtonElement>('btn-project-publish-direct');
    if (publishBtn) {
      publishBtn.classList.toggle('hidden', !visibility.showPublishDirect);
      publishBtn.textContent = visibility.publishLabel;
    }

    getEl('btn-project-submit-review')?.classList.toggle('hidden', !visibility.showSubmitReview);
    getEl('btn-project-save-draft')?.classList.toggle('hidden', !visibility.showSaveDraft);
    getEl('btn-project-return-draft')?.classList.toggle('hidden', !visibility.showReturnToDraft);
    getEl('btn-project-archive')?.classList.toggle('hidden', !visibility.showArchive);
    getEl('btn-project-restore')?.classList.toggle('hidden', !visibility.showRestore);
    getEl('project-awaiting-review-notice')?.classList.toggle(
      'hidden',
      !visibility.showAwaitingReviewNotice,
    );
    getEl('project-extra-actions')?.classList.toggle(
      'hidden',
      !(visibility.showReturnToDraft || visibility.showArchive || visibility.showRestore),
    );
  }

  function resetFormToCreate(): void {
    mode = 'create';
    currentProjectId = '';
    currentStatus = 'draft';
    slugEditedManually = false;
    pendingFile = null;
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }

    const defaultArea: CmsAreaScope = actorArea === 'ALL' ? 'ID' : actorArea;
    setInputValue('project-title', '');
    setInputValue('project-slug', '');
    setInputValue('project-description', '');
    setInputValue('project-long-description', '');
    setInputValue('project-operational-status', 'Active');
    setInputValue('project-area-scope', defaultArea);
    setInputValue('project-faculty-badge', defaultArea);
    setInputValue('project-category', '');
    setInputValue('project-display-order', '0');
    setInputValue('project-thumbnail-url', '');
    setInputValue('project-image-position', 'center');
    setInputValue('project-tech-stack', '');
    setInputValue('project-external-url', '');
    setInputValue('project-repo-url', '');
    if (fileInput) fileInput.value = '';
    const featuredCheckbox = getEl<HTMLInputElement>('project-featured');
    if (featuredCheckbox) featuredCheckbox.checked = false;

    renderScreenshotsList([]);
    renderTeamList([]);
    updateThumbnailPreview('');
    renderStatusBadge('draft');
    syncFormActions('draft', defaultArea);

    if (formHeading) formHeading.textContent = 'Nuevo Proyecto';
    cancelEditBtn?.classList.add('hidden');
    uploadStatus?.classList.add('hidden');
    hideAlert();
  }

  function populateForm(project: CmsProjectRow): void {
    mode = 'edit';
    currentProjectId = project.id;
    slugEditedManually = true;
    pendingFile = null;

    setInputValue('project-title', project.title);
    setInputValue('project-slug', project.slug);
    setInputValue('project-description', project.description);
    setInputValue('project-long-description', project.long_description ?? '');
    setInputValue('project-operational-status', project.project_status);
    setInputValue('project-area-scope', project.area_scope);
    setInputValue('project-faculty-badge', project.faculty_badge);
    setInputValue('project-category', project.category ?? '');
    setInputValue('project-display-order', String(project.display_order ?? 0));
    setInputValue('project-thumbnail-url', project.thumbnail_url);
    setInputValue('project-image-position', project.image_position);
    setInputValue(
      'project-tech-stack',
      Array.isArray(project.tech_stack) ? project.tech_stack.join(', ') : '',
    );
    setInputValue('project-external-url', project.external_url ?? '');
    setInputValue('project-repo-url', project.repo_url ?? '');

    const featuredCheckbox = getEl<HTMLInputElement>('project-featured');
    if (featuredCheckbox) featuredCheckbox.checked = Boolean(project.is_featured);

    renderScreenshotsList(Array.isArray(project.screenshots) ? project.screenshots : []);
    renderTeamList(Array.isArray(project.team) ? project.team : []);
    updateThumbnailPreview(project.thumbnail_url);
    renderStatusBadge(project.status);
    syncFormActions(project.status, project.area_scope);

    if (formHeading) formHeading.textContent = `Editando: ${project.title}`;
    cancelEditBtn?.classList.remove('hidden');
    hideAlert();
    getEl('project-editor-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function readFormValues(): CmsProjectFormValues {
    const areaValue = (getInputValue('project-area-scope') || currentAreaScope) as CmsAreaScope;
    return {
      title: getInputValue('project-title'),
      slug: getInputValue('project-slug'),
      description: getInputValue('project-description'),
      longDescription: getInputValue('project-long-description'),
      projectStatus: (getInputValue('project-operational-status') ||
        'Active') as CmsProjectOperationalStatus,
      facultyBadge: getInputValue('project-faculty-badge') || areaValue,
      areaScope: areaValue,
      category: getInputValue('project-category'),
      isFeatured: Boolean(getEl<HTMLInputElement>('project-featured')?.checked),
      displayOrder: getInputValue('project-display-order') || '0',
      thumbnailUrl: getInputValue('project-thumbnail-url'),
      imagePosition: (getInputValue('project-image-position') ||
        'center') as CmsProjectImagePosition,
      screenshots: readScreenshotsFromDom(),
      team: readTeamFromDom(),
      techStackText: getInputValue('project-tech-stack'),
      externalUrl: getInputValue('project-external-url'),
      repoUrl: getInputValue('project-repo-url'),
    };
  }

  function setSavingState(isSaving: boolean): void {
    const buttonIds = [
      'btn-project-publish-direct',
      'btn-project-submit-review',
      'btn-project-save-draft',
      'btn-project-return-draft',
      'btn-project-archive',
      'btn-project-restore',
    ];
    for (const id of buttonIds) {
      const btn = getEl<HTMLButtonElement>(id);
      if (btn) btn.disabled = isSaving;
    }
  }

  async function handleSave(targetAction: ProjectSaveAction): Promise<void> {
    hideAlert();
    const values = readFormValues();
    if (!values.title.trim() || !values.description.trim() || !values.longDescription.trim()) {
      showAlert(
        'Completa los campos obligatorios: título, resumen corto y descripción detallada.',
        'error',
      );
      return;
    }
    if (!values.thumbnailUrl.trim() && !pendingFile) {
      showAlert('Ingresa o sube una imagen de portada (thumbnail) para el proyecto.', 'error');
      return;
    }

    setSavingState(true);
    try {
      const { project: savedProject, uploadedUrl } = await submitCmsProjectForm({
        values,
        targetAction,
        currentProjectId: currentProjectId || undefined,
        pendingFile,
        onUploadStatus: (message) => {
          if (uploadStatus) {
            uploadStatus.textContent = message;
            uploadStatus.classList.remove('hidden');
          }
        },
        onThumbnailUploaded: (url) => {
          setInputValue('project-thumbnail-url', url);
          updateThumbnailPreview(url);
          pendingFile = null;
        },
        onProjectPersisted: ({ project: persisted }) => {
          currentProjectId = persisted.id;
          mode = 'edit';
          slugEditedManually = true;
          renderStatusBadge(persisted.status);
          syncFormActions(persisted.status, persisted.area_scope);
          cancelEditBtn?.classList.remove('hidden');
        },
      });

      if (uploadedUrl) {
        setInputValue('project-thumbnail-url', uploadedUrl);
        updateThumbnailPreview(uploadedUrl);
        pendingFile = null;
      }

      currentProjectId = savedProject.id;
      renderStatusBadge(savedProject.status);
      syncFormActions(savedProject.status, savedProject.area_scope);

      const messages: Record<ProjectSaveAction, string> = {
        draft: 'Proyecto guardado en borrador correctamente.',
        pending_review: 'Proyecto enviado a revisión correctamente.',
        published: 'Proyecto publicado en ccunicode.org/projects.',
      };
      showAlert(messages[targetAction], 'success');
      setTimeout(() => {
        window.location.reload();
      }, 700);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error inesperado al guardar.';
      showAlert(message, 'error');
    } finally {
      setSavingState(false);
    }
  }

  async function transitionStatus(
    projectId: string,
    nextStatus: CmsContentStatus,
    reviewComment?: string,
  ): Promise<void> {
    if (!projectId) return;
    hideAlert();
    setSavingState(true);
    try {
      const res = await fetch(`/api/cms/projects/${projectId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          ...(reviewComment ? { review_comment: reviewComment } : {}),
        }),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        throw new Error(extractApiError(json, 'No se pudo cambiar el estado del proyecto.'));
      }
      showAlert(`Estado actualizado a ${getCmsStatusBadgeMeta(nextStatus).label}.`, 'success');
      setTimeout(() => {
        window.location.reload();
      }, 600);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al actualizar estado.';
      showAlert(message, 'error');
    } finally {
      setSavingState(false);
    }
  }

  async function deleteProject(projectId: string, title: string): Promise<void> {
    const confirmed = window.confirm(
      `¿Eliminar definitivamente el proyecto "${title}"? Esta acción no se puede deshacer.`,
    );
    if (!confirmed) return;

    hideAlert();
    try {
      const res = await fetch(`/api/cms/projects/${projectId}`, {
        method: 'DELETE',
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        throw new Error(extractApiError(json, 'No se pudo eliminar el proyecto.'));
      }
      showAlert('Proyecto eliminado correctamente.', 'success');
      setTimeout(() => {
        window.location.reload();
      }, 500);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al eliminar proyecto.';
      showAlert(message, 'error');
    }
  }

  // Bind initial state and listeners
  syncFormActions(currentStatus, (areaSelect?.value as CmsAreaScope) || currentAreaScope);

  getEl('project-form-alert-close')?.addEventListener('click', hideAlert);
  cancelEditBtn?.addEventListener('click', resetFormToCreate);

  titleInput?.addEventListener('input', () => {
    if (!slugEditedManually && slugInput) {
      slugInput.value = slugifyProjectTitle(titleInput.value);
    }
  });

  slugInput?.addEventListener('input', () => {
    slugEditedManually = slugInput.value.trim().length > 0;
  });

  areaSelect?.addEventListener('change', () => {
    const selectedArea = (areaSelect.value as CmsAreaScope) || actorArea;
    if (facultyBadgeInput && !facultyBadgeInput.dataset.editedManually) {
      facultyBadgeInput.value = selectedArea;
    }
    syncFormActions(currentStatus, selectedArea);
  });

  facultyBadgeInput?.addEventListener('input', () => {
    facultyBadgeInput.dataset.editedManually = facultyBadgeInput.value.trim() ? 'true' : '';
  });

  urlInput?.addEventListener('input', () => {
    pendingFile = null;
    updateThumbnailPreview(urlInput.value);
  });

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const check = validateProjectImageFile(file);
    if (!check.valid) {
      showAlert(check.error || 'Archivo inválido.', 'error');
      fileInput.value = '';
      return;
    }

    hideAlert();
    pendingFile = file;
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = URL.createObjectURL(file);
    updateThumbnailPreview(previewObjectUrl);

    if (uploadStatus) {
      uploadStatus.textContent = `Portada lista para subir: ${file.name}`;
      uploadStatus.classList.remove('hidden');
    }
  });

  getEl('btn-add-screenshot')?.addEventListener('click', () => {
    const container = getEl('project-screenshots-list');
    container?.appendChild(createScreenshotRow(''));
  });

  getEl('btn-add-team-member')?.addEventListener('click', () => {
    const container = getEl('project-team-list');
    container?.appendChild(createTeamMemberRow());
  });

  getEl('btn-project-save-draft')?.addEventListener('click', () => handleSave('draft'));
  getEl('btn-project-submit-review')?.addEventListener('click', () => handleSave('pending_review'));
  getEl('btn-project-publish-direct')?.addEventListener('click', () => handleSave('published'));
  getEl('btn-project-archive')?.addEventListener('click', () =>
    transitionStatus(currentProjectId, 'archived'),
  );
  getEl('btn-project-restore')?.addEventListener('click', () =>
    transitionStatus(currentProjectId, 'draft'),
  );

  const rejectModal = getEl<HTMLDialogElement>('project-reject-modal');
  getEl('btn-project-return-draft')?.addEventListener('click', () => {
    rejectModal?.showModal();
  });
  getEl('btn-close-project-reject-modal')?.addEventListener('click', () => {
    rejectModal?.close();
  });
  getEl('btn-confirm-project-reject')?.addEventListener('click', async () => {
    const comment = getInputValue('project-review-comment').trim();
    if (comment.length < 5) {
      showAlert('Ingresa un motivo de al menos 5 caracteres para devolver a borrador.', 'error');
      return;
    }
    rejectModal?.close();
    await transitionStatus(currentProjectId, 'draft', comment);
  });

  // Table row actions: Edit / Delete
  document.querySelectorAll<HTMLButtonElement>('[data-edit-project-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.editProjectId;
      if (!id) return;
      hideAlert();
      try {
        const res = await fetch(`/api/cms/projects/${id}`);
        const json: unknown = await res.json();
        const project =
          json && typeof json === 'object' && 'data' in json
            ? (json as { data?: CmsProjectRow }).data
            : undefined;
        if (!res.ok || !project) {
          throw new Error(extractApiError(json, 'No se pudo cargar el proyecto para editar.'));
        }
        populateForm(project);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Error al cargar el proyecto.';
        showAlert(message, 'error');
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-delete-project-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.deleteProjectId;
      const title = btn.dataset.deleteProjectTitle || 'este proyecto';
      if (!id) return;
      void deleteProject(id, title);
    });
  });
}
