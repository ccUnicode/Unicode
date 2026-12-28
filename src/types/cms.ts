/**
 * ==============================================================================
 * UNICODE CMS - Contratos de Tipos e Interfaces TypeScript (CMS-2)
 * ==============================================================================
 * Define los modelos de datos, DTOs, permisos RBAC y respuestas de API
 * para la arquitectura híbrida (SSR en Astro + Supabase BaaS).
 */

// ------------------------------------------------------------------------------
// 1. Estados Editoriales y Ciclo de Vida de Contenido (Flujo Dual CMS-1)
// ------------------------------------------------------------------------------

/**
 * Estados del ciclo de vida editorial (`public.cms_content_status`):
 * - draft: Borrador en edición, visible solo para el equipo autorizado del área y DCC/Admin.
 * - pending_review: Enviado opcionalmente por un Delegado para revisión y aprobación.
 * - published: Aprobado y visible en la web pública (ccunicode.org).
 * - archived: Retirado de la web pública pero conservado en el historial.
 */
export type CmsEditorialStatus = 'draft' | 'pending_review' | 'published' | 'archived';

/** Transiciones globales permitidas entre estados editoriales (incluye publicación en 1 paso) */
export const CMS_ALLOWED_STATUS_TRANSITIONS: Record<CmsEditorialStatus, readonly CmsEditorialStatus[]> = {
  draft: ['pending_review', 'published', 'archived'],
  pending_review: ['draft', 'published', 'archived'],
  published: ['archived', 'draft'],
  archived: ['draft', 'published'],
};

// ------------------------------------------------------------------------------
// 2. Roles, Permisos y Alcance por Área (RBAC Desacoplado)
// ------------------------------------------------------------------------------

/** Áreas oficiales de UNICODE */
export const CMS_AREA_IDS = ['ID', 'RRPP', 'GTH', 'ACD', 'DCC', 'LGE', 'FIN'] as const;
export type CmsAreaId = typeof CMS_AREA_IDS[number];

/** Alcance de permisos: áreas específicas o acceso global (ALL) */
export type CmsAreaScope = CmsAreaId | 'ALL';

/** Roles físicos en la base de datos (`cms_user_permissions.role`) */
export type CmsDbRole = 'admin' | 'dcc' | 'director' | 'delegate';

/** Roles lógicos del sistema CMS */
export type CmsRole = 'admin' | 'approver' | 'editor';

/**
 * Matriz explícita de transiciones permitidas según rol de base de datos:
 * - delegate: publica, archiva y restaura en su área; `pending_review` es opcional y no lo resuelve.
 * - director / dcc / admin (1 paso): pueden publicar directamente y archivar.
 */
export const CMS_ALLOWED_TRANSITIONS_BY_ROLE: Record<
  CmsDbRole,
  Record<CmsEditorialStatus, readonly CmsEditorialStatus[]>
> = {
  delegate: {
    draft: ['pending_review', 'published', 'archived'],
    pending_review: [],
    published: ['draft', 'archived'],
    archived: ['draft', 'published'],
  },
  director: CMS_ALLOWED_STATUS_TRANSITIONS,
  dcc: CMS_ALLOWED_STATUS_TRANSITIONS,
  admin: CMS_ALLOWED_STATUS_TRANSITIONS,
};

/** Permisos del usuario CMS inyectados en la sesión */
export interface CmsUserPermissions {
  id: string;
  email: string;
  name?: string | null;
  role: CmsRole;
  dbRole?: CmsDbRole;
  areaScope: CmsAreaScope;
  canPublish: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Usuario autenticado disponible en Astro.locals */
export interface CmsSessionUser {
  id: string;
  email: string;
  role: CmsRole;
  dbRole?: CmsDbRole;
  areaScope: CmsAreaScope;
  canPublish: boolean;
}

// ------------------------------------------------------------------------------
// 3. Módulo de Eventos (cms_events — Alineado con esquema CMS-1)
// ------------------------------------------------------------------------------

export const CMS_EVENT_CATEGORIES = [
  'Hackathon',
  'Workshop',
  'Charla',
  'Competencia',
  'Panel',
  'Integración',
  'Social',
  'Clase',
  'Summit',
] as const;
export type CmsEventCategory = typeof CMS_EVENT_CATEGORIES[number];

export type CmsEventType = 'upcoming' | 'completed';

/**
 * Entidad completa de evento en Supabase (`public.cms_events`).
 * Mapeo hacia UI pública:
 * - `UpcomingEvent.speaker` <- `speaker ?? title`
 * - `UpcomingEvent.topic` <- `summary`
 * - `UpcomingEvent.date` / `CompletedEvent.date` <- `display_date ?? format(event_date)`
 * - `UpcomingEvent.time` <- `time_range`
 * - `UpcomingEvent.speakerImage` <- `speaker_image_url ?? thumbnail_url`
 * - `UpcomingEvent.backgroundImage` <- `background_image_url ?? thumbnail_url`
 * - `UpcomingEvent.registrationUrl` / `CompletedEvent.link` <- `external_url`
 * - `CompletedEvent.image` <- `thumbnail_url`
 * - `CompletedEvent.attendees` <- `attendees_count`
 */
export interface CmsEvent {
  id: string; // UUID v4
  slug: string;
  title: string;
  summary?: string | null;
  description: string;
  event_date: string; // ISO-8601 timestamptz
  end_date?: string | null; // ISO-8601 timestamptz
  display_date?: string | null; // Ej. "23 May", "1 – 5 Set"
  time_range?: string | null; // Ej. "09:30 AM – 01:00 PM"
  location: string;
  category: CmsEventCategory;
  area_scope: CmsAreaScope;
  speaker?: string | null;
  speaker_image_url?: string | null;
  thumbnail_url: string;
  background_image_url?: string | null;
  external_url?: string | null;
  attendees_count: number;
  highlights: string[];
  is_featured: boolean;
  status: CmsEditorialStatus;
  created_by?: string | null;
  reviewed_by?: string | null;
  published_at?: string | null;
  created_at: string;
  updated_at: string;
}

/** DTO para la creación de un nuevo evento (`POST /api/cms/events`) */
export interface CreateCmsEventInput {
  title: string;
  slug?: string;
  summary?: string | null;
  description: string;
  event_date: string;
  end_date?: string | null;
  display_date?: string | null;
  time_range?: string | null;
  location: string;
  category: CmsEventCategory;
  area_scope: CmsAreaScope;
  speaker?: string | null;
  speaker_image_url?: string | null;
  thumbnail_url: string;
  background_image_url?: string | null;
  external_url?: string | null;
  attendees_count?: number;
  highlights?: string[];
  is_featured?: boolean;
  status?: Extract<CmsEditorialStatus, 'draft' | 'pending_review' | 'published'>;
}

/** DTO para la actualización de un evento existente (`PATCH /api/cms/events/:id`) */
export type UpdateCmsEventInput = Partial<Omit<CreateCmsEventInput, 'status'>>;

/** DTO para cambio de estado editorial (`PATCH /api/cms/events/:id/status`) */
export interface TransitionCmsEventStatusInput {
  status: CmsEditorialStatus;
  review_comment?: string;
}

/** Parámetros de filtrado para consultas de eventos (`GET /api/cms/events`) */
export interface CmsEventFilterParams {
  status?: CmsEditorialStatus;
  category?: CmsEventCategory;
  area_scope?: CmsAreaScope;
  is_featured?: boolean;
  search?: string;
  page?: number;
  pageSize?: number;
}

// ------------------------------------------------------------------------------
// 4. Módulo de Convocatoria Pública (Parámetros para /call en recruitment_config)
// ------------------------------------------------------------------------------

export interface CmsCallScheduleStage {
  id: string;
  title: string;
  description?: string;
  startDate: string; // ISO-8601 con zona horaria
  endDate: string; // ISO-8601 con zona horaria
  status: 'upcoming' | 'active' | 'completed';
  order: number;
}

export interface CmsCallAreaRequirement {
  areaId: CmsAreaId;
  name: string;
  description: string;
  requirements: string[];
  profiles: string[];
  quota?: number | null;
  enabled: boolean;
}

/** Configuración pública de Convocatoria visible en /call */
export interface CmsCallPublicSettings {
  enabled: boolean;
  title: string;
  subtitle?: string;
  heroDescription?: string;
  opensAt: string | null;
  closesAt: string | null;
  extensionAt: string | null;
  scheduleStages: CmsCallScheduleStage[];
  areaRequirements: CmsCallAreaRequirement[];
  registrationUrl?: string | null;
  bannerImageUrl?: string | null;
}

/** DTO para actualizar los parámetros públicos de convocatoria */
export interface UpdateCmsCallPublicSettingsInput {
  expectedRevision?: number;
  settings: Partial<CmsCallPublicSettings>;
  reason: string;
}

// ------------------------------------------------------------------------------
// 5. Auditoría y Trazabilidad (cms_audit_log / recruitment_config_events)
// ------------------------------------------------------------------------------

export type CmsAuditAction =
  | 'create'
  | 'update'
  | 'transition_status'
  | 'publish'
  | 'archive'
  | 'delete';

export interface CmsAuditLogEntry {
  id: string;
  entityType: 'event' | 'call_config' | 'user_permission';
  entityId: string;
  action: CmsAuditAction;
  actorId: string;
  actorEmail: string;
  beforeValue?: Record<string, unknown> | null;
  afterValue?: Record<string, unknown> | null;
  reason?: string | null;
  createdAt: string;
}

// ------------------------------------------------------------------------------
// 6. Respuestas de API y Cabeceras de Rendimiento SWR
// ------------------------------------------------------------------------------

export interface CmsApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  meta?: {
    timestamp: string;
    total?: number;
    limit?: number;
    offset?: number;
  };
}

/** Cabeceras de caché estandarizadas según la estrategia SWR acordada */
export const CMS_CACHE_HEADERS = {
  /**
   * Rutas públicas dinámicas alimentadas por el CMS (/events, /call):
   * Caché en CDN por 60 segundos con stale-while-revalidate por 10 minutos.
   * Garantiza LCP < 2.5s y sincronización inmediata tras publicaciones.
   */
  PUBLIC_DYNAMIC: {
    'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=600',
  },
  /**
   * Rutas del panel administrativo (/admin/*) y endpoints de mutación:
   * Bloqueo estricto de caché para garantizar datos frescos y seguridad.
   */
  ADMIN_PRIVATE: {
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
  },
} as const;
