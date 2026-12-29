/**
 * ==============================================================================
 * UNICODE CMS - Contratos de Tipos e Interfaces TypeScript Unificados
 * ==============================================================================
 * Contrato único compartido entre arquitectura (`#179` / CMS-2), autenticación
 * (`#187` / CMS-10) y backend de Eventos sobre `public.cms_events` (CMS-9 / CMS-13).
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
export const CMS_CONTENT_STATUSES = [
  'draft',
  'pending_review',
  'published',
  'archived',
] as const;

export type CmsEditorialStatus = (typeof CMS_CONTENT_STATUSES)[number];
export type CmsContentStatus = CmsEditorialStatus;

/** Transiciones globales permitidas entre estados editoriales (incluye publicación en 1 paso) */
export const CMS_ALLOWED_STATUS_TRANSITIONS: Record<
  CmsEditorialStatus,
  readonly CmsEditorialStatus[]
> = {
  draft: ['pending_review', 'published', 'archived'],
  pending_review: ['draft', 'published', 'archived'],
  published: ['draft', 'archived'],
  archived: ['draft', 'published'],
};

// ------------------------------------------------------------------------------
// 2. Roles, Permisos y Alcance por Área (RBAC Desacoplado)
// ------------------------------------------------------------------------------

/** Áreas oficiales de UNICODE */
export const CMS_AREA_IDS = ['ID', 'RRPP', 'GTH', 'ACD', 'DCC', 'LGE', 'FIN'] as const;
export type CmsAreaId = (typeof CMS_AREA_IDS)[number];

/** Alcance de permisos: áreas específicas o acceso global (ALL) */
export const CMS_AREA_SCOPES = [
  'ALL',
  'ID',
  'ACD',
  'GTH',
  'RRPP',
  'DCC',
  'LGE',
  'FIN',
] as const;
export type CmsAreaScope = CmsAreaId | 'ALL';

/** Roles físicos en la base de datos (`public.cms_user_permissions.role`) */
export const CMS_DB_ROLES = ['admin', 'dcc', 'director', 'delegate'] as const;
export const CMS_ROLES = CMS_DB_ROLES;
export type CmsDbRole = (typeof CMS_DB_ROLES)[number];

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

/** Usuario autenticado disponible en `Astro.locals.user` (inyectado por `src/middleware.ts`) */
export interface CmsSessionUser {
  id: string;
  email: string;
  role: CmsRole;
  dbRole?: CmsDbRole;
  areaScope: CmsAreaScope;
  canPublish: boolean;
}

/** Actor operativo usado por los servicios backend de dominio (`cms_events`, etc.) */
export interface CmsActor {
  userId: string;
  email: string;
  role: CmsDbRole;
  area_scope: CmsAreaScope;
  is_active: boolean;
}

// ------------------------------------------------------------------------------
// 3. Módulo de Eventos (`public.cms_events` — Contrato único CMS-2 / CMS-13)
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

export type CmsEventCategory = (typeof CMS_EVENT_CATEGORIES)[number];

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
  summary: string | null;
  description: string;
  event_date: string; // ISO-8601 timestamptz
  end_date: string | null; // ISO-8601 timestamptz
  display_date: string | null; // Ej. "23 May", "1 – 5 Set"
  time_range: string | null; // Ej. "09:30 AM – 01:00 PM"
  location: string;
  category: CmsEventCategory;
  area_scope: CmsAreaScope;
  speaker: string | null;
  speaker_image_url: string | null;
  thumbnail_url: string;
  background_image_url: string | null;
  external_url: string | null;
  attendees_count: number;
  highlights: string[];
  is_featured: boolean;
  status: CmsEditorialStatus;
  created_by: string | null;
  reviewed_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Alias físico alineado con `public.cms_events` */
export type CmsEventRow = CmsEvent;

/** DTO de entrada para la creación de un nuevo evento (`POST /api/cms/events`) */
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

/** DTO normalizado y validado producido por la capa de validación antes de persistir */
export interface CmsEventCreateInput {
  slug: string;
  title: string;
  summary: string | null;
  description: string;
  event_date: string;
  end_date: string | null;
  display_date: string | null;
  time_range: string | null;
  location: string;
  category: CmsEventCategory;
  area_scope: CmsAreaScope;
  speaker: string | null;
  speaker_image_url: string | null;
  thumbnail_url: string;
  background_image_url: string | null;
  external_url: string | null;
  attendees_count: number;
  highlights: string[];
  is_featured: boolean;
  status: CmsEditorialStatus;
}

/** DTO para la actualización de un evento existente (`PATCH /api/cms/events/:id`) */
export type UpdateCmsEventInput = Partial<Omit<CreateCmsEventInput, 'status'>>;
export type CmsEventUpdateInput = UpdateCmsEventInput;

/** DTO para cambio de estado editorial (`PATCH /api/cms/events/:id/status`) */
export interface TransitionCmsEventStatusInput {
  status: CmsEditorialStatus;
  review_comment?: string;
}
export type CmsEventStatusTransitionInput = TransitionCmsEventStatusInput;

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

/** Filtros normalizados con paginación resuelta */
export interface CmsEventFilters extends CmsEventFilterParams {
  page: number;
  pageSize: number;
}

export interface CmsPaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface CmsPaginatedResult<T> {
  data: T[];
  pagination: CmsPaginationMeta;
}

// ------------------------------------------------------------------------------
// 3B. Módulo de Proyectos (`public.cms_projects` — CMS-21)
// ------------------------------------------------------------------------------

export const CMS_PROJECT_STATUSES = ['Active', 'Inactive'] as const;
export type CmsProjectOperationalStatus = (typeof CMS_PROJECT_STATUSES)[number];

export const CMS_PROJECT_IMAGE_POSITIONS = [
  'center',
  'top',
  'bottom',
  'left',
  'right',
] as const;
export type CmsProjectImagePosition = (typeof CMS_PROJECT_IMAGE_POSITIONS)[number];

export interface CmsProjectTeamMember {
  name: string;
  linkedin?: string | null;
  image?: string | null;
  role?: string | null;
}

/** Entidad completa de proyecto en Supabase (`public.cms_projects`) */
export interface CmsProjectRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  long_description: string | null;
  project_status: CmsProjectOperationalStatus;
  area_scope: CmsAreaScope;
  faculty_badge: string;
  category: string | null;
  is_featured: boolean;
  thumbnail_url: string;
  image_position: CmsProjectImagePosition;
  screenshots: string[];
  team: CmsProjectTeamMember[];
  tech_stack: string[];
  external_url: string | null;
  repo_url: string | null;
  display_order: number;
  status: CmsEditorialStatus;
  created_by: string | null;
  reviewed_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export type CmsProject = CmsProjectRow;

/** Fila pública expuesta por la vista `public.cms_public_projects` */
export interface CmsPublicProjectRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  long_description: string | null;
  project_status: CmsProjectOperationalStatus;
  area_scope: CmsAreaScope;
  area: string;
  faculty_badge: string;
  category: string | null;
  is_featured: boolean;
  thumbnail_url: string;
  image_position: CmsProjectImagePosition;
  screenshots: string[];
  team: CmsProjectTeamMember[];
  tech_stack: string[];
  external_url: string | null;
  repo_url: string | null;
  display_order: number;
  published_at: string | null;
}

/** DTO de entrada para crear un proyecto (`POST /api/cms/projects`) */
export interface CreateCmsProjectInput {
  slug?: string;
  title: string;
  description: string;
  long_description: string;
  project_status?: CmsProjectOperationalStatus;
  area_scope: CmsAreaScope;
  faculty_badge?: string;
  category?: string | null;
  is_featured?: boolean;
  thumbnail_url: string;
  image_position?: CmsProjectImagePosition;
  screenshots?: string[];
  team?: CmsProjectTeamMember[];
  tech_stack?: string[];
  external_url?: string | null;
  repo_url?: string | null;
  display_order?: number;
  status?: CmsEditorialStatus;
}

/** DTO normalizado y validado antes de persistir en `public.cms_projects` */
export interface CmsProjectCreateInput {
  slug: string;
  title: string;
  description: string;
  long_description: string;
  project_status: CmsProjectOperationalStatus;
  area_scope: CmsAreaScope;
  faculty_badge: string;
  category: string | null;
  is_featured: boolean;
  thumbnail_url: string;
  image_position: CmsProjectImagePosition;
  screenshots: string[];
  team: CmsProjectTeamMember[];
  tech_stack: string[];
  external_url: string | null;
  repo_url: string | null;
  display_order: number;
  status: CmsEditorialStatus;
}

/** DTO para edición parcial de un proyecto (`PATCH /api/cms/projects/:id`) */
export type CmsProjectUpdateInput = Partial<Omit<CreateCmsProjectInput, 'status'>>;

/** Filtros normalizados para consultas administrativas (`GET /api/cms/projects`) */
export interface CmsProjectFilters {
  status?: CmsContentStatus;
  project_status?: CmsProjectOperationalStatus;
  area_scope?: CmsAreaScope;
  is_featured?: boolean;
  search?: string;
  page: number;
  pageSize: number;
}

/** Modelo público consumido por `/projects`, `project-card.astro`, `project-modal.astro` y `/areas/*` */
export interface PublicProjectItem {
  id: string | number;
  slug: string;
  title: string;
  description: string;
  longDescription: string;
  status: CmsProjectOperationalStatus;
  faculty: string;
  category?: string;
  isFeatured: boolean;
  image: string;
  imagePosition: CmsProjectImagePosition;
  screenshots: string[];
  team: Array<{
    name: string;
    linkedin: string;
    image: string;
  }>;
  techStack: string[];
  link: string;
  repoUrl: string | null;
  area: string;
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
  settings: Partial<CmsCallPublicSettings>;
  reason: string;
}

// ------------------------------------------------------------------------------
// 5. Auditoría y Trazabilidad (`cms_audit_logs` / `recruitment_config_events`)
// ------------------------------------------------------------------------------

export const CMS_AUDIT_ACTIONS = [
  'create',
  'update',
  'submit_review',
  'approve_publish',
  'reject_to_draft',
  'archive',
  'restore',
] as const;

export type CmsAuditAction = (typeof CMS_AUDIT_ACTIONS)[number];

export interface CmsAuditLogInsert {
  entity_type: string;
  entity_id: string;
  action: CmsAuditAction;
  from_status: CmsContentStatus | null;
  to_status: CmsContentStatus | null;
  actor_id: string | null;
  actor_email: string;
  area_scope: CmsAreaScope | null;
  metadata: Record<string, unknown>;
}

export interface CmsAuditLogRow extends CmsAuditLogInsert {
  id: string;
  created_at: string;
}

export interface CmsAuditLogEntry {
  id: string;
  entityType: 'event' | 'call_config' | 'user_permission';
  entityId: string;
  action: CmsAuditAction | 'transition_status' | 'publish' | 'delete';
  actorId: string;
  actorEmail: string;
  beforeValue?: Record<string, unknown> | null;
  afterValue?: Record<string, unknown> | null;
  reason?: string | null;
  createdAt: string;
}

export const CMS_REVIEWABLE_ENTITY_TYPES = [
  'cms_events',
  'cms_projects',
  'cms_alliances',
  'cms_board_members',
] as const;

export type CmsReviewableEntityType = (typeof CMS_REVIEWABLE_ENTITY_TYPES)[number];

export const CMS_AUDIT_ENTITY_TYPES = [
  'cms_events',
  'cms_projects',
  'cms_news',
  'cms_alliances',
  'cms_metrics',
  'cms_board_members',
  'recruitment_config',
] as const;

export type CmsAuditEntityType = (typeof CMS_AUDIT_ENTITY_TYPES)[number];

export const CMS_REVIEW_DECISIONS = ['approve', 'reject'] as const;

export type CmsReviewDecision = (typeof CMS_REVIEW_DECISIONS)[number];

export interface CmsEditorialCapabilities {
  role: CmsDbRole;
  areaScope: CmsAreaScope;
  isGlobalScope: boolean;
  canPublishDirect: boolean;
  canApproveReviews: boolean;
  canArchive: boolean;
  canRestore: boolean;
  canHardDelete: boolean;
  canSubmitForReview: boolean;
  allowedInitialStatuses: readonly CmsContentStatus[];
}

export interface CmsPendingReviewFilters {
  entity_type?: CmsReviewableEntityType;
  area_scope?: CmsAreaScope;
  page: number;
  pageSize: number;
}

export interface CmsPendingReviewAuditSummary {
  id: string;
  action: CmsAuditAction;
  actor_id: string | null;
  actor_email: string;
  review_comment: string | null;
  created_at: string;
}

export interface CmsPendingReviewItem {
  entity_type: CmsReviewableEntityType;
  entity_id: string;
  title: string;
  slug: string | null;
  summary: string | null;
  category: string | null;
  area_scope: CmsAreaScope;
  status: 'pending_review';
  thumbnail_url: string | null;
  event_date: string | null;
  created_by: string | null;
  created_by_email: string | null;
  submitted_at: string;
  created_at: string;
  updated_at: string;
  latest_audit: CmsPendingReviewAuditSummary | null;
}

export interface CmsReviewDecisionInput {
  decision: CmsReviewDecision;
  entity_type: CmsReviewableEntityType;
  review_comment?: string;
}

export interface CmsReviewDecisionResult {
  data: CmsEventRow | CmsProjectRow;
  decision: CmsReviewDecision;
  action: CmsAuditAction;
  entity_type: CmsReviewableEntityType;
}

export interface CmsAuditLogFilters {
  entity_type?: CmsAuditEntityType;
  entity_id?: string;
  action?: CmsAuditAction;
  area_scope?: CmsAreaScope;
  page: number;
  pageSize: number;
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
