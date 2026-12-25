/**
 * Utilidades de contexto y navegación para el panel `/admin/dashboard` del CMS Unicode.
 * Coordina accesos del CMS con los paneles independientes de Postulaciones (`/admin` y `/admin/recruitment`).
 */
import type { CmsAreaScope, CmsDbRole, CmsRole, CmsSessionUser } from '../../types/cms';

export interface CmsDashboardLink {
  label: string;
  description: string;
  href: string;
  group: 'cms' | 'recruitment';
  badge?: string;
}

export interface CmsDashboardContext {
  user: CmsSessionUser;
  roleLabel: string;
  areaLabel: string;
  publishCapabilityLabel: string;
  links: CmsDashboardLink[];
}

const ROLE_LABELS: Record<CmsDbRole, string> = {
  admin: 'Administrador',
  dcc: 'DCC (Global)',
  director: 'Director de Área',
  delegate: 'Delegado de Área',
};

const APP_ROLE_LABELS: Record<CmsRole, string> = {
  admin: 'Administrador',
  approver: 'Aprobador',
  editor: 'Editor',
};

const AREA_LABELS: Record<CmsAreaScope, string> = {
  ALL: 'Todas las áreas (ALL)',
  ID: 'Investigación y Desarrollo (ID)',
  ACD: 'Académica (ACD)',
  GTH: 'Gestión del Talento Humano (GTH)',
  RRPP: 'Relaciones Públicas (RRPP)',
  DCC: 'Comunicaciones y Creatividad (DCC)',
  LGE: 'Logística y Eventos (LGE)',
  FIN: 'Finanzas (FIN)',
};

export function buildCmsDashboardContext(user: CmsSessionUser): CmsDashboardContext {
  const roleLabel = user.dbRole ? ROLE_LABELS[user.dbRole] : APP_ROLE_LABELS[user.role];
  const areaLabel = AREA_LABELS[user.areaScope] ?? user.areaScope;
  const publishCapabilityLabel = user.canPublish
    ? user.areaScope === 'ALL'
      ? 'Publicación directa habilitada en todas las áreas'
      : `Publicación directa habilitada en ${user.areaScope}`
    : 'Solo borradores y envío a revisión';

  const links: CmsDashboardLink[] = [
    {
      label: 'API de Eventos',
      description: 'Consulta el listado paginado de eventos filtrado según tu área y permisos.',
      href: '/api/cms/events',
      group: 'cms',
      badge: 'GET',
    },
    {
      label: 'Sesión actual',
      description: 'Verifica la identidad y permisos cargados desde cms_user_permissions.',
      href: '/api/cms/auth/me',
      group: 'cms',
      badge: 'GET',
    },
    {
      label: 'Panel de Postulaciones',
      description: 'Acceso independiente de directores por código UNI o contraseña para revisar postulantes.',
      href: '/admin',
      group: 'recruitment',
      badge: 'Postulaciones',
    },
    {
      label: 'Gestión de Convocatoria (GTH)',
      description: 'Configuración, seguimiento y comunicaciones del proceso de reclutamiento.',
      href: '/admin/recruitment',
      group: 'recruitment',
      badge: 'GTH',
    },
  ];

  return {
    user,
    roleLabel,
    areaLabel,
    publishCapabilityLabel,
    links,
  };
}
