/**
 * Controlador de accesibilidad del shell CMS (`CmsLayout.astro`):
 * 1. Saca del orden de tabulación (`inert`, `aria-hidden` y `tabindex="-1"`) los
 *    controles del sidebar móvil cuando está cerrado, lleva el foco al menú al abrir
 *    y lo devuelve al botón disparador al cerrar (incluyendo tecla `Escape`).
 * 2. Ejecuta el cierre de sesión (`POST /api/cms/auth/logout`) navegando a
 *    `/admin/login` únicamente cuando el servidor confirma el cierre (`response.ok`),
 *    mostrando un aviso con opción de reintento si la petición falla.
 */

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([data-cms-tab-locked])';

const ORIG_TABINDEX_ATTR = 'data-cms-orig-tabindex';
const TAB_LOCKED_ATTR = 'data-cms-tab-locked';

export interface CmsShellEnv {
  doc?: Document;
  win?: Window;
  fetchFn?: typeof fetch;
  navigateToLogin?: (url: string) => void;
  isDesktopViewport?: () => boolean;
}

function setSubtreeFocusable(container: HTMLElement, focusable: boolean): void {
  const interactiveContainer = container as HTMLElement & { inert?: boolean };
  interactiveContainer.inert = !focusable;

  if (!focusable) {
    container.setAttribute('aria-hidden', 'true');
    const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    nodes.forEach((node) => {
      const existing = node.getAttribute('tabindex');
      if (existing !== null) {
        node.setAttribute(ORIG_TABINDEX_ATTR, existing);
      }
      node.setAttribute(TAB_LOCKED_ATTR, 'true');
      node.setAttribute('tabindex', '-1');
    });
    return;
  }

  container.removeAttribute('aria-hidden');
  const lockedNodes = container.querySelectorAll<HTMLElement>(`[${TAB_LOCKED_ATTR}]`);
  lockedNodes.forEach((node) => {
    const orig = node.getAttribute(ORIG_TABINDEX_ATTR);
    if (orig !== null) {
      node.setAttribute('tabindex', orig);
      node.removeAttribute(ORIG_TABINDEX_ATTR);
    } else {
      node.removeAttribute('tabindex');
    }
    node.removeAttribute(TAB_LOCKED_ATTR);
  });
}

async function readLogoutErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as {
      error?: string | { message?: string };
      message?: string;
    };
    if (typeof payload?.error === 'string' && payload.error.trim()) {
      return payload.error.trim();
    }
    if (
      payload?.error &&
      typeof payload.error === 'object' &&
      typeof payload.error.message === 'string' &&
      payload.error.message.trim()
    ) {
      return payload.error.message.trim();
    }
    if (typeof payload?.message === 'string' && payload.message.trim()) {
      return payload.message.trim();
    }
  } catch {
    // Respuesta no JSON
  }
  return 'No se pudo cerrar la sesión en el servidor. Intenta nuevamente.';
}

export function setupCmsShell(env: CmsShellEnv = {}): {
  setSidebarOpen: (open: boolean, options?: { restoreFocus?: boolean }) => void;
  performLogout: () => Promise<boolean>;
} {
  const doc = env.doc ?? document;
  const win = env.win ?? window;
  const fetchFn = env.fetchFn ?? win.fetch.bind(win);
  const navigateToLogin =
    env.navigateToLogin ??
    ((url: string) => {
      win.location.assign(url);
    });

  const mediaQuery =
    typeof win.matchMedia === 'function' ? win.matchMedia('(min-width: 1024px)') : null;
  const isDesktop = env.isDesktopViewport ?? (() => Boolean(mediaQuery?.matches));

  const sidebar = doc.getElementById('cms-sidebar');
  const backdrop = doc.getElementById('cms-sidebar-backdrop');
  const openBtn = doc.querySelector<HTMLButtonElement>('[data-cms-sidebar-open]');
  const closeBtns = doc.querySelectorAll<HTMLButtonElement>('[data-cms-sidebar-close]');
  const logoutErrorBanner = doc.getElementById('cms-logout-error');
  const logoutErrorText = doc.getElementById('cms-logout-error-text');
  const logoutRetryBtn = doc.querySelector<HTMLButtonElement>('[data-cms-logout-retry]');
  const logoutDismissBtn = doc.querySelector<HTMLButtonElement>('[data-cms-logout-dismiss]');

  let isMobileOpen = false;
  let logoutInFlight = false;

  const syncSidebarState = () => {
    if (!sidebar || !backdrop) return;

    if (isDesktop()) {
      isMobileOpen = false;
      sidebar.classList.remove('-translate-x-full');
      backdrop.classList.add('hidden');
      setSubtreeFocusable(sidebar, true);
      openBtn?.setAttribute('aria-expanded', 'false');
      doc.body.style.overflow = '';
      return;
    }

    sidebar.classList.toggle('-translate-x-full', !isMobileOpen);
    backdrop.classList.toggle('hidden', !isMobileOpen);
    setSubtreeFocusable(sidebar, isMobileOpen);
    openBtn?.setAttribute('aria-expanded', String(isMobileOpen));
    doc.body.style.overflow = isMobileOpen ? 'hidden' : '';
  };

  const setSidebarOpen = (
    open: boolean,
    options: { restoreFocus?: boolean } = {},
  ): void => {
    if (!sidebar || !backdrop) return;

    const wasOpen = isMobileOpen;
    isMobileOpen = Boolean(open) && !isDesktop();
    syncSidebarState();

    if (isMobileOpen && !wasOpen) {
      const firstFocusable =
        sidebar.querySelector<HTMLElement>(
          '[data-cms-sidebar-close], nav a[href], button:not([disabled]), a[href]',
        ) ?? sidebar;
      if (firstFocusable === sidebar && !sidebar.hasAttribute('tabindex')) {
        sidebar.setAttribute('tabindex', '-1');
      }
      firstFocusable.focus();
      return;
    }

    if (!isMobileOpen && wasOpen && options.restoreFocus) {
      openBtn?.focus();
    }
  };

  // Sincronización inicial (saca del foco al sidebar móvil cerrado al cargar)
  syncSidebarState();

  if (mediaQuery && sidebar && sidebar.dataset.cmsMediaBound !== 'true') {
    sidebar.dataset.cmsMediaBound = 'true';
    mediaQuery.addEventListener('change', () => {
      syncSidebarState();
    });
  }

  if (openBtn && openBtn.dataset.cmsBound !== 'true') {
    openBtn.dataset.cmsBound = 'true';
    openBtn.addEventListener('click', () => setSidebarOpen(true));
  }

  closeBtns.forEach((btn) => {
    if (btn.dataset.cmsBound === 'true') return;
    btn.dataset.cmsBound = 'true';
    btn.addEventListener('click', () => setSidebarOpen(false, { restoreFocus: true }));
  });

  if (backdrop && backdrop.dataset.cmsBound !== 'true') {
    backdrop.dataset.cmsBound = 'true';
    backdrop.addEventListener('click', () => setSidebarOpen(false, { restoreFocus: true }));
  }

  if (doc.documentElement.dataset.cmsEscBound !== 'true') {
    doc.documentElement.dataset.cmsEscBound = 'true';
    doc.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && isMobileOpen) {
        event.preventDefault();
        setSidebarOpen(false, { restoreFocus: true });
      }
    });
  }

  const setLogoutButtonsDisabled = (disabled: boolean) => {
    doc.querySelectorAll<HTMLButtonElement>('[data-cms-logout], [data-cms-logout-retry]').forEach(
      (btn) => {
        btn.disabled = disabled;
      },
    );
  };

  const showLogoutError = (message: string) => {
    if (logoutErrorText) {
      logoutErrorText.textContent = message;
    }
    logoutErrorBanner?.classList.remove('hidden');
    logoutRetryBtn?.focus();
  };

  const hideLogoutError = () => {
    logoutErrorBanner?.classList.add('hidden');
  };

  const performLogout = async (): Promise<boolean> => {
    if (logoutInFlight) return false;
    logoutInFlight = true;
    hideLogoutError();
    setLogoutButtonsDisabled(true);

    try {
      const response = await fetchFn('/api/cms/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });

      if (!response.ok) {
        const errorMsg = await readLogoutErrorMessage(response);
        setLogoutButtonsDisabled(false);
        showLogoutError(errorMsg);
        return false;
      }

      navigateToLogin('/admin/login');
      return true;
    } catch {
      setLogoutButtonsDisabled(false);
      showLogoutError(
        'Error de conexión al cerrar la sesión. Verifica tu red y vuelve a intentarlo.',
      );
      return false;
    } finally {
      logoutInFlight = false;
    }
  };

  doc.querySelectorAll<HTMLButtonElement>('[data-cms-logout]').forEach((btn) => {
    if (btn.dataset.cmsBound === 'true') return;
    btn.dataset.cmsBound = 'true';
    btn.addEventListener('click', () => {
      void performLogout();
    });
  });

  if (logoutRetryBtn && logoutRetryBtn.dataset.cmsBound !== 'true') {
    logoutRetryBtn.dataset.cmsBound = 'true';
    logoutRetryBtn.addEventListener('click', () => {
      void performLogout();
    });
  }

  if (logoutDismissBtn && logoutDismissBtn.dataset.cmsBound !== 'true') {
    logoutDismissBtn.dataset.cmsBound = 'true';
    logoutDismissBtn.addEventListener('click', () => {
      hideLogoutError();
    });
  }

  return { setSidebarOpen, performLogout };
}
