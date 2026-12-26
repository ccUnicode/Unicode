import type {
  CmsAreaScope,
  CmsDbRole,
  CmsEditorialStatus,
  CmsSessionUser,
} from '../../types/cms';

export type CmsModuleId =
  | 'dashboard'
  | 'events'
  | 'call'
  | 'projects'
  | 'news'
  | 'alliances'
  | 'institutional'
  | 'pending'
  | 'audit'
  | 'permissions'
  | 'recruitment';

export type CmsNavSectionId = 'main' | 'supervision' | 'settings';

export interface CmsNavItem {
  id: CmsModuleId;
  label: string;
  href: string;
  section: CmsNavSectionId;
  exact?: boolean;
  available: boolean;
  badgeCount?: number;
}

export interface CmsNavSection {
  id: CmsNavSectionId;
  title: string;
  items: CmsNavItem[];
}

export interface CmsUserDisplayMeta {
  roleLabel: string;
  areaLabel: string;
  workflowLabel: string;
  isGlobalScope: boolean;
  canPublishDirect: boolean;
}

export interface CmsStatusBadgeMeta {
  label: string;
  dotClass: string;
  badgeClass: string;
}

export const CMS_AREA_LABELS: Record<CmsAreaScope, string> = {
  ALL: 'Global (Todas las áreas)',
  ID: 'Investigación y Desarrollo (ID)',
  ACD: 'Académica (ACD)',
  GTH: 'Gestión del Talento Humano (GTH)',
  RRPP: 'Relaciones Públicas (RRPP)',
  DCC: 'Dirección de Comunicación y Contenido (DCC)',
  LGE: 'Logística y Gestión de Eventos (LGE)',
  FIN: 'Finanzas (FIN)',
};

export const CMS_STATUS_UI_CONFIG: Record<CmsEditorialStatus, CmsStatusBadgeMeta> = {
  draft: {
    label: 'Borrador',
    dotClass: 'bg-zinc-400',
    badgeClass: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  },
  pending_review: {
    label: 'En Revisión',
    dotClass: 'bg-amber-400 animate-pulse',
    badgeClass: 'bg-amber-500/10 text-amber-400 border-amber-500/30 font-semibold',
  },
  published: {
    label: 'Publicado',
    dotClass: 'bg-[#75D32D]',
    badgeClass:
      'bg-[#75D32D]/10 text-[#75D32D] border-[#75D32D]/30 font-bold shadow-[0_0_10px_rgba(117,211,45,0.15)]',
  },
  archived: {
    label: 'Archivado',
    dotClass: 'bg-zinc-500',
    badgeClass: 'bg-zinc-900/80 text-zinc-500 border-zinc-800',
  },
};

export const CMS_BASE_NAV_ITEMS: readonly CmsNavItem[] = [
  { id: 'dashboard', label: 'Dashboard', href: '/admin/cms', section: 'main', exact: true, available: true },
  { id: 'events', label: 'Eventos', href: '/admin/events', section: 'main', available: false },
  { id: 'projects', label: 'Proyectos', href: '/admin/projects', section: 'main', available: false },
  { id: 'call', label: 'Convocatoria', href: '/admin/call', section: 'main', available: false },
  { id: 'news', label: 'Novedades Home', href: '/admin/news', section: 'main', available: false },
  { id: 'alliances', label: 'Alianzas', href: '/admin/alliances', section: 'main', available: false },
  { id: 'institutional', label: 'Cifras y Directiva', href: '/admin/institutional', section: 'main', available: false },
  { id: 'pending', label: 'Pendientes de Aprobación', href: '/admin/cms/reviews', section: 'supervision', available: false },
  { id: 'audit', label: 'Auditoría Logs', href: '/admin/cms/audit', section: 'supervision', available: false },
  { id: 'permissions', label: 'Permisos RBAC', href: '/admin/permissions', section: 'settings', available: false },
  { id: 'recruitment', label: 'Postulaciones (/admin)', href: '/admin', section: 'settings', exact: true, available: true },
];

export function getCmsNavItemById(moduleId: CmsModuleId): CmsNavItem | undefined {
  return CMS_BASE_NAV_ITEMS.find((item) => item.id === moduleId);
}

const CMS_SECTION_TITLES: Record<CmsNavSectionId, string> = {
  main: 'Panel Principal',
  supervision: 'Supervisión',
  settings: 'Configuración',
};

/**
 * Resolves the effective DB role from a session user, keeping backwards
 * compatibility when `dbRole` is omitted in lightweight test fixtures.
 */
function resolveEffectiveDbRole(user: Pick<CmsSessionUser, 'role' | 'dbRole' | 'areaScope'>): CmsDbRole {
  if (user.dbRole) {
    return user.dbRole;
  }
  if (user.role === 'admin') {
    return 'admin';
  }
  if (user.role === 'approver') {
    return user.areaScope === 'ALL' ? 'dcc' : 'director';
  }
  return 'delegate';
}

/**
 * Checks whether the authenticated user has cross-area global visibility (`ALL` scope).
 */
export function isGlobalScopeUser(
  user: Pick<CmsSessionUser, 'role' | 'dbRole' | 'areaScope'>
): boolean {
  const dbRole = resolveEffectiveDbRole(user);
  return user.areaScope === 'ALL' || user.role === 'admin' || dbRole === 'admin' || dbRole === 'dcc';
}

/**
 * Evaluates module visibility in the CMS sidebar according to the RBAC rules
 * defined in CMS-4, CMS-5, and docs/frontend.md (Sections 5 & 6).
 */
export function canAccessCmsModule(user: CmsSessionUser, moduleId: CmsModuleId): boolean {
  const dbRole = resolveEffectiveDbRole(user);
  const isGlobal = isGlobalScopeUser(user);
  const isAdmin = user.role === 'admin' || dbRole === 'admin';
  const isDcc = dbRole === 'dcc' && user.areaScope === 'ALL';
  const isDirector = dbRole === 'director' || (user.role === 'approver' && user.areaScope !== 'ALL');

  switch (moduleId) {
    case 'dashboard':
    case 'events':
    case 'projects':
      return true;
    case 'call':
      return isAdmin || isDcc || user.areaScope === 'GTH';
    case 'news':
      return isAdmin || isDcc;
    case 'alliances':
      return isAdmin || isDcc || user.areaScope === 'RRPP';
    case 'institutional':
      return isAdmin || isDcc || isDirector;
    case 'pending':
    case 'audit':
      return user.canPublish || isGlobal;
    case 'permissions':
      return isAdmin;
    case 'recruitment':
      return isAdmin || isDcc || isDirector || user.areaScope === 'GTH';
    default:
      return false;
  }
}

/**
 * Builds grouped sidebar sections containing only the modules enabled for the
 * current user's role and `area_scope`, omitting empty sections.
 */
export function getCmsNavigationSections(
  user: CmsSessionUser,
  options: { pendingCount?: number } = {}
): CmsNavSection[] {
  const sectionOrder: CmsNavSectionId[] = ['main', 'supervision', 'settings'];
  const grouped = new Map<CmsNavSectionId, CmsNavItem[]>();

  for (const sectionId of sectionOrder) {
    grouped.set(sectionId, []);
  }

  for (const item of CMS_BASE_NAV_ITEMS) {
    if (!canAccessCmsModule(user, item.id)) {
      continue;
    }

    const resolvedItem: CmsNavItem =
      item.id === 'pending' && typeof options.pendingCount === 'number' && options.pendingCount > 0
        ? { ...item, badgeCount: options.pendingCount }
        : { ...item };

    grouped.get(item.section)?.push(resolvedItem);
  }

  return sectionOrder
    .map((id) => ({
      id,
      title: CMS_SECTION_TITLES[id],
      items: grouped.get(id) ?? [],
    }))
    .filter((section) => section.items.length > 0);
}

/**
 * Determines whether a sidebar link should render as active for the current URL pathname.
 */
export function isCmsRouteActive(pathname: string, href: string, exact = false): boolean {
  const normalize = (value: string) => (value.length > 1 ? value.replace(/\/+$/, '') : value);
  const currentPath = normalize(pathname);
  const targetPath = normalize(href);

  if (exact) {
    return currentPath === targetPath;
  }

  return currentPath === targetPath || currentPath.startsWith(`${targetPath}/`);
}

/**
 * Produces human-readable role, area, and editorial workflow badges for the CMS header.
 */
export function getCmsUserDisplayMeta(user: CmsSessionUser): CmsUserDisplayMeta {
  const dbRole = resolveEffectiveDbRole(user);

  const roleLabels: Record<CmsDbRole, string> = {
    admin: 'Admin General',
    dcc: 'DCC Global',
    director: 'Director de Área',
    delegate: 'Delegado de Área',
  };

  return {
    roleLabel: roleLabels[dbRole],
    areaLabel: CMS_AREA_LABELS[user.areaScope] ?? user.areaScope,
    workflowLabel: user.canPublish ? '1 Paso (Publicación directa)' : '2 Pasos (Requiere aprobación)',
    isGlobalScope: isGlobalScopeUser(user),
    canPublishDirect: Boolean(user.canPublish),
  };
}

/**
 * Returns styling metadata for an editorial status badge, falling back safely to `draft`.
 */
export function getCmsStatusBadgeMeta(status: CmsEditorialStatus): CmsStatusBadgeMeta {
  return CMS_STATUS_UI_CONFIG[status] ?? CMS_STATUS_UI_CONFIG.draft;
}
