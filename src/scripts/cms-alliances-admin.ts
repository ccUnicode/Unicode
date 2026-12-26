/**
 * Controlador interactivo del panel `/admin/alliances` (CMS-23).
 * Orquesta listado, filtros, subida de logos a `alliances-logos`, calibración
 * visual en vivo (`logo_scale`, `logo_brightness`), reordenamiento, flujo
 * editorial dual y visualización de `cms_audit_logs`.
 */
import type {
  CmsAllianceRow,
  CmsAuditAction,
  CmsAuditLogRow,
  CmsContentStatus,
} from '../types/cms';

interface AlliancesListApiResponse {
  data?: CmsAllianceRow[];
  pagination?: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  error?: string | { message?: string };
}

interface AllianceSingleApiResponse {
  data?: CmsAllianceRow;
  error?: string | { message?: string };
  details?: Record<string, string>;
}

interface MediaUploadApiResponse {
  success?: boolean;
  data?: {
    publicUrl: string;
    path: string;
    bucket: string;
    size: number;
    mimeType: string;
  };
  error?: string | { message?: string };
}

interface AuditLogsApiResponse {
  data?: CmsAuditLogRow[];
  error?: string | { message?: string };
}

const DEFAULT_PREVIEW_LOGO = '/alliance-logos/data-science-research-peru.png';

const STATUS_BADGE_STYLES: Record<
  CmsContentStatus,
  { label: string; classes: string; dot: string }
> = {
  published: {
    label: 'Publicado',
    classes: 'bg-unicode/15 text-unicode border-unicode/35',
    dot: 'bg-unicode',
  },
  pending_review: {
    label: 'En Revisión',
    classes: 'bg-amber-400/15 text-amber-300 border-amber-400/35',
    dot: 'bg-amber-400',
  },
  draft: {
    label: 'Borrador',
    classes: 'bg-zinc-800/80 text-zinc-300 border-zinc-700',
    dot: 'bg-zinc-400',
  },
  archived: {
    label: 'Archivado',
    classes: 'bg-red-500/10 text-red-300 border-red-500/30',
    dot: 'bg-red-400',
  },
};

const AUDIT_ACTION_LABELS: Record<CmsAuditAction, string> = {
  create: 'Creación',
  update: 'Edición',
  submit_review: 'Enviado a revisión',
  approve_publish: 'Publicado',
  reject_to_draft: 'Devuelto a borrador',
  archive: 'Archivado / Eliminado',
  restore: 'Restaurado a borrador',
};

const DEFAULT_HOME_ALLIANCES: ReadonlyArray<{
  slug: string;
  name: string;
  logo_url: string;
  logo_scale: number;
  logo_brightness: number;
  display_order: number;
}> = [
  {
    slug: 'centro-cultural-de-ciberseguridad',
    name: 'Centro Cultural de Ciberseguridad',
    logo_url: '/alliance-logos/centro-cultural-de-ciberseguridad.png',
    logo_scale: 1.0,
    logo_brightness: 200,
    display_order: 1,
  },
  {
    slug: 'cibersec-uni',
    name: 'Cibersec UNI',
    logo_url: '/alliance-logos/cibersec-uni.png',
    logo_scale: 1.8,
    logo_brightness: 200,
    display_order: 2,
  },
  {
    slug: 'data-science-research-peru',
    name: 'Data Science Research Peru',
    logo_url: '/alliance-logos/data-science-research-peru.png',
    logo_scale: 0.85,
    logo_brightness: 200,
    display_order: 3,
  },
  {
    slug: 'iahe-uni',
    name: 'IAHE UNI',
    logo_url: '/alliance-logos/iahe-uni.jpeg',
    logo_scale: 1.0,
    logo_brightness: 200,
    display_order: 4,
  },
  {
    slug: 'ieee-computer-society-upc',
    name: 'IEEE Computer Society UPC',
    logo_url: '/alliance-logos/ieee-computer-society-upc.png',
    logo_scale: 1.0,
    logo_brightness: 200,
    display_order: 5,
  },
  {
    slug: 'innova-unmsm',
    name: 'Innova UNMSM',
    logo_url: '/alliance-logos/innova-unmsm.jpeg',
    logo_scale: 1.0,
    logo_brightness: 200,
    display_order: 6,
  },
  {
    slug: 'lead-utp',
    name: 'Lead UTP',
    logo_url: '/alliance-logos/lead-utp.jpg',
    logo_scale: 2.8,
    logo_brightness: 250,
    display_order: 7,
  },
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toSlug(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 160)
    .replace(/-+$/g, '');
}

function extractApiError(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback;
  const record = payload as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error.trim()) {
    return record.error;
  }
  if (record.error && typeof record.error === 'object') {
    const nested = (record.error as Record<string, unknown>).message;
    if (typeof nested === 'string' && nested.trim()) {
      return nested;
    }
  }
  return fallback;
}

function renderStatusBadgeHtml(status: CmsContentStatus): string {
  const cfg = STATUS_BADGE_STYLES[status] ?? STATUS_BADGE_STYLES.draft;
  return `<span class="inline-flex items-center font-semibold rounded-full border tracking-wide text-[11px] px-2.5 py-0.5 gap-1.5 ${cfg.classes}">
    <span class="w-1.5 h-1.5 rounded-full shrink-0 ${cfg.dot}" aria-hidden="true"></span>
    <span>${escapeHtml(cfg.label)}</span>
  </span>`;
}

const limaFormatter = new Intl.DateTimeFormat('es-PE', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Lima',
});

function formatLimaDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return limaFormatter.format(new Date(ms));
}

export function initCmsAlliancesAdmin(): void {
  const root = document.getElementById('cms-alliances-root');
  if (!root || root.dataset.cmsBound === 'true') return;
  root.dataset.cmsBound = 'true';

  const actorRole = root.dataset.actorRole || 'delegate';
  const canPublishDirect = root.dataset.canPublishDirect === 'true';
  const canApproveReviews = root.dataset.canApproveReviews === 'true';
  const canHardDelete = root.dataset.canHardDelete === 'true';

  // Alertas globales
  const alertBox = document.getElementById('alliances-global-alert');
  const alertText = document.getElementById('alliances-global-alert-text');
  const alertClose = document.getElementById('alliances-global-alert-close');

  // Controles de listado y filtros
  const statusTabs = root.querySelectorAll<HTMLButtonElement>('[data-alliance-status-tab]');
  const searchInput = document.getElementById('alliances-search-input') as HTMLInputElement | null;
  const activeFilter = document.getElementById('alliances-active-filter') as HTMLSelectElement | null;
  const loadingBox = document.getElementById('alliances-list-loading');
  const errorBox = document.getElementById('alliances-list-error');
  const errorText = document.getElementById('alliances-list-error-text');
  const retryBtn = document.getElementById('alliances-retry-btn');
  const emptyBox = document.getElementById('alliances-list-empty');
  const emptyNewBtn = document.getElementById('alliances-empty-new-btn');
  const seedDefaultsBtn = document.getElementById('alliances-seed-defaults-btn') as HTMLButtonElement | null;
  const tableContainer = document.getElementById('alliances-table-container');
  const tableBody = document.getElementById('alliances-table-tbody');
  const summaryCount = document.getElementById('alliances-summary-count');

  // Vista previa en vivo
  const previewStage = document.getElementById('alliance-live-preview-stage');
  const previewImg = document.getElementById('alliance-live-preview-img') as HTMLImageElement | null;
  const previewName = document.getElementById('alliance-live-preview-name');
  const previewMetrics = document.getElementById('alliance-live-preview-metrics');
  const previewHoverToggle = document.getElementById(
    'alliance-preview-hover-toggle',
  ) as HTMLInputElement | null;

  // Formulario editor
  const newTopBtn = document.getElementById('alliances-new-top-btn');
  const resetFormBtn = document.getElementById('alliance-reset-form-btn');
  const form = document.getElementById('alliance-editor-form') as HTMLFormElement | null;
  const modeKicker = document.getElementById('alliance-form-mode-kicker');
  const formHeading = document.getElementById('alliance-form-heading');
  const formStatusBadge = document.getElementById('alliance-form-status-badge');
  const idInput = document.getElementById('alliance-id-input') as HTMLInputElement | null;
  const nameInput = document.getElementById('alliance-name-input') as HTMLInputElement | null;
  const slugInput = document.getElementById('alliance-slug-input') as HTMLInputElement | null;
  const websiteInput = document.getElementById('alliance-website-input') as HTMLInputElement | null;
  const logoFileInput = document.getElementById('alliance-logo-file-input') as HTMLInputElement | null;
  const logoUrlInput = document.getElementById('alliance-logo-url-input') as HTMLInputElement | null;
  const uploadStatus = document.getElementById('alliance-upload-status');
  const scaleRange = document.getElementById('alliance-scale-range') as HTMLInputElement | null;
  const scaleNumber = document.getElementById('alliance-scale-number') as HTMLInputElement | null;
  const brightnessRange = document.getElementById(
    'alliance-brightness-range',
  ) as HTMLInputElement | null;
  const brightnessNumber = document.getElementById(
    'alliance-brightness-number',
  ) as HTMLInputElement | null;
  const resetCalibrationBtn = document.getElementById('alliance-reset-calibration-btn');
  const orderInput = document.getElementById('alliance-order-input') as HTMLInputElement | null;
  const activeCheckbox = document.getElementById(
    'alliance-active-checkbox',
  ) as HTMLInputElement | null;
  const awaitingReviewBanner = document.getElementById('alliance-awaiting-review-banner');

  // Botones de acción editorial
  const publishBtn = document.getElementById('alliance-publish-btn') as HTMLButtonElement | null;
  const saveBtn = document.getElementById('alliance-save-btn') as HTMLButtonElement | null;
  const submitReviewBtn = document.getElementById(
    'alliance-submit-review-btn',
  ) as HTMLButtonElement | null;
  const rejectBtn = document.getElementById('alliance-reject-btn') as HTMLButtonElement | null;
  const archiveBtn = document.getElementById('alliance-archive-btn') as HTMLButtonElement | null;
  const restoreBtn = document.getElementById('alliance-restore-btn') as HTMLButtonElement | null;

  // Historial y modales
  const auditListBox = document.getElementById('alliances-audit-list');
  const rejectModal = document.getElementById('alliance-reject-modal') as HTMLDialogElement | null;
  const rejectCommentInput = document.getElementById(
    'alliance-reject-comment-input',
  ) as HTMLTextAreaElement | null;
  const rejectError = document.getElementById('alliance-reject-error');
  const rejectConfirmBtn = document.getElementById(
    'alliance-reject-confirm-btn',
  ) as HTMLButtonElement | null;

  const deleteModal = document.getElementById('alliance-delete-modal') as HTMLDialogElement | null;
  const deleteModalText = document.getElementById('alliance-delete-modal-text');
  const deleteConfirmBtn = document.getElementById(
    'alliance-delete-confirm-btn',
  ) as HTMLButtonElement | null;

  // Estado local
  let alliances: CmsAllianceRow[] = [];
  let selectedAlliance: CmsAllianceRow | null = null;
  let currentStatusFilter = '';
  let currentActiveFilter = '';
  let currentSearch = '';
  let slugManuallyEdited = false;
  let isBusy = false;
  let pendingDeleteAlliance: CmsAllianceRow | null = null;
  let searchDebounceTimer: number | undefined;

  function showAlert(message: string, variant: 'success' | 'error' | 'info' = 'info'): void {
    if (!alertBox || !alertText) return;
    const classesByVariant = {
      success: 'border-unicode/40 bg-unicode/10 text-unicode',
      error: 'border-red-500/40 bg-red-500/10 text-red-300',
      info: 'border-zinc-700 bg-zinc-900 text-zinc-200',
    };
    alertBox.className = `rounded-2xl border p-4 text-sm flex items-start justify-between gap-3 ${classesByVariant[variant]}`;
    alertText.textContent = message;
  }

  function hideAlert(): void {
    alertBox?.classList.add('hidden');
  }

  function setBusy(busy: boolean): void {
    isBusy = busy;
    [publishBtn, saveBtn, submitReviewBtn, rejectBtn, archiveBtn, restoreBtn].forEach((btn) => {
      if (btn) btn.disabled = busy;
    });
  }

  function syncLivePreview(): void {
    const nameVal = nameInput?.value.trim() || 'Nueva Alianza';
    const logoVal = logoUrlInput?.value.trim() || DEFAULT_PREVIEW_LOGO;
    const scaleRaw = Number(scaleNumber?.value ?? 1);
    const scale = Number.isFinite(scaleRaw)
      ? Math.min(3.5, Math.max(0.5, Math.round(scaleRaw * 100) / 100))
      : 1;
    const brightnessRaw = Number(brightnessNumber?.value ?? 200);
    const brightness = Number.isFinite(brightnessRaw)
      ? Math.min(300, Math.max(50, Math.round(brightnessRaw)))
      : 200;

    if (previewName) previewName.textContent = nameVal;
    if (previewMetrics) {
      previewMetrics.textContent = `Escala ${scale.toFixed(2)}x · Brillo ${brightness}%`;
    }
    if (previewImg) {
      if (previewImg.getAttribute('src') !== logoVal) {
        previewImg.setAttribute('src', logoVal);
      }
      previewImg.style.setProperty('--preview-scale', String(scale));
      previewImg.style.setProperty('--preview-hover-scale', (scale * 1.1).toFixed(2));
      previewImg.style.setProperty('--preview-brightness', `${brightness}%`);
    }
  }

  function updateEditorialButtons(): void {
    const isEdit = Boolean(selectedAlliance);
    const status: CmsContentStatus = selectedAlliance?.status ?? 'draft';
    const isDelegateLockedInReview =
      isEdit && status === 'pending_review' && actorRole === 'delegate' && !canApproveReviews;

    awaitingReviewBanner?.classList.toggle('hidden', !isDelegateLockedInReview);

    if (saveBtn) {
      saveBtn.textContent = isEdit ? 'Guardar cambios' : 'Guardar borrador';
    }

    if (publishBtn) {
      const canShowPublish =
        canPublishDirect && !isDelegateLockedInReview && status !== 'published';
      publishBtn.classList.toggle('hidden', !canShowPublish);
      publishBtn.textContent =
        isEdit && status === 'pending_review' ? 'Aprobar y publicar' : 'Publicar directamente';
    }

    if (submitReviewBtn) {
      const canShowSubmitReview = !isEdit || status === 'draft';
      submitReviewBtn.classList.toggle('hidden', !canShowSubmitReview);
    }

    if (rejectBtn) {
      const canShowReject = isEdit && status === 'pending_review' && canApproveReviews;
      rejectBtn.classList.toggle('hidden', !canShowReject);
    }

    if (archiveBtn) {
      const canShowArchive =
        isEdit && status !== 'archived' && !isDelegateLockedInReview;
      archiveBtn.classList.toggle('hidden', !canShowArchive);
    }

    if (restoreBtn) {
      const canShowRestore = isEdit && status === 'archived';
      restoreBtn.classList.toggle('hidden', !canShowRestore);
    }
  }

  function resetFormToCreate(): void {
    selectedAlliance = null;
    slugManuallyEdited = false;

    if (idInput) idInput.value = '';
    if (nameInput) nameInput.value = '';
    if (slugInput) slugInput.value = '';
    if (websiteInput) websiteInput.value = '';
    if (logoUrlInput) logoUrlInput.value = '';
    if (logoFileInput) logoFileInput.value = '';
    if (scaleRange) scaleRange.value = '1';
    if (scaleNumber) scaleNumber.value = '1.00';
    if (brightnessRange) brightnessRange.value = '200';
    if (brightnessNumber) brightnessNumber.value = '200';
    if (orderInput) {
      const nextOrder =
        alliances.length > 0
          ? Math.max(...alliances.map((item) => item.display_order)) + 1
          : 1;
      orderInput.value = String(nextOrder);
    }
    if (activeCheckbox) activeCheckbox.checked = true;
    if (uploadStatus) {
      uploadStatus.textContent = 'Recomendado: fondo transparente, < 300 KB.';
      uploadStatus.className = 'text-xs text-zinc-400';
    }
    if (modeKicker) modeKicker.textContent = 'Creando registro';
    if (formHeading) formHeading.textContent = 'Nueva organización aliada';
    if (formStatusBadge) formStatusBadge.innerHTML = renderStatusBadgeHtml('draft');
    resetFormBtn?.classList.add('hidden');

    updateEditorialButtons();
    syncLivePreview();
    renderTable();
    void loadAuditLogs();
  }

  function loadAllianceIntoEditor(alliance: CmsAllianceRow): void {
    selectedAlliance = alliance;
    slugManuallyEdited = true;

    if (idInput) idInput.value = alliance.id;
    if (nameInput) nameInput.value = alliance.name;
    if (slugInput) slugInput.value = alliance.slug;
    if (websiteInput) websiteInput.value = alliance.website_url ?? '';
    if (logoUrlInput) logoUrlInput.value = alliance.logo_url;
    if (logoFileInput) logoFileInput.value = '';
    if (scaleRange) scaleRange.value = String(alliance.logo_scale);
    if (scaleNumber) scaleNumber.value = alliance.logo_scale.toFixed(2);
    if (brightnessRange) brightnessRange.value = String(alliance.logo_brightness);
    if (brightnessNumber) brightnessNumber.value = String(alliance.logo_brightness);
    if (orderInput) orderInput.value = String(alliance.display_order);
    if (activeCheckbox) activeCheckbox.checked = alliance.is_active;

    if (modeKicker) modeKicker.textContent = `Editando alianza #${alliance.display_order}`;
    if (formHeading) formHeading.textContent = alliance.name;
    if (formStatusBadge) formStatusBadge.innerHTML = renderStatusBadgeHtml(alliance.status);
    resetFormBtn?.classList.remove('hidden');

    updateEditorialButtons();
    syncLivePreview();
    renderTable();
    void loadAuditLogs(alliance.id);
  }

  function renderTable(): void {
    if (!tableBody) return;

    if (summaryCount) {
      summaryCount.textContent = `${alliances.length} ${
        alliances.length === 1 ? 'organización listada' : 'organizaciones listadas'
      }`;
    }

    tableBody.innerHTML = alliances
      .map((item, idx) => {
        const isSelected = selectedAlliance?.id === item.id;
        const rowHighlight = isSelected
          ? 'bg-unicode/[0.07] border-l-2 border-l-unicode'
          : 'hover:bg-zinc-900/50';
        const canMoveUp = idx > 0;
        const canMoveDown = idx < alliances.length - 1;

        return `<tr class="transition-colors ${rowHighlight}" data-row-id="${escapeHtml(item.id)}">
          <td class="py-3 px-3.5 whitespace-nowrap">
            <div class="inline-flex items-center gap-1.5">
              <span class="inline-flex items-center justify-center min-w-[28px] h-7 px-2 rounded-lg bg-zinc-900 border border-zinc-800 font-mono text-xs text-zinc-200">
                ${item.display_order}
              </span>
              <div class="flex flex-col gap-0.5">
                <button
                  type="button"
                  data-move-dir="up"
                  data-alliance-id="${escapeHtml(item.id)}"
                  ${canMoveUp ? '' : 'disabled'}
                  aria-label="Subir orden de ${escapeHtml(item.name)}"
                  class="text-[10px] leading-none px-1 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed"
                >▲</button>
                <button
                  type="button"
                  data-move-dir="down"
                  data-alliance-id="${escapeHtml(item.id)}"
                  ${canMoveDown ? '' : 'disabled'}
                  aria-label="Bajar orden de ${escapeHtml(item.name)}"
                  class="text-[10px] leading-none px-1 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed"
                >▼</button>
              </div>
            </div>
          </td>
          <td class="py-3 px-3.5">
            <div class="w-16 h-11 rounded-xl bg-[#050505] border border-zinc-800 flex items-center justify-center overflow-hidden p-1.5">
              <img
                src="${escapeHtml(item.logo_url)}"
                alt="${escapeHtml(item.name)}"
                loading="lazy"
                class="max-h-8 w-auto object-contain opacity-75 grayscale contrast-125"
                style="transform: scale(${Math.min(1.6, Math.max(0.7, item.logo_scale))}); filter: grayscale(100%) brightness(${item.logo_brightness}%) contrast(1.25);"
              />
            </div>
          </td>
          <td class="py-3 px-3.5 min-w-[160px]">
            <div class="font-semibold text-white leading-snug">${escapeHtml(item.name)}</div>
            <div class="text-[11px] font-mono text-zinc-500 flex items-center gap-2 mt-0.5">
              <span>${escapeHtml(item.slug)}</span>
              ${
                item.website_url
                  ? `<a href="${escapeHtml(item.website_url)}" target="_blank" rel="noopener noreferrer" class="text-unicode hover:underline">↗ web</a>`
                  : ''
              }
            </div>
          </td>
          <td class="py-3 px-3.5 whitespace-nowrap">
            <div class="text-xs font-mono text-zinc-300">${item.logo_scale.toFixed(2)}x · ${item.logo_brightness}%</div>
            <button
              type="button"
              data-toggle-active="${escapeHtml(item.id)}"
              class="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border cursor-pointer transition-colors ${
                item.is_active
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                  : 'bg-zinc-900 text-zinc-500 border-zinc-800 hover:text-zinc-300'
              }"
            >
              <span>${item.is_active ? '● Vigente' : '○ Inactiva'}</span>
            </button>
          </td>
          <td class="py-3 px-3.5 whitespace-nowrap">
            ${renderStatusBadgeHtml(item.status)}
          </td>
          <td class="py-3 px-3.5 whitespace-nowrap text-right">
            <div class="inline-flex items-center justify-end gap-1.5">
              <button
                type="button"
                data-edit-alliance="${escapeHtml(item.id)}"
                class="px-3 py-1.5 rounded-full text-xs font-semibold bg-zinc-900 hover:bg-zinc-800 text-zinc-200 hover:text-white border border-zinc-700 cursor-pointer transition-colors"
              >
                ${isSelected ? 'Editando' : 'Editar'}
              </button>
              ${
                canHardDelete
                  ? `<button
                      type="button"
                      data-delete-alliance="${escapeHtml(item.id)}"
                      aria-label="Eliminar ${escapeHtml(item.name)}"
                      class="px-2.5 py-1.5 rounded-full text-xs font-semibold bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 cursor-pointer transition-colors"
                    >
                      Eliminar
                    </button>`
                  : ''
              }
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  async function loadAuditLogs(entityId?: string): Promise<void> {
    if (!auditListBox) return;
    try {
      const params = new URLSearchParams({
        entity_type: 'cms_alliances',
        pageSize: '8',
      });
      if (entityId) params.set('entity_id', entityId);

      const response = await fetch(`/api/cms/audit-logs?${params.toString()}`);
      if (!response.ok) {
        auditListBox.innerHTML =
          '<p class="text-xs text-zinc-500">El historial detallado está disponible para Dirección RRPP, DCC y Admin.</p>';
        return;
      }

      const payload = (await response.json()) as AuditLogsApiResponse;
      const logs = payload.data ?? [];
      if (logs.length === 0) {
        auditListBox.innerHTML =
          '<p class="text-xs text-zinc-500">Sin movimientos registrados todavía.</p>';
        return;
      }

      auditListBox.innerHTML = logs
        .map((entry) => {
          const actionLabel = AUDIT_ACTION_LABELS[entry.action] ?? entry.action;
          const title =
            typeof entry.metadata?.title === 'string' ? entry.metadata.title : null;
          const comment =
            typeof entry.metadata?.review_comment === 'string'
              ? entry.metadata.review_comment
              : null;

          return `<div class="rounded-xl bg-zinc-950/70 border border-zinc-800/80 p-3 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="font-semibold text-white text-xs">${escapeHtml(actionLabel)}${
                title ? ` · <span class="text-zinc-300 font-normal">${escapeHtml(title)}</span>` : ''
              }</span>
              <time class="text-[11px] text-zinc-500">${escapeHtml(formatLimaDate(entry.created_at))}</time>
            </div>
            ${
              comment
                ? `<p class="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5">“${escapeHtml(comment)}”</p>`
                : ''
            }
            <div class="text-[11px] text-zinc-500">Por <span class="text-zinc-300">${escapeHtml(entry.actor_email)}</span></div>
          </div>`;
        })
        .join('');
    } catch {
      auditListBox.innerHTML =
        '<p class="text-xs text-zinc-500">No se pudo consultar el historial de auditoría.</p>';
    }
  }

  async function fetchAlliances(): Promise<void> {
    loadingBox?.classList.remove('hidden');
    errorBox?.classList.add('hidden');
    emptyBox?.classList.add('hidden');
    tableContainer?.classList.add('hidden');

    try {
      const params = new URLSearchParams({ pageSize: '100' });
      if (currentStatusFilter) params.set('status', currentStatusFilter);
      if (currentActiveFilter) params.set('is_active', currentActiveFilter);
      if (currentSearch) params.set('search', currentSearch);

      const response = await fetch(`/api/cms/alliances?${params.toString()}`);
      const payload = (await response.json()) as AlliancesListApiResponse;

      if (!response.ok) {
        throw new Error(extractApiError(payload, 'No se pudo obtener el listado de alianzas.'));
      }

      alliances = payload.data ?? [];
      loadingBox?.classList.add('hidden');

      if (alliances.length === 0) {
        const hasAnyFilter = Boolean(
          currentStatusFilter || currentActiveFilter || currentSearch,
        );
        if (seedDefaultsBtn) {
          seedDefaultsBtn.classList.toggle('hidden', hasAnyFilter);
        }
        emptyBox?.classList.remove('hidden');
      } else {
        tableContainer?.classList.remove('hidden');
        renderTable();
      }

      if (!selectedAlliance && orderInput) {
        const nextOrder =
          alliances.length > 0
            ? Math.max(...alliances.map((item) => item.display_order)) + 1
            : 1;
        orderInput.value = String(nextOrder);
      } else if (selectedAlliance) {
        const refreshed = alliances.find((item) => item.id === selectedAlliance?.id);
        if (refreshed) {
          loadAllianceIntoEditor(refreshed);
        }
      }
    } catch (err) {
      loadingBox?.classList.add('hidden');
      errorBox?.classList.remove('hidden');
      if (errorText) {
        errorText.textContent =
          err instanceof Error ? err.message : 'Error al cargar organizaciones aliadas.';
      }
    }
  }

  function collectFormPayload() {
    const name = nameInput?.value.trim() ?? '';
    const slug = slugInput?.value.trim() || toSlug(name);
    const logo_url = logoUrlInput?.value.trim() ?? '';
    const websiteRaw = websiteInput?.value.trim() ?? '';
    const logo_scale = Number(scaleNumber?.value ?? 1);
    const logo_brightness = Number(brightnessNumber?.value ?? 200);
    const display_order = Number(orderInput?.value ?? 0);
    const is_active = Boolean(activeCheckbox?.checked ?? true);

    return {
      name,
      slug,
      logo_url,
      website_url: websiteRaw || null,
      logo_scale,
      logo_brightness,
      display_order,
      is_active,
    };
  }

  async function saveOrTransitionAlliance(
    intent: 'save' | 'publish' | 'submit_review' | 'archive' | 'restore',
  ): Promise<void> {
    if (isBusy) return;
    hideAlert();

    const basePayload = collectFormPayload();
    if (!basePayload.name) {
      showAlert('Ingresa el nombre oficial de la organización aliada.', 'error');
      nameInput?.focus();
      return;
    }
    if (!basePayload.logo_url) {
      showAlert('Sube un logotipo (PNG/WebP) o ingresa una URL de logotipo válida.', 'error');
      logoUrlInput?.focus();
      return;
    }

    setBusy(true);
    try {
      if (!selectedAlliance) {
        const initialStatus: CmsContentStatus =
          intent === 'publish'
            ? 'published'
            : intent === 'submit_review'
              ? 'pending_review'
              : 'draft';

        const createRes = await fetch('/api/cms/alliances', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...basePayload, status: initialStatus }),
        });
        const createData = (await createRes.json()) as AllianceSingleApiResponse;

        if (!createRes.ok || !createData.data) {
          throw new Error(extractApiError(createData, 'No se pudo crear la alianza.'));
        }

        selectedAlliance = createData.data;
        showAlert(
          initialStatus === 'published'
            ? `Alianza "${createData.data.name}" creada y publicada en el carrusel del Home.`
            : initialStatus === 'pending_review'
              ? `Alianza "${createData.data.name}" creada y enviada a revisión.`
              : `Borrador "${createData.data.name}" guardado correctamente.`,
          'success',
        );
        await fetchAlliances();
        loadAllianceIntoEditor(createData.data);
        return;
      }

      // 1. Guardar metadatos/calibración actualizados primero
      const patchRes = await fetch(`/api/cms/alliances/${selectedAlliance.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(basePayload),
      });
      const patchData = (await patchRes.json()) as AllianceSingleApiResponse;
      if (!patchRes.ok || !patchData.data) {
        throw new Error(extractApiError(patchData, 'No se pudieron guardar los cambios.'));
      }

      let latest = patchData.data;

      // 2. Si además solicitó transición de estado editorial, ejecutarla
      const targetStatusMap: Partial<Record<typeof intent, CmsContentStatus>> = {
        publish: 'published',
        submit_review: 'pending_review',
        archive: 'archived',
        restore: 'draft',
      };
      const targetStatus = targetStatusMap[intent];

      if (targetStatus && latest.status !== targetStatus) {
        const statusRes = await fetch(`/api/cms/alliances/${latest.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: targetStatus }),
        });
        const statusData = (await statusRes.json()) as AllianceSingleApiResponse;
        if (!statusRes.ok || !statusData.data) {
          throw new Error(
            extractApiError(statusData, 'Se guardaron los datos, pero falló el cambio de estado.'),
          );
        }
        latest = statusData.data;
      }

      showAlert(
        intent === 'publish'
          ? `Alianza "${latest.name}" publicada en el carrusel del Home.`
          : intent === 'submit_review'
            ? `Alianza "${latest.name}" enviada a revisión.`
            : intent === 'archive'
              ? `Alianza "${latest.name}" archivada y retirada del Home.`
              : intent === 'restore'
                ? `Alianza "${latest.name}" restaurada a borrador.`
                : `Cambios guardados en "${latest.name}".`,
        'success',
      );

      await fetchAlliances();
      loadAllianceIntoEditor(latest);
    } catch (err) {
      showAlert(
        err instanceof Error ? err.message : 'Ocurrió un error al procesar la alianza.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  }

  // Eventos de sincronización Nombre -> Slug y Vista Previa
  nameInput?.addEventListener('input', () => {
    if (!slugManuallyEdited && slugInput) {
      slugInput.value = toSlug(nameInput.value);
    }
    syncLivePreview();
  });

  slugInput?.addEventListener('input', () => {
    slugManuallyEdited = Boolean(slugInput.value.trim());
  });

  logoUrlInput?.addEventListener('input', syncLivePreview);

  previewHoverToggle?.addEventListener('change', () => {
    if (previewStage) {
      previewStage.dataset.forceHover = String(previewHoverToggle.checked);
    }
  });

  // Sincronización bidireccional de Sliders y Números
  scaleRange?.addEventListener('input', () => {
    if (scaleNumber) scaleNumber.value = Number(scaleRange.value).toFixed(2);
    syncLivePreview();
  });

  scaleNumber?.addEventListener('input', () => {
    const val = Number(scaleNumber.value);
    if (Number.isFinite(val) && scaleRange) {
      scaleRange.value = String(Math.min(3.5, Math.max(0.5, val)));
    }
    syncLivePreview();
  });

  brightnessRange?.addEventListener('input', () => {
    if (brightnessNumber) brightnessNumber.value = brightnessRange.value;
    syncLivePreview();
  });

  brightnessNumber?.addEventListener('input', () => {
    const val = Number(brightnessNumber.value);
    if (Number.isFinite(val) && brightnessRange) {
      brightnessRange.value = String(Math.min(300, Math.max(50, Math.round(val))));
    }
    syncLivePreview();
  });

  root.querySelectorAll<HTMLButtonElement>('[data-scale-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.scalePreset || '1.00';
      if (scaleNumber) scaleNumber.value = val;
      if (scaleRange) scaleRange.value = val;
      syncLivePreview();
    });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-brightness-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.brightnessPreset || '200';
      if (brightnessNumber) brightnessNumber.value = val;
      if (brightnessRange) brightnessRange.value = val;
      syncLivePreview();
    });
  });

  resetCalibrationBtn?.addEventListener('click', () => {
    if (scaleNumber) scaleNumber.value = '1.00';
    if (scaleRange) scaleRange.value = '1';
    if (brightnessNumber) brightnessNumber.value = '200';
    if (brightnessRange) brightnessRange.value = '200';
    syncLivePreview();
  });

  // Subida de logotipo a Supabase Storage (`alliances-logos`)
  logoFileInput?.addEventListener('change', async () => {
    const file = logoFileInput.files?.[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      showAlert('El logotipo supera el límite máximo de 2 MB para alliances-logos.', 'error');
      logoFileInput.value = '';
      return;
    }

    if (uploadStatus) {
      uploadStatus.textContent = `Subiendo "${file.name}" a alliances-logos...`;
      uploadStatus.className = 'text-xs text-unicode animate-pulse';
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('bucket', 'alliances-logos');
    formData.append('area', 'RRPP');

    try {
      const res = await fetch('/api/cms/media/upload', {
        method: 'POST',
        body: formData,
      });
      const payload = (await res.json()) as MediaUploadApiResponse;

      if (!res.ok || !payload.data?.publicUrl) {
        throw new Error(extractApiError(payload, 'No se pudo subir el logotipo a Storage.'));
      }

      if (logoUrlInput) {
        logoUrlInput.value = payload.data.publicUrl;
      }
      const sizeKb = Math.round(payload.data.size / 1024);
      if (uploadStatus) {
        uploadStatus.textContent = `Subido (${sizeKb} KB · ${payload.data.mimeType.replace('image/', '').toUpperCase()}).`;
        uploadStatus.className =
          sizeKb <= 300 ? 'text-xs text-unicode font-medium' : 'text-xs text-amber-300';
      }
      syncLivePreview();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al subir el archivo.';
      if (uploadStatus) {
        uploadStatus.textContent = msg;
        uploadStatus.className = 'text-xs text-red-400';
      }
      showAlert(msg, 'error');
    } finally {
      logoFileInput.value = '';
    }
  });

  // Acciones del formulario
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveOrTransitionAlliance('save');
  });

  publishBtn?.addEventListener('click', () => void saveOrTransitionAlliance('publish'));
  submitReviewBtn?.addEventListener('click', () => void saveOrTransitionAlliance('submit_review'));
  archiveBtn?.addEventListener('click', () => void saveOrTransitionAlliance('archive'));
  restoreBtn?.addEventListener('click', () => void saveOrTransitionAlliance('restore'));

  newTopBtn?.addEventListener('click', () => {
    resetFormToCreate();
    nameInput?.focus();
  });
  emptyNewBtn?.addEventListener('click', () => {
    resetFormToCreate();
    nameInput?.focus();
  });
  resetFormBtn?.addEventListener('click', resetFormToCreate);
  alertClose?.addEventListener('click', hideAlert);
  retryBtn?.addEventListener('click', () => void fetchAlliances());

  // Importar los 7 logos base actuales del Home cuando la tabla está vacía
  seedDefaultsBtn?.addEventListener('click', async () => {
    if (isBusy) return;
    setBusy(true);
    seedDefaultsBtn.disabled = true;
    hideAlert();

    try {
      const initialStatus: CmsContentStatus = canPublishDirect ? 'published' : 'draft';
      for (const item of DEFAULT_HOME_ALLIANCES) {
        const res = await fetch('/api/cms/alliances', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...item,
            website_url: null,
            is_active: true,
            status: initialStatus,
          }),
        });
        if (!res.ok && res.status !== 409) {
          const payload = await res.json();
          throw new Error(extractApiError(payload, `Error al importar ${item.name}.`));
        }
      }

      showAlert(
        'Se importaron los 7 logotipos base del Home con su calibración visual original.',
        'success',
      );
      await fetchAlliances();
      void loadAuditLogs();
    } catch (err) {
      showAlert(
        err instanceof Error ? err.message : 'No se pudieron importar los logos base.',
        'error',
      );
    } finally {
      setBusy(false);
      seedDefaultsBtn.disabled = false;
    }
  });

  // Devolución a borrador con comentario obligatorio
  rejectBtn?.addEventListener('click', () => {
    if (!selectedAlliance || !rejectModal) return;
    if (rejectCommentInput) rejectCommentInput.value = '';
    rejectError?.classList.add('hidden');
    rejectModal.showModal();
  });

  rejectConfirmBtn?.addEventListener('click', async () => {
    if (!selectedAlliance || isBusy) return;
    const comment = rejectCommentInput?.value.trim() ?? '';
    if (comment.length < 5) {
      if (rejectError) {
        rejectError.textContent = 'Ingresa una observación de al menos 5 caracteres.';
        rejectError.classList.remove('hidden');
      }
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/cms/alliances/${selectedAlliance.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'draft', review_comment: comment }),
      });
      const payload = (await res.json()) as AllianceSingleApiResponse;
      if (!res.ok || !payload.data) {
        throw new Error(extractApiError(payload, 'No se pudo devolver la alianza a borrador.'));
      }

      rejectModal?.close();
      showAlert(`Alianza "${payload.data.name}" devuelta a borrador con observaciones.`, 'info');
      await fetchAlliances();
      loadAllianceIntoEditor(payload.data);
    } catch (err) {
      if (rejectError) {
        rejectError.textContent =
          err instanceof Error ? err.message : 'Error al procesar devolución.';
        rejectError.classList.remove('hidden');
      }
    } finally {
      setBusy(false);
    }
  });

  // Delegación de eventos en la tabla (Editar, Vigencia, Reordenar, Eliminar)
  tableBody?.addEventListener('click', async (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const editBtn = target.closest<HTMLButtonElement>('[data-edit-alliance]');
    if (editBtn) {
      const found = alliances.find((item) => item.id === editBtn.dataset.editAlliance);
      if (found) loadAllianceIntoEditor(found);
      return;
    }

    const toggleBtn = target.closest<HTMLButtonElement>('[data-toggle-active]');
    if (toggleBtn && !isBusy) {
      const found = alliances.find((item) => item.id === toggleBtn.dataset.toggleActive);
      if (!found) return;

      setBusy(true);
      try {
        const res = await fetch(`/api/cms/alliances/${found.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_active: !found.is_active }),
        });
        const payload = (await res.json()) as AllianceSingleApiResponse;
        if (!res.ok) {
          throw new Error(extractApiError(payload, 'No se pudo cambiar la vigencia.'));
        }
        await fetchAlliances();
      } catch (err) {
        showAlert(err instanceof Error ? err.message : 'Error al actualizar vigencia.', 'error');
      } finally {
        setBusy(false);
      }
      return;
    }

    const moveBtn = target.closest<HTMLButtonElement>('[data-move-dir]');
    if (moveBtn && !isBusy) {
      const id = moveBtn.dataset.allianceId;
      const dir = moveBtn.dataset.moveDir;
      const index = alliances.findIndex((item) => item.id === id);
      const swapIndex = dir === 'up' ? index - 1 : index + 1;
      if (index < 0 || swapIndex < 0 || swapIndex >= alliances.length) return;

      const currentItem = alliances[index];
      const neighborItem = alliances[swapIndex];
      const newCurrentOrder =
        currentItem.display_order === neighborItem.display_order
          ? dir === 'up'
            ? Math.max(0, currentItem.display_order - 1)
            : currentItem.display_order + 1
          : neighborItem.display_order;
      const newNeighborOrder =
        currentItem.display_order === neighborItem.display_order
          ? currentItem.display_order
          : currentItem.display_order;

      setBusy(true);
      try {
        const [r1, r2] = await Promise.all([
          fetch(`/api/cms/alliances/${currentItem.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ display_order: newCurrentOrder }),
          }),
          fetch(`/api/cms/alliances/${neighborItem.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ display_order: newNeighborOrder }),
          }),
        ]);
        if (!r1.ok || !r2.ok) {
          throw new Error('No se pudo actualizar el orden de visualización.');
        }
        await fetchAlliances();
      } catch (err) {
        showAlert(err instanceof Error ? err.message : 'Error al reordenar alianzas.', 'error');
      } finally {
        setBusy(false);
      }
      return;
    }

    const deleteBtn = target.closest<HTMLButtonElement>('[data-delete-alliance]');
    if (deleteBtn && canHardDelete) {
      const found = alliances.find((item) => item.id === deleteBtn.dataset.deleteAlliance);
      if (!found || !deleteModal) return;
      pendingDeleteAlliance = found;
      if (deleteModalText) {
        deleteModalText.textContent = `¿Seguro que deseas eliminar permanentemente a "${found.name}" (${found.slug})? Si solo quieres ocultarla del Home, cancela y usa "Vigencia" o "Archivar".`;
      }
      deleteModal.showModal();
    }
  });

  deleteConfirmBtn?.addEventListener('click', async () => {
    if (!pendingDeleteAlliance || isBusy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/cms/alliances/${pendingDeleteAlliance.id}`, {
        method: 'DELETE',
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(extractApiError(payload, 'No se pudo eliminar la alianza.'));
      }
      const deletedId = pendingDeleteAlliance.id;
      const deletedName = pendingDeleteAlliance.name;
      pendingDeleteAlliance = null;
      deleteModal?.close();

      if (selectedAlliance?.id === deletedId) {
        resetFormToCreate();
      }
      showAlert(`Alianza "${deletedName}" eliminada permanentemente.`, 'info');
      await fetchAlliances();
      void loadAuditLogs();
    } catch (err) {
      showAlert(err instanceof Error ? err.message : 'Error al eliminar la alianza.', 'error');
    } finally {
      setBusy(false);
    }
  });

  // Filtros de pestañas, vigencia y búsqueda
  statusTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      currentStatusFilter = tab.dataset.allianceStatusTab ?? '';
      statusTabs.forEach((t) => {
        const active = t === tab;
        t.setAttribute('aria-selected', String(active));
        t.className = active
          ? 'px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer bg-unicode text-black shadow-unicode'
          : 'px-3 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer bg-zinc-900 text-zinc-400 hover:text-white border border-zinc-800';
      });
      void fetchAlliances();
    });
  });

  activeFilter?.addEventListener('change', () => {
    currentActiveFilter = activeFilter.value;
    void fetchAlliances();
  });

  searchInput?.addEventListener('input', () => {
    window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = window.setTimeout(() => {
      currentSearch = searchInput.value.trim();
      void fetchAlliances();
    }, 260);
  });

  // Inicialización
  updateEditorialButtons();
  syncLivePreview();
  void fetchAlliances();
  void loadAuditLogs();
}
