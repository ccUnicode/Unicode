/**
 * Servicio de Bandeja de Revisión (`pending_review`) para el flujo editorial dual.
 * Diseñado de forma extensible por `entity_type` (soportando `cms_events` en Entrega 1
 * y preparado para `cms_projects`, `cms_alliances` y `cms_board_members`).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CMS_AREA_SCOPES,
  CMS_REVIEWABLE_ENTITY_TYPES,
  CMS_REVIEW_DECISIONS,
  type CmsActor,
  type CmsAreaScope,
  type CmsAuditAction,
  type CmsAuditLogRow,
  type CmsEventRow,
  type CmsPaginatedResult,
  type CmsPendingReviewAuditSummary,
  type CmsPendingReviewFilters,
  type CmsPendingReviewItem,
  type CmsProjectRow,
  type CmsReviewDecision,
  type CmsReviewDecisionInput,
  type CmsReviewDecisionResult,
  type CmsReviewableEntityType,
} from '../../types/cms';
import { getCmsServiceClient } from './client';
import {
  assertCmsActorActive,
  assertCmsAreaAccess,
  getCmsEditorialCapabilities,
  resolveEditorialTransition,
  validateRejectionComment,
  validateReviewComment,
} from './editorial-workflow';
import { CmsError } from './errors';
import {
  createSupabaseCmsEventsRepository,
  getCmsEventById,
  type CmsEventsRepository,
} from './events-service';
import { validateUuid } from './events-validation';
import {
  createSupabaseCmsProjectsRepository,
  getCmsProjectById,
  type CmsProjectsRepository,
} from './projects-service';

export interface CmsReviewQueueRepository {
  listPending(filters: CmsPendingReviewFilters): Promise<{
    rows: CmsPendingReviewItem[];
    total: number;
  }>;
}

const REVIEW_EVENT_COLUMNS = [
  'id',
  'slug',
  'title',
  'summary',
  'category',
  'area_scope',
  'thumbnail_url',
  'event_date',
  'status',
  'created_by',
  'created_at',
  'updated_at',
].join(', ');

const REVIEW_PROJECT_COLUMNS = [
  'id',
  'slug',
  'title',
  'description',
  'category',
  'faculty_badge',
  'area_scope',
  'thumbnail_url',
  'status',
  'created_by',
  'created_at',
  'updated_at',
].join(', ');

const REVIEW_AUDIT_COLUMNS = [
  'id',
  'entity_id',
  'action',
  'to_status',
  'actor_id',
  'actor_email',
  'metadata',
  'created_at',
].join(', ');

function readRawParam(raw: URLSearchParams | Record<string, unknown>, key: string): unknown {
  return raw instanceof URLSearchParams ? raw.get(key) ?? undefined : raw[key];
}

function extractReviewComment(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const candidate = (metadata as Record<string, unknown>).review_comment;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null;
}

export function buildPendingEventItem(
  event: Pick<
    CmsEventRow,
    | 'id'
    | 'slug'
    | 'title'
    | 'summary'
    | 'category'
    | 'area_scope'
    | 'thumbnail_url'
    | 'event_date'
    | 'created_by'
    | 'created_at'
    | 'updated_at'
  >,
  auditLogsForEntity: readonly (Pick<
    CmsAuditLogRow,
    'id' | 'action' | 'actor_id' | 'actor_email' | 'metadata' | 'created_at'
  > &
    Partial<Pick<CmsAuditLogRow, 'to_status'>>)[],
): CmsPendingReviewItem {
  const latest = auditLogsForEntity[0] ?? null;
  const submitLog = auditLogsForEntity.find((entry) => entry.action === 'submit_review');
  const createLog = [...auditLogsForEntity]
    .reverse()
    .find((entry) => entry.action === 'create');
  const createdAsPendingLog =
    createLog?.to_status === 'pending_review' ? createLog : null;

  const latestAudit: CmsPendingReviewAuditSummary | null = latest
    ? {
        id: latest.id,
        action: latest.action,
        actor_id: latest.actor_id,
        actor_email: latest.actor_email,
        review_comment: extractReviewComment(latest.metadata),
        created_at: latest.created_at,
      }
    : null;

  return {
    entity_type: 'cms_events',
    entity_id: event.id,
    title: event.title,
    slug: event.slug,
    summary: event.summary,
    category: event.category,
    area_scope: event.area_scope,
    status: 'pending_review',
    thumbnail_url: event.thumbnail_url,
    event_date: event.event_date,
    created_by: event.created_by,
    created_by_email:
      createLog?.actor_email ??
      (submitLog?.actor_id && submitLog.actor_id === event.created_by
        ? submitLog.actor_email
        : null),
    submitted_at:
      submitLog?.created_at ?? createdAsPendingLog?.created_at ?? event.created_at,
    created_at: event.created_at,
    updated_at: event.updated_at,
    latest_audit: latestAudit,
  };
}

export function buildPendingProjectItem(
  project: Pick<
    CmsProjectRow,
    | 'id'
    | 'slug'
    | 'title'
    | 'description'
    | 'category'
    | 'faculty_badge'
    | 'area_scope'
    | 'thumbnail_url'
    | 'created_by'
    | 'created_at'
    | 'updated_at'
  >,
  auditLogsForEntity: readonly (Pick<
    CmsAuditLogRow,
    'id' | 'action' | 'actor_id' | 'actor_email' | 'metadata' | 'created_at'
  > &
    Partial<Pick<CmsAuditLogRow, 'to_status'>>)[],
): CmsPendingReviewItem {
  const latest = auditLogsForEntity[0] ?? null;
  const submitLog = auditLogsForEntity.find((entry) => entry.action === 'submit_review');
  const createLog = [...auditLogsForEntity]
    .reverse()
    .find((entry) => entry.action === 'create');
  const createdAsPendingLog =
    createLog?.to_status === 'pending_review' ? createLog : null;

  const latestAudit: CmsPendingReviewAuditSummary | null = latest
    ? {
        id: latest.id,
        action: latest.action,
        actor_id: latest.actor_id,
        actor_email: latest.actor_email,
        review_comment: extractReviewComment(latest.metadata),
        created_at: latest.created_at,
      }
    : null;

  return {
    entity_type: 'cms_projects',
    entity_id: project.id,
    title: project.title,
    slug: project.slug,
    summary: project.description,
    category: project.category ?? project.faculty_badge,
    area_scope: project.area_scope,
    status: 'pending_review',
    thumbnail_url: project.thumbnail_url,
    event_date: null,
    created_by: project.created_by,
    created_by_email:
      createLog?.actor_email ??
      (submitLog?.actor_id && submitLog.actor_id === project.created_by
        ? submitLog.actor_email
        : null),
    submitted_at:
      submitLog?.created_at ?? createdAsPendingLog?.created_at ?? project.created_at,
    created_at: project.created_at,
    updated_at: project.updated_at,
    latest_audit: latestAudit,
  };
}

export function validatePendingReviewFilters(
  raw: CmsPendingReviewFilters | URLSearchParams | Record<string, unknown>,
): CmsPendingReviewFilters {
  const source = raw instanceof URLSearchParams ? raw : { ...raw };
  const filters: CmsPendingReviewFilters = { page: 1, pageSize: 20 };

  const entityTypeRaw = readRawParam(source, 'entity_type');
  if (typeof entityTypeRaw === 'string' && entityTypeRaw.trim()) {
    const entityType = entityTypeRaw.trim();
    if (!(CMS_REVIEWABLE_ENTITY_TYPES as readonly string[]).includes(entityType)) {
      throw new CmsError(
        'validation_error',
        `Tipo de entidad revisable inválido (${entityType}). Valores permitidos: ${CMS_REVIEWABLE_ENTITY_TYPES.join(', ')}.`,
        400,
        { entity_type: 'Entidad no soportada para revisión.' },
      );
    }
    filters.entity_type = entityType as CmsReviewableEntityType;
  }

  const areaRaw = readRawParam(source, 'area_scope');
  if (typeof areaRaw === 'string' && areaRaw.trim()) {
    const areaScope = areaRaw.trim().toUpperCase();
    if (!(CMS_AREA_SCOPES as readonly string[]).includes(areaScope)) {
      throw new CmsError(
        'validation_error',
        `Área inválida (${areaRaw}). Valores permitidos: ${CMS_AREA_SCOPES.join(', ')}.`,
        400,
        { area_scope: 'Sigla de área no reconocida.' },
      );
    }
    filters.area_scope = areaScope as CmsAreaScope;
  }

  const pageRaw = readRawParam(source, 'page');
  if (pageRaw !== undefined && pageRaw !== '') {
    const pageNum = typeof pageRaw === 'number' ? pageRaw : Number(pageRaw);
    if (!Number.isInteger(pageNum) || pageNum < 1) {
      throw new CmsError('validation_error', 'El parámetro page debe ser un entero >= 1.', 400, {
        page: 'Entero >= 1.',
      });
    }
    filters.page = pageNum;
  }

  const pageSizeRaw = readRawParam(source, 'pageSize');
  if (pageSizeRaw !== undefined && pageSizeRaw !== '') {
    const pageSizeNum = typeof pageSizeRaw === 'number' ? pageSizeRaw : Number(pageSizeRaw);
    if (!Number.isInteger(pageSizeNum) || pageSizeNum < 1 || pageSizeNum > 100) {
      throw new CmsError(
        'validation_error',
        'El parámetro pageSize debe ser un entero entre 1 y 100.',
        400,
        { pageSize: 'Entero entre 1 y 100.' },
      );
    }
    filters.pageSize = pageSizeNum;
  }

  return filters;
}

export function validateReviewDecisionInput(input: unknown): CmsReviewDecisionInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new CmsError('invalid_body', 'El cuerpo debe ser un objeto JSON válido.', 400);
  }
  const source = input as Record<string, unknown>;

  if (
    typeof source.decision !== 'string' ||
    !(CMS_REVIEW_DECISIONS as readonly string[]).includes(source.decision.trim())
  ) {
    throw new CmsError(
      'validation_error',
      `Decisión inválida. Valores permitidos: ${CMS_REVIEW_DECISIONS.join(', ')}.`,
      400,
      { decision: 'Debe ser approve o reject.' },
    );
  }
  const decision = source.decision.trim() as CmsReviewDecision;

  let entityType: CmsReviewableEntityType = 'cms_events';
  if (source.entity_type !== undefined && source.entity_type !== null) {
    if (
      typeof source.entity_type !== 'string' ||
      !(CMS_REVIEWABLE_ENTITY_TYPES as readonly string[]).includes(source.entity_type.trim())
    ) {
      throw new CmsError(
        'validation_error',
        `Tipo de entidad inválido. Valores permitidos: ${CMS_REVIEWABLE_ENTITY_TYPES.join(', ')}.`,
        400,
        { entity_type: 'Entidad no soportada.' },
      );
    }
    entityType = source.entity_type.trim() as CmsReviewableEntityType;
  }

  const reviewComment =
    decision === 'reject'
      ? validateRejectionComment(source.review_comment)
      : validateReviewComment(source.review_comment);

  return {
    decision,
    entity_type: entityType,
    ...(reviewComment !== undefined ? { review_comment: reviewComment } : {}),
  };
}

export function createSupabaseCmsReviewQueueRepository(
  clientOverride?: SupabaseClient,
): CmsReviewQueueRepository {
  const resolveClient = () => clientOverride ?? getCmsServiceClient();

  async function fetchAuditLogsMap(
    client: SupabaseClient,
    entityType: 'cms_events' | 'cms_projects',
    ids: string[],
  ): Promise<Map<string, CmsAuditLogRow[]>> {
    const logsByEntity = new Map<string, CmsAuditLogRow[]>();
    if (ids.length === 0) return logsByEntity;

    const { data: auditData, error: auditError } = await client
      .from('cms_audit_logs')
      .select(REVIEW_AUDIT_COLUMNS)
      .eq('entity_type', entityType)
      .in('entity_id', ids)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (auditError) {
      throw new CmsError(
        'database_error',
        'No se pudo obtener la trazabilidad de los elementos en revisión.',
        500,
      );
    }

    for (const entry of (auditData ?? []) as unknown as CmsAuditLogRow[]) {
      const list = logsByEntity.get(entry.entity_id);
      if (list) {
        list.push(entry);
      } else {
        logsByEntity.set(entry.entity_id, [entry]);
      }
    }
    return logsByEntity;
  }

  return {
    async listPending(filters) {
      const includeEvents = !filters.entity_type || filters.entity_type === 'cms_events';
      const includeProjects = !filters.entity_type || filters.entity_type === 'cms_projects';

      if (!includeEvents && !includeProjects) {
        return { rows: [], total: 0 };
      }

      const client = resolveClient();
      const from = (filters.page - 1) * filters.pageSize;
      const to = from + filters.pageSize - 1;

      if (includeEvents && !includeProjects) {
        let eventQuery = client
          .from('cms_events')
          .select(REVIEW_EVENT_COLUMNS, { count: 'exact' })
          .eq('status', 'pending_review')
          .order('updated_at', { ascending: false })
          .order('created_at', { ascending: false })
          .range(from, to);

        if (filters.area_scope) eventQuery = eventQuery.eq('area_scope', filters.area_scope);
        const { data: eventData, count, error: eventError } = await eventQuery;
        if (eventError) {
          throw new CmsError(
            'database_error',
            'No se pudo consultar la bandeja de pendientes de revisión.',
            500,
          );
        }

        const events = (eventData ?? []) as unknown as CmsEventRow[];
        const logsByEvent = await fetchAuditLogsMap(
          client,
          'cms_events',
          events.map((ev) => ev.id),
        );
        return {
          rows: events.map((ev) => buildPendingEventItem(ev, logsByEvent.get(ev.id) ?? [])),
          total: count ?? 0,
        };
      }

      if (includeProjects && !includeEvents) {
        let projectQuery = client
          .from('cms_projects')
          .select(REVIEW_PROJECT_COLUMNS, { count: 'exact' })
          .eq('status', 'pending_review')
          .order('updated_at', { ascending: false })
          .order('created_at', { ascending: false })
          .range(from, to);

        if (filters.area_scope) projectQuery = projectQuery.eq('area_scope', filters.area_scope);
        const { data: projectData, count, error: projectError } = await projectQuery;
        if (projectError) {
          throw new CmsError(
            'database_error',
            'No se pudo consultar la bandeja de proyectos pendientes de revisión.',
            500,
          );
        }

        const projects = (projectData ?? []) as unknown as CmsProjectRow[];
        const logsByProject = await fetchAuditLogsMap(
          client,
          'cms_projects',
          projects.map((p) => p.id),
        );
        return {
          rows: projects.map((p) => buildPendingProjectItem(p, logsByProject.get(p.id) ?? [])),
          total: count ?? 0,
        };
      }

      // Consulta combinada: eventos y proyectos en pending_review ordenados por actualización
      const windowEnd = to;
      let eventQuery = client
        .from('cms_events')
        .select(REVIEW_EVENT_COLUMNS, { count: 'exact' })
        .eq('status', 'pending_review')
        .order('updated_at', { ascending: false })
        .order('created_at', { ascending: false })
        .range(0, windowEnd);
      let projectQuery = client
        .from('cms_projects')
        .select(REVIEW_PROJECT_COLUMNS, { count: 'exact' })
        .eq('status', 'pending_review')
        .order('updated_at', { ascending: false })
        .order('created_at', { ascending: false })
        .range(0, windowEnd);

      if (filters.area_scope) {
        eventQuery = eventQuery.eq('area_scope', filters.area_scope);
        projectQuery = projectQuery.eq('area_scope', filters.area_scope);
      }

      const [eventRes, projectRes] = await Promise.all([eventQuery, projectQuery]);
      if (eventRes.error || projectRes.error) {
        throw new CmsError(
          'database_error',
          'No se pudo consultar la bandeja de pendientes de revisión.',
          500,
        );
      }

      const events = (eventRes.data ?? []) as unknown as CmsEventRow[];
      const projects = (projectRes.data ?? []) as unknown as CmsProjectRow[];
      const total = (eventRes.count ?? 0) + (projectRes.count ?? 0);

      type CombinedEntry =
        | { kind: 'cms_events'; row: CmsEventRow }
        | { kind: 'cms_projects'; row: CmsProjectRow };

      const combined: CombinedEntry[] = [
        ...events.map((row): CombinedEntry => ({ kind: 'cms_events', row })),
        ...projects.map((row): CombinedEntry => ({ kind: 'cms_projects', row })),
      ].sort((a, b) => {
        const updatedDiff = Date.parse(b.row.updated_at) - Date.parse(a.row.updated_at);
        if (updatedDiff !== 0) return updatedDiff;
        return Date.parse(b.row.created_at) - Date.parse(a.row.created_at);
      });

      const pageSlice = combined.slice(from, from + filters.pageSize);
      const pageEventIds = pageSlice
        .filter((entry): entry is { kind: 'cms_events'; row: CmsEventRow } => entry.kind === 'cms_events')
        .map((entry) => entry.row.id);
      const pageProjectIds = pageSlice
        .filter((entry): entry is { kind: 'cms_projects'; row: CmsProjectRow } => entry.kind === 'cms_projects')
        .map((entry) => entry.row.id);

      const [logsByEvent, logsByProject] = await Promise.all([
        fetchAuditLogsMap(client, 'cms_events', pageEventIds),
        fetchAuditLogsMap(client, 'cms_projects', pageProjectIds),
      ]);

      const rows: CmsPendingReviewItem[] = pageSlice.map((entry) =>
        entry.kind === 'cms_events'
          ? buildPendingEventItem(entry.row, logsByEvent.get(entry.row.id) ?? [])
          : buildPendingProjectItem(entry.row, logsByProject.get(entry.row.id) ?? []),
      );

      return { rows, total };
    },
  };
}

export async function listPendingReviewItems(
  actor: CmsActor,
  rawFilters: CmsPendingReviewFilters | URLSearchParams | Record<string, unknown> = {
    page: 1,
    pageSize: 20,
  },
  repository: CmsReviewQueueRepository = createSupabaseCmsReviewQueueRepository(),
): Promise<CmsPaginatedResult<CmsPendingReviewItem>> {
  assertCmsActorActive(actor);

  const filters =
    rawFilters instanceof URLSearchParams ||
    !('page' in rawFilters && 'pageSize' in rawFilters)
      ? validatePendingReviewFilters(rawFilters)
      : validatePendingReviewFilters({ ...rawFilters });

  if (actor.area_scope !== 'ALL') {
    if (filters.area_scope && filters.area_scope !== actor.area_scope) {
      throw new CmsError(
        'forbidden',
        `Solo puedes consultar pendientes de revisión de tu área (${actor.area_scope}).`,
        403,
      );
    }
    filters.area_scope = actor.area_scope;
  }

  const { rows, total } = await repository.listPending(filters);
  const totalPages = total === 0 ? 0 : Math.ceil(total / filters.pageSize);

  return {
    data: rows,
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages,
    },
  };
}

export async function decideReviewItem(
  actor: CmsActor,
  entityType: CmsReviewableEntityType | string,
  entityId: string,
  decision: CmsReviewDecision | string,
  reviewComment?: string,
  options: {
    eventsRepository?: CmsEventsRepository;
    projectsRepository?: CmsProjectsRepository;
  } = {},
): Promise<CmsReviewDecisionResult> {
  assertCmsActorActive(actor);

  const capabilities = getCmsEditorialCapabilities(actor);
  if (!capabilities.canApproveReviews) {
    throw new CmsError(
      'forbidden',
      'Solo Directores de Área, DCC o Admin pueden aprobar o devolver elementos en revisión.',
      403,
    );
  }

  const validatedInput = validateReviewDecisionInput({
    decision,
    entity_type: entityType,
    ...(reviewComment !== undefined ? { review_comment: reviewComment } : {}),
  });

  if (
    validatedInput.entity_type !== 'cms_events' &&
    validatedInput.entity_type !== 'cms_projects'
  ) {
    throw new CmsError(
      'unsupported_entity',
      `La revisión de '${validatedInput.entity_type}' se habilitará en la siguiente entrega del CMS.`,
      400,
    );
  }

  const validId = validateUuid(entityId);
  const nextStatus = validatedInput.decision === 'approve' ? 'published' : 'draft';

  if (validatedInput.entity_type === 'cms_projects') {
    const projectsRepository =
      options.projectsRepository ?? createSupabaseCmsProjectsRepository();
    const existing = await getCmsProjectById(actor, validId, projectsRepository);

    if (existing.status !== 'pending_review') {
      throw new CmsError(
        'status_conflict',
        `El registro ya no está pendiente de revisión (estado actual: '${existing.status}').`,
        409,
      );
    }

    const action: CmsAuditAction = resolveEditorialTransition(
      actor,
      'pending_review',
      nextStatus,
      {
        entityAreaScope: existing.area_scope,
        reviewComment: validatedInput.review_comment,
      },
    );

    let updated: CmsProjectRow;
    try {
      updated = await projectsRepository.transitionStatus(
        validId,
        'pending_review',
        nextStatus,
        action,
        {
          actorId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.role,
          reviewComment: validatedInput.review_comment,
        },
      );
    } catch (error) {
      if (error instanceof CmsError && error.code === 'status_conflict') {
        const latest = await projectsRepository.getById(validId);
        if (!latest) {
          throw new CmsError(
            'not_found',
            'No se encontró el proyecto para procesar la revisión.',
            404,
          );
        }
        assertCmsAreaAccess(actor, latest.area_scope, 'proyectos');
        throw new CmsError(
          'status_conflict',
          `El registro ya no está pendiente de revisión porque otro revisor modificó su estado (estado actual: '${latest.status}').`,
          409,
        );
      }
      throw error;
    }

    return {
      data: updated,
      decision: validatedInput.decision,
      action,
      entity_type: validatedInput.entity_type,
    };
  }

  const eventsRepository = options.eventsRepository ?? createSupabaseCmsEventsRepository();
  const existing = await getCmsEventById(actor, validId, eventsRepository);

  if (existing.status !== 'pending_review') {
    throw new CmsError(
      'status_conflict',
      `El registro ya no está pendiente de revisión (estado actual: '${existing.status}').`,
      409,
    );
  }

  const action: CmsAuditAction = resolveEditorialTransition(
    actor,
    'pending_review',
    nextStatus,
    {
      entityAreaScope: existing.area_scope,
      reviewComment: validatedInput.review_comment,
    },
  );

  let updated: CmsEventRow;
  try {
    updated = await eventsRepository.transitionStatus(
      validId,
      'pending_review',
      nextStatus,
      action,
      {
        actorId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.role,
        reviewComment: validatedInput.review_comment,
      },
    );
  } catch (error) {
    if (error instanceof CmsError && error.code === 'status_conflict') {
      const latest = await eventsRepository.getById(validId);
      if (!latest) {
        throw new CmsError(
          'not_found',
          'No se encontró el evento para procesar la revisión.',
          404,
        );
      }
      assertCmsAreaAccess(actor, latest.area_scope, 'eventos');
      throw new CmsError(
        'status_conflict',
        `El registro ya no está pendiente de revisión porque otro revisor modificó su estado (estado actual: '${latest.status}').`,
        409,
      );
    }
    throw error;
  }

  return {
    data: updated,
    decision: validatedInput.decision,
    action,
    entity_type: validatedInput.entity_type,
  };
}
