/**
 * ==============================================================================
 * UNICODE CMS - Contratos de Tipos e Interfaces TypeScript Unificados
 * ==============================================================================
 * Unifica los contratos de arquitectura/auth (`#187` / CMS-10) con los modelos
 * físicos y DTOs de backend implementados sobre `supabase/migrations/20261122_cms_core.sql`
 * (CMS-9 / CMS-13).
 */

// ------------------------------------------------------------------------------
// 1. Estados Editoriales y Ciclo de Vida de Contenido
// ------------------------------------------------------------------------------

export const CMS_CONTENT_STATUSES = [
  'draft',
  'pending_review',
  'published',
  'archived',
] as const;

export type CmsEditorialStatus = (typeof CMS_CONTENT_STATUSES)[number];
export type CmsContentStatus = CmsEditorialStatus;

/** Transiciones permitidas entre estados editoriales */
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
export type CmsAreaScope = (typeof CMS_AREA_SCOPES)[number];

/** Roles del sistema CMS (capa lógica de aplicación — CMS-10 / #187) */
export type CmsRole = 'admin' | 'approver' | 'editor';

/** Roles físicos en la base de datos (`public.cms_user_permissions.role`) */
export const CMS_DB_ROLES = ['admin', 'dcc', 'director', 'delegate'] as const;
export const CMS_ROLES = CMS_DB_ROLES;
export type CmsDbRole = (typeof CMS_DB_ROLES)[number];

/** Permisos del usuario CMS inyectados en la sesión (CMS-10 / #187) */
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
// 3. Módulo de Eventos (`cms_events`)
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

export type CmsEventType = 'upcoming' | 'completed';

export interface CmsEventSpeaker {
  name: string;
  role?: string | null;
  company?: string | null;
  image?: string | null; // Storage path o URL externa
}

/** Modelo de aplicación para eventos del CMS (CMS-2 / CMS-10) */
export interface CmsEvent {
  id: string; // UUID v4
  title: string;
  slug: string;
  topic?: string | null;
  description: string;
  shortDescription?: string | null;
  eventType: CmsEventType;
  status: CmsEditorialStatus;
  date: string; // ISO-8601 o fecha descriptiva
  time?: string | null; // Ej. "09:30 AM – 01:00 PM"
  location: string;
  category?: string | null;
  attendees?: number | null;
  speakers: CmsEventSpeaker[];
  image: string; // Banner principal (path en bucket `cms-media` o URL externa)
  backgroundImage?: string | null;
  registrationUrl?: string | null;
  externalLink?: string | null;
  highlights?: string[] | null;
  areaScope: CmsAreaScope;
  featuredInHome: boolean;
  homeOrder?: number | null;
  createdBy: string;
  approvedBy?: string | null;
  publishedAt?: string | null;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** DTO para la creación de un nuevo evento (modelo CMS-2) */
export interface CreateCmsEventInput {
  title: string;
  slug?: string;
  topic?: string;
  description: string;
  shortDescription?: string;
  eventType: CmsEventType;
  date: string;
  time?: string;
  location: string;
  category?: string;
  speakers?: CmsEventSpeaker[];
  image: string;
  backgroundImage?: string;
  registrationUrl?: string;
  externalLink?: string;
  highlights?: string[];
  areaScope: CmsAreaScope;
  featuredInHome?: boolean;
}

/** DTO para la actualización de un evento existente (modelo CMS-2) */
export interface UpdateCmsEventInput extends Partial<CreateCmsEventInput> {
  id: string;
}

/** DTO para cambio de estado editorial (modelo CMS-2) */
export interface TransitionCmsEventStatusInput {
  id: string;
  targetStatus: CmsEditorialStatus;
  reason?: string;
}

/** Parámetros de filtrado para consultas de eventos (modelo CMS-2) */
export interface CmsEventFilterParams {
  status?: CmsEditorialStatus;
  eventType?: CmsEventType;
  areaScope?: CmsAreaScope;
  featuredInHome?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
  orderBy?: 'date' | 'createdAt' | 'homeOrder';
  orderDirection?: 'asc' | 'desc';
}

/** Modelo físico `public.cms_events` (CMS-13) */
export interface CmsEventRow {
  id: string;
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
  status: CmsContentStatus;
  created_by: string | null;
  reviewed_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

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
  status: CmsContentStatus;
}

export interface CmsEventUpdateInput {
  slug?: string;
  title?: string;
  summary?: string | null;
  description?: string;
  event_date?: string;
  end_date?: string | null;
  display_date?: string | null;
  time_range?: string | null;
  location?: string;
  category?: CmsEventCategory;
  area_scope?: CmsAreaScope;
  speaker?: string | null;
  speaker_image_url?: string | null;
  thumbnail_url?: string;
  background_image_url?: string | null;
  external_url?: string | null;
  attendees_count?: number;
  highlights?: string[];
  is_featured?: boolean;
}

export interface CmsEventFilters {
  status?: CmsContentStatus;
  category?: CmsEventCategory;
  area_scope?: CmsAreaScope;
  is_featured?: boolean;
  search?: string;
  page: number;
  pageSize: number;
}

export interface CmsEventStatusTransitionInput {
  status: CmsContentStatus;
  review_comment?: string;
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
  data: CmsEventRow;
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
