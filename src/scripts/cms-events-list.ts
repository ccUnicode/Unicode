import { toDateInputValue, type CmsEventViewModel } from '../lib/cms/events-ui';
import { getCmsStatusBadgeMeta } from '../lib/cms/navigation';
import type { CmsEditorialStatus } from '../types/cms';

interface EventsListState {
  status: string;
  search: string;
  category: string;
  areaScope: string;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CmsEventsListEnv {
  doc?: Document;
  win?: Window;
  fetchFn?: typeof fetch;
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
  return fallback;
}

function isAbortError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'name' in error &&
      (error as { name?: string }).name === 'AbortError',
  );
}

export function initCmsEventsList(env: CmsEventsListEnv = {}) {
  const doc = env.doc ?? document;
  const win = env.win ?? window;
  const fetchFn = env.fetchFn ?? win.fetch.bind(win);

  function getEl<T extends HTMLElement>(id: string): T | null {
    return doc.getElementById(id) as T | null;
  }

  function createStatusBadgeNode(status: CmsEditorialStatus): HTMLSpanElement {
    const meta = getCmsStatusBadgeMeta(status);
    const badge = doc.createElement('span');
    badge.className = `inline-flex items-center gap-1.5 rounded-full border whitespace-nowrap px-2.5 py-1 text-xs ${meta.badgeClass}`;

    const dot = doc.createElement('span');
    dot.className = `w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotClass}`;
    dot.setAttribute('aria-hidden', 'true');

    const label = doc.createElement('span');
    label.textContent = meta.label;

    badge.append(dot, label);
    return badge;
  }

  const root = getEl('cms-events-list-root');
  if (!root || root.dataset.cmsBound === 'true') return null;
  root.dataset.cmsBound = 'true';

  const canPublish = root.dataset.canPublish === 'true';
  const isGlobal = root.dataset.isGlobal === 'true';
  const userArea = root.dataset.userArea || '';

  const state: EventsListState = {
    status: '',
    search: '',
    category: '',
    areaScope: isGlobal ? '' : userArea,
    page: 1,
    pageSize: 15,
    totalPages: 1,
  };

  let pendingAction: { eventId: string; targetStatus: CmsEditorialStatus } | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let latestRequestId = 0;
  let activeController: AbortController | null = null;

  const loadingEl = getEl('events-list-loading');
  const errorEl = getEl('events-list-error');
  const errorTextEl = getEl('events-list-error-text');
  const emptyEl = getEl('events-list-empty');
  const tableContainer = getEl('events-table-container');
  const tbody = getEl('events-table-tbody');
  const summaryEl = getEl('events-pagination-summary');
  const prevBtn = getEl<HTMLButtonElement>('events-prev-page');
  const nextBtn = getEl<HTMLButtonElement>('events-next-page');
  const actionModal = getEl<HTMLDialogElement>('events-action-modal');
  const actionModalText = getEl('events-action-modal-text');
  const actionConfirmBtn = getEl<HTMLButtonElement>('events-action-confirm-btn');

  function setViewState(view: 'loading' | 'error' | 'empty' | 'table'): void {
    loadingEl?.classList.toggle('hidden', view !== 'loading');
    errorEl?.classList.toggle('hidden', view !== 'error');
    emptyEl?.classList.toggle('hidden', view !== 'empty');
    tableContainer?.classList.toggle('hidden', view !== 'table');
  }

  function renderRows(events: CmsEventViewModel[]): void {
    if (!tbody) return;
    tbody.innerHTML = '';

    for (const ev of events) {
      const tr = doc.createElement('tr');
      tr.className = 'hover:bg-zinc-900/40 transition-colors';

      // Column 1: Thumbnail + Title
      const tdEvent = doc.createElement('td');
      tdEvent.className = 'py-3.5 px-4';
      const wrapper = doc.createElement('div');
      wrapper.className = 'flex items-center gap-3 min-w-[220px]';

      const thumb = doc.createElement('img');
      thumb.src = ev.thumbnail_url || '/logos/logo-unicode.webp';
      thumb.alt = ev.title;
      thumb.className = 'w-14 h-9 rounded-lg object-cover border border-zinc-800 bg-zinc-900 shrink-0';
      thumb.loading = 'lazy';

      const textBox = doc.createElement('div');
      textBox.className = 'min-w-0';
      const titleLink = doc.createElement('a');
      titleLink.href = `/admin/events/${ev.id}`;
      titleLink.className =
        'font-semibold text-white hover:text-unicode transition-colors block truncate max-w-xs';
      titleLink.textContent = ev.title;

      const slugSub = doc.createElement('span');
      slugSub.className = 'text-xs text-zinc-500 block truncate max-w-xs';
      slugSub.textContent = ev.slug;

      textBox.append(titleLink, slugSub);
      wrapper.append(thumb, textBox);
      tdEvent.appendChild(wrapper);

      // Column 2: Area
      const tdArea = doc.createElement('td');
      tdArea.className = 'py-3.5 px-4 whitespace-nowrap';
      const areaPill = doc.createElement('span');
      areaPill.className =
        'px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-xs font-bold text-zinc-300';
      areaPill.textContent = ev.area_scope;
      tdArea.appendChild(areaPill);

      // Column 3: Category
      const tdCategory = doc.createElement('td');
      tdCategory.className = 'py-3.5 px-4 text-zinc-300 whitespace-nowrap';
      tdCategory.textContent = ev.category;

      // Column 4: Date
      const tdDate = doc.createElement('td');
      tdDate.className = 'py-3.5 px-4 text-zinc-400 whitespace-nowrap';
      tdDate.textContent = ev.display_date || toDateInputValue(ev.event_date) || '—';

      // Column 5: Editorial Status
      const tdStatus = doc.createElement('td');
      tdStatus.className = 'py-3.5 px-4 whitespace-nowrap';
      tdStatus.appendChild(createStatusBadgeNode(ev.status));

      // Column 6: Actions
      const tdActions = doc.createElement('td');
      tdActions.className = 'py-3.5 px-4 text-right whitespace-nowrap';
      const actionGroup = doc.createElement('div');
      actionGroup.className = 'inline-flex items-center justify-end gap-2';

      if (canPublish && ev.status === 'pending_review') {
        const approveBtn = doc.createElement('button');
        approveBtn.type = 'button';
        approveBtn.textContent = 'Aprobar';
        approveBtn.className =
          'px-3 py-1 rounded-full text-xs font-bold bg-unicode text-black hover:bg-unicode-light transition-colors cursor-pointer';
        approveBtn.addEventListener('click', () => {
          pendingAction = { eventId: ev.id, targetStatus: 'published' };
          if (actionModalText) {
            actionModalText.textContent = `¿Deseas aprobar y publicar "${ev.title}" en la web pública?`;
          }
          actionModal?.showModal();
          doc.body.style.overflow = 'hidden';
        });
        actionGroup.appendChild(approveBtn);
      }

      if (canPublish && ev.status === 'published') {
        const archiveBtn = doc.createElement('button');
        archiveBtn.type = 'button';
        archiveBtn.textContent = 'Archivar';
        archiveBtn.className =
          'px-3 py-1 rounded-full text-xs font-semibold border border-zinc-700 text-zinc-300 hover:border-zinc-500 hover:text-white transition-colors cursor-pointer';
        archiveBtn.addEventListener('click', () => {
          pendingAction = { eventId: ev.id, targetStatus: 'archived' };
          if (actionModalText) {
            actionModalText.textContent = `¿Deseas archivar "${ev.title}"? Se retirará de la cartelera activa.`;
          }
          actionModal?.showModal();
          doc.body.style.overflow = 'hidden';
        });
        actionGroup.appendChild(archiveBtn);
      }

      const editLink = doc.createElement('a');
      editLink.href = `/admin/events/${ev.id}`;
      editLink.textContent = 'Editar';
      editLink.className =
        'px-3 py-1 rounded-full text-xs font-semibold border border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-unicode/50 hover:text-unicode transition-colors';
      actionGroup.appendChild(editLink);

      tdActions.appendChild(actionGroup);
      tr.append(tdEvent, tdArea, tdCategory, tdDate, tdStatus, tdActions);
      tbody.appendChild(tr);
    }
  }

  async function fetchEvents(): Promise<void> {
    latestRequestId += 1;
    const requestId = latestRequestId;

    activeController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeController = controller;

    const requestPage = state.page;
    setViewState('loading');

    const params = new URLSearchParams();
    params.set('page', String(requestPage));
    params.set('pageSize', String(state.pageSize));
    if (state.status) params.set('status', state.status);
    if (state.search) params.set('search', state.search);
    if (state.category) params.set('category', state.category);
    if (state.areaScope) params.set('area_scope', state.areaScope);

    try {
      const response = await fetchFn(
        `/api/cms/events?${params.toString()}`,
        controller ? { signal: controller.signal } : undefined,
      );
      if (requestId !== latestRequestId) return;

      const json = await response.json();
      if (requestId !== latestRequestId) return;

      if (!response.ok || !Array.isArray(json?.data)) {
        throw new Error(
          extractApiErrorMessage(json, 'Error al obtener la lista de eventos.'),
        );
      }

      const events = json.data as CmsEventViewModel[];
      const total = Number(json?.pagination?.total ?? events.length);
      state.totalPages = Math.max(1, Number(json?.pagination?.totalPages ?? 1));

      if (events.length === 0) {
        setViewState('empty');
        return;
      }

      renderRows(events);
      if (summaryEl) {
        summaryEl.textContent = `Página ${requestPage} de ${state.totalPages} (${total} evento${total === 1 ? '' : 's'})`;
      }
      if (prevBtn) prevBtn.disabled = requestPage <= 1;
      if (nextBtn) nextBtn.disabled = requestPage >= state.totalPages;

      setViewState('table');
    } catch (error) {
      if (requestId !== latestRequestId || isAbortError(error)) {
        return;
      }
      if (errorTextEl) {
        errorTextEl.textContent =
          error instanceof Error ? error.message : 'Error de conexión al cargar eventos.';
      }
      setViewState('error');
    }
  }

  doc.querySelectorAll<HTMLButtonElement>('[data-status-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      state.status = tabBtn.dataset.statusTab || '';
      state.page = 1;

      doc.querySelectorAll<HTMLButtonElement>('[data-status-tab]').forEach((btn) => {
        const isSelected = btn === tabBtn;
        btn.setAttribute('aria-selected', String(isSelected));
        btn.className = isSelected
          ? 'px-4 py-2 rounded-full text-xs font-semibold border transition-all cursor-pointer bg-unicode text-black border-unicode shadow-unicode-sm'
          : 'px-4 py-2 rounded-full text-xs font-semibold border transition-all cursor-pointer bg-[#0F0F0F] text-zinc-400 border-zinc-800 hover:text-white hover:border-zinc-700';
      });

      void fetchEvents();
    });
  });

  getEl<HTMLInputElement>('events-search-input')?.addEventListener('input', (e) => {
    const value = (e.currentTarget as HTMLInputElement).value.trim();
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = value;
      state.page = 1;
      void fetchEvents();
    }, 300);
  });

  getEl<HTMLSelectElement>('events-category-filter')?.addEventListener('change', (e) => {
    state.category = (e.currentTarget as HTMLSelectElement).value;
    state.page = 1;
    void fetchEvents();
  });

  getEl<HTMLSelectElement>('events-area-filter')?.addEventListener('change', (e) => {
    state.areaScope = (e.currentTarget as HTMLSelectElement).value;
    state.page = 1;
    void fetchEvents();
  });

  prevBtn?.addEventListener('click', () => {
    if (state.page > 1) {
      state.page -= 1;
      void fetchEvents();
    }
  });

  nextBtn?.addEventListener('click', () => {
    if (state.page < state.totalPages) {
      state.page += 1;
      void fetchEvents();
    }
  });

  getEl('events-retry-btn')?.addEventListener('click', () => {
    void fetchEvents();
  });

  actionConfirmBtn?.addEventListener('click', async () => {
    if (!pendingAction) return;
    actionConfirmBtn.disabled = true;

    try {
      const res = await fetchFn(`/api/cms/events/${pendingAction.eventId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: pendingAction.targetStatus }),
      });
      if (!res.ok) {
        const json = await res.json();
        throw new Error(extractApiErrorMessage(json, 'No se pudo completar la acción.'));
      }
      actionModal?.close();
      pendingAction = null;
      await fetchEvents();
    } catch (error) {
      actionModal?.close();
      if (errorTextEl) {
        errorTextEl.textContent =
          error instanceof Error ? error.message : 'Error al actualizar estado.';
      }
      setViewState('error');
    } finally {
      actionConfirmBtn.disabled = false;
    }
  });

  const initialFetchPromise = fetchEvents();

  return {
    state,
    fetchEvents,
    initialFetchPromise,
  };
}
