/**
 * Capa de servicios CRUD por área, auditoría atómica vía RPC y lectura pública SSR
 * (`public.cms_public_projects`) para el módulo de Proyectos (`public.cms_projects`).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { projects as staticProjects, type Project as StaticProject } from '../../data/projects';
import {
  CMS_PROJECT_IMAGE_POSITIONS,
  type CmsActor,
  type CmsAreaScope,
  type CmsAuditAction,
  type CmsContentStatus,
  type CmsPaginatedResult,
  type CmsProjectCreateInput,
  type CmsProjectFilters,
  type CmsProjectImagePosition,
  type CmsProjectRow,
  type CmsProjectTeamMember,
  type CmsProjectUpdateInput,
  type CmsPublicProjectRow,
  type PublicProjectItem,
} from '../../types/cms';
import { getCmsAnonClient, getCmsServiceClient } from './client';
import {
  assertCmsActorActive,
  assertCmsAreaAccess,
  resolveEditorialTransition,
} from './editorial-workflow';
import { CmsError } from './errors';
import {
  generateProjectSlug,
  validateCreateProjectInput,
  validateProjectFilters,
  validateStatusTransitionInput,
  validateUpdateProjectInput,
  validateUuid,
} from './projects-validation';

export interface CmsProjectDbCreatePayload extends CmsProjectCreateInput {
  created_by: string;
  reviewed_by: string | null;
  published_at: string | null;
}

export interface CmsProjectAuditContext {
  actorId: string;
  actorEmail: string;
  actorRole: CmsActor['role'];
  reviewComment?: string;
}

export interface CmsProjectsRepository {
  list(filters: CmsProjectFilters): Promise<{ rows: CmsProjectRow[]; total: number }>;
  getById(id: string): Promise<CmsProjectRow | null>;
  create(payload: CmsProjectDbCreatePayload, audit: CmsProjectAuditContext): Promise<CmsProjectRow>;
  update(
    id: string,
    expectedStatus: CmsContentStatus,
    patch: CmsProjectUpdateInput,
    audit: CmsProjectAuditContext,
  ): Promise<CmsProjectRow>;
  transitionStatus(
    id: string,
    expectedStatus: CmsContentStatus,
    nextStatus: CmsContentStatus,
    action: CmsAuditAction,
    audit: CmsProjectAuditContext,
  ): Promise<CmsProjectRow>;
  delete(id: string, audit: CmsProjectAuditContext): Promise<{ deleted: true; id: string }>;
}

const PROJECT_COLUMNS = [
  'id',
  'slug',
  'title',
  'description',
  'long_description',
  'project_status',
  'area_scope',
  'faculty_badge',
  'category',
  'is_featured',
  'thumbnail_url',
  'image_position',
  'screenshots',
  'team',
  'tech_stack',
  'external_url',
  'repo_url',
  'display_order',
  'status',
  'created_by',
  'reviewed_by',
  'published_at',
  'created_at',
  'updated_at',
].join(', ');

const PUBLIC_PROJECT_COLUMNS = [
  'id',
  'slug',
  'title',
  'description',
  'long_description',
  'project_status',
  'area_scope',
  'area',
  'faculty_badge',
  'category',
  'is_featured',
  'thumbnail_url',
  'image_position',
  'screenshots',
  'team',
  'tech_stack',
  'external_url',
  'repo_url',
  'display_order',
  'published_at',
].join(', ');

function buildProjectsSearchOrFilter(term: string): string {
  const search = term.trim();
  if (!search) return '';

  const useRegex = search.includes('*');
  const sqlPattern = useRegex
    ? search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : `%${search.replace(/[\\_%]/g, '\\$&')}%`;
  const pattern = `"${sqlPattern.replace(/[\\"]/g, '\\$&')}"`;
  const operator = useRegex ? 'imatch' : 'ilike';
  return `title.${operator}.${pattern},slug.${operator}.${pattern},faculty_badge.${operator}.${pattern}`;
}

function mapDbWriteError(
  error: { code?: string; message?: string },
  fallbackMessage: string,
): CmsError {
  const message = error.message || '';
  if (message.startsWith('not_found:')) {
    return new CmsError(
      'not_found',
      message.slice('not_found:'.length).trim() || 'Proyecto no encontrado.',
      404,
    );
  }
  if (message.startsWith('forbidden:')) {
    return new CmsError(
      'forbidden',
      message.slice('forbidden:'.length).trim() ||
        'No tienes permisos para realizar esta operación.',
      403,
    );
  }
  if (message.startsWith('invalid_transition:')) {
    return new CmsError(
      'invalid_transition',
      message.slice('invalid_transition:'.length).trim() || 'Transición editorial no permitida.',
      400,
    );
  }
  if (message.startsWith('validation_error:')) {
    return new CmsError(
      'validation_error',
      message.slice('validation_error:'.length).trim() || 'Datos inválidos.',
      400,
    );
  }
  if (message.startsWith('status_conflict:')) {
    return new CmsError(
      'status_conflict',
      message.slice('status_conflict:'.length).trim() ||
        'El estado del proyecto cambió concurrentemente.',
      409,
    );
  }
  if (error.code === '23505' || /duplicate key/i.test(message)) {
    return new CmsError(
      'duplicate_slug',
      'Ya existe un proyecto registrado con ese slug. Elige un slug diferente.',
      409,
      { slug: 'El slug ya está en uso.' },
    );
  }
  if (error.code === '23514' || error.code === '22P02' || error.code === '22003') {
    return new CmsError(
      'validation_error',
      'Los datos enviados incumplen una restricción de integridad de la base de datos.',
      400,
    );
  }
  return new CmsError('database_error', fallbackMessage, 500);
}

export function createSupabaseCmsProjectsRepository(
  clientOverride?: SupabaseClient,
): CmsProjectsRepository {
  const resolveClient = () => clientOverride ?? getCmsServiceClient();

  return {
    async list(filters) {
      const client = resolveClient();
      const from = (filters.page - 1) * filters.pageSize;
      const to = from + filters.pageSize - 1;

      let query = client
        .from('cms_projects')
        .select(PROJECT_COLUMNS, { count: 'exact' })
        .order('is_featured', { ascending: false })
        .order('display_order', { ascending: true })
        .order('updated_at', { ascending: false })
        .range(from, to);

      if (filters.status) query = query.eq('status', filters.status);
      if (filters.project_status) query = query.eq('project_status', filters.project_status);
      if (filters.area_scope) query = query.eq('area_scope', filters.area_scope);
      if (filters.is_featured !== undefined) query = query.eq('is_featured', filters.is_featured);
      if (filters.search) {
        const orFilter = buildProjectsSearchOrFilter(filters.search);
        if (orFilter) {
          query = query.or(orFilter);
        }
      }

      const { data, count, error } = await query;
      if (error) {
        throw new CmsError('database_error', 'No se pudo consultar el listado de proyectos.', 500);
      }

      return {
        rows: (data ?? []) as unknown as CmsProjectRow[],
        total: count ?? 0,
      };
    },

    async getById(id) {
      const client = resolveClient();
      const { data, error } = await client
        .from('cms_projects')
        .select(PROJECT_COLUMNS)
        .eq('id', id)
        .maybeSingle();

      if (error) {
        throw new CmsError('database_error', 'No se pudo obtener el detalle del proyecto.', 500);
      }
      return (data as unknown as CmsProjectRow | null) ?? null;
    },

    async create(payload, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_project_create', {
        p_payload: payload,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
        p_actor_role: audit.actorRole,
      });

      if (error || !data) {
        throw mapDbWriteError(error ?? {}, 'No se pudo crear el proyecto en la base de datos.');
      }
      return data as CmsProjectRow;
    },

    async update(id, expectedStatus, patch, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_project_update', {
        p_id: id,
        p_expected_status: expectedStatus,
        p_patch: patch,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
        p_changed_fields: Object.keys(patch),
      });

      if (error || !data) {
        throw mapDbWriteError(
          error ?? {},
          'No se pudo actualizar el proyecto en la base de datos.',
        );
      }
      return data as CmsProjectRow;
    },

    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_project_transition_status', {
        p_id: id,
        p_expected_status: expectedStatus,
        p_next_status: nextStatus,
        p_action: action,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
        p_actor_role: audit.actorRole,
        p_review_comment: audit.reviewComment ?? null,
      });

      if (error || !data) {
        throw mapDbWriteError(error ?? {}, 'No se pudo cambiar el estado del proyecto.');
      }
      return data as CmsProjectRow;
    },

    async delete(id, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_project_delete', {
        p_id: id,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
      });

      if (error || !data) {
        throw mapDbWriteError(error ?? {}, 'No se pudo eliminar el proyecto.');
      }
      return data as { deleted: true; id: string };
    },
  };
}

function assertCanAccessArea(actor: CmsActor, targetArea: CmsAreaScope): void {
  assertCmsAreaAccess(actor, targetArea, 'proyectos');
}

export async function listCmsProjects(
  actor: CmsActor,
  rawFilters: CmsProjectFilters | URLSearchParams | Record<string, unknown> = {
    page: 1,
    pageSize: 20,
  },
  repository: CmsProjectsRepository = createSupabaseCmsProjectsRepository(),
): Promise<CmsPaginatedResult<CmsProjectRow>> {
  assertCmsActorActive(actor);
  const filters =
    rawFilters instanceof URLSearchParams ||
    !('page' in rawFilters && 'pageSize' in rawFilters)
      ? validateProjectFilters(rawFilters)
      : validateProjectFilters({ ...rawFilters });

  if (actor.area_scope !== 'ALL') {
    if (filters.area_scope && filters.area_scope !== actor.area_scope) {
      throw new CmsError(
        'forbidden',
        `Solo puedes consultar proyectos de tu área (${actor.area_scope}).`,
        403,
      );
    }
    filters.area_scope = actor.area_scope;
  }

  const { rows, total } = await repository.list(filters);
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

export async function getCmsProjectById(
  actor: CmsActor,
  id: string,
  repository: CmsProjectsRepository = createSupabaseCmsProjectsRepository(),
): Promise<CmsProjectRow> {
  assertCmsActorActive(actor);
  const projectId = validateUuid(id);
  const project = await repository.getById(projectId);
  if (!project) {
    throw new CmsError('not_found', 'No se encontró el proyecto solicitado.', 404);
  }
  assertCanAccessArea(actor, project.area_scope);
  return project;
}

export async function createCmsProject(
  actor: CmsActor,
  input: unknown,
  repository: CmsProjectsRepository = createSupabaseCmsProjectsRepository(),
): Promise<CmsProjectRow> {
  assertCmsActorActive(actor);
  const validated = validateCreateProjectInput(input);
  assertCanAccessArea(actor, validated.area_scope);

  const isDirectPublish = validated.status === 'published';
  return await repository.create(
    {
      ...validated,
      created_by: actor.userId,
      reviewed_by: isDirectPublish ? actor.userId : null,
      published_at: isDirectPublish ? new Date().toISOString() : null,
    },
    {
      actorId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.role,
    },
  );
}

export async function updateCmsProject(
  actor: CmsActor,
  id: string,
  input: unknown,
  repository: CmsProjectsRepository = createSupabaseCmsProjectsRepository(),
): Promise<CmsProjectRow> {
  const existing = await getCmsProjectById(actor, id, repository);

  if (existing.status === 'pending_review' && actor.role === 'delegate') {
    throw new CmsError(
      'forbidden',
      'No puedes editar un proyecto mientras se encuentra pendiente de revisión (pending_review).',
      403,
    );
  }

  const patch = validateUpdateProjectInput(input);
  if (patch.area_scope !== undefined) {
    assertCanAccessArea(actor, patch.area_scope);
  }

  try {
    return await repository.update(existing.id, existing.status, patch, {
      actorId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.role,
    });
  } catch (error) {
    if (error instanceof CmsError && error.code === 'status_conflict') {
      const latest = await repository.getById(existing.id);
      if (!latest) {
        throw new CmsError('not_found', 'No se encontró el proyecto a actualizar.', 404);
      }
      assertCanAccessArea(actor, latest.area_scope);
      throw new CmsError(
        'status_conflict',
        'El estado del proyecto cambió mientras intentabas actualizarlo. Recarga e intenta nuevamente.',
        409,
      );
    }
    throw error;
  }
}

export async function transitionCmsProjectStatus(
  actor: CmsActor,
  id: string,
  nextStatus: CmsContentStatus | unknown,
  comment?: string,
  repository: CmsProjectsRepository = createSupabaseCmsProjectsRepository(),
): Promise<CmsProjectRow> {
  const existing = await getCmsProjectById(actor, id, repository);
  const { status, review_comment } = validateStatusTransitionInput({
    status: nextStatus,
    ...(comment !== undefined ? { review_comment: comment } : {}),
  });

  const action = resolveEditorialTransition(actor, existing.status, status, {
    entityAreaScope: existing.area_scope,
    reviewComment: review_comment,
  });

  try {
    return await repository.transitionStatus(existing.id, existing.status, status, action, {
      actorId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.role,
      reviewComment: review_comment,
    });
  } catch (error) {
    if (error instanceof CmsError && error.code === 'status_conflict') {
      const latest = await repository.getById(existing.id);
      if (!latest) {
        throw new CmsError('not_found', 'No se encontró el proyecto para cambiar de estado.', 404);
      }
      assertCanAccessArea(actor, latest.area_scope);
      resolveEditorialTransition(actor, latest.status, status, {
        entityAreaScope: latest.area_scope,
        reviewComment: review_comment,
      });
      throw new CmsError(
        'status_conflict',
        'El estado del proyecto cambió mientras realizabas la transición. Recarga e intenta nuevamente.',
        409,
      );
    }
    throw error;
  }
}

export async function deleteCmsProject(
  actor: CmsActor,
  id: string,
  repository: CmsProjectsRepository = createSupabaseCmsProjectsRepository(),
): Promise<{ deleted: true; id: string }> {
  assertCmsActorActive(actor);
  if (actor.role !== 'admin' || actor.area_scope !== 'ALL') {
    throw new CmsError(
      'forbidden',
      'Solo un administrador global (admin) puede eliminar proyectos definitivamente.',
      403,
    );
  }

  const existing = await getCmsProjectById(actor, id, repository);
  return await repository.delete(existing.id, {
    actorId: actor.userId,
    actorEmail: actor.email,
    actorRole: actor.role,
  });
}

// ------------------------------------------------------------------------------
// Lectura Pública SSR (`public.cms_public_projects`) con Fallback Seguro
// ------------------------------------------------------------------------------

function normalizeImagePosition(value?: string | null): CmsProjectImagePosition {
  if (value && (CMS_PROJECT_IMAGE_POSITIONS as readonly string[]).includes(value)) {
    return value as CmsProjectImagePosition;
  }
  return 'center';
}

function normalizePublicTeam(team: unknown): PublicProjectItem['team'] {
  if (!Array.isArray(team)) return [];
  return team
    .filter((entry): entry is CmsProjectTeamMember => Boolean(entry && typeof entry === 'object'))
    .map((member) => ({
      name: typeof member.name === 'string' ? member.name : '',
      linkedin: typeof member.linkedin === 'string' ? member.linkedin : '',
      image: typeof member.image === 'string' ? member.image : '',
    }))
    .filter((member) => member.name.length > 0);
}

export function mapPublicProjectRowToFrontend(row: CmsPublicProjectRow): PublicProjectItem {
  const category =
    row.category && row.category.trim().length > 0
      ? row.category.trim()
      : row.is_featured
        ? 'Destacado'
        : undefined;

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    longDescription: row.long_description || row.description,
    status: row.project_status,
    faculty: row.faculty_badge,
    ...(category !== undefined ? { category } : {}),
    isFeatured: Boolean(row.is_featured),
    image: row.thumbnail_url,
    imagePosition: normalizeImagePosition(row.image_position),
    screenshots: Array.isArray(row.screenshots) ? row.screenshots : [],
    team: normalizePublicTeam(row.team),
    techStack: Array.isArray(row.tech_stack) ? row.tech_stack : [],
    link: row.external_url ?? '',
    repoUrl: row.repo_url ?? null,
    area: (row.area || row.area_scope).toLowerCase(),
  };
}

export function mapStaticProjectToFrontend(project: StaticProject): PublicProjectItem {
  return {
    id: project.id,
    slug: generateProjectSlug(project.title),
    title: project.title,
    description: project.description,
    longDescription: project.longDescription || project.description,
    status: project.status,
    faculty: project.faculty,
    ...(project.category ? { category: project.category } : {}),
    isFeatured: project.category === 'Destacado',
    image: project.image,
    imagePosition: normalizeImagePosition(project.imagePosition),
    screenshots: Array.isArray(project.screenshots) ? project.screenshots : [],
    team: Array.isArray(project.team) ? project.team : [],
    techStack: [],
    link: project.link ?? '',
    repoUrl: null,
    area: project.area.toLowerCase(),
  };
}

function getStaticFallbackProjects(area?: string): PublicProjectItem[] {
  const normalizedArea = area?.trim().toLowerCase();
  const filtered = normalizedArea
    ? staticProjects.filter((project) => project.area.toLowerCase() === normalizedArea)
    : staticProjects;
  return filtered.map(mapStaticProjectToFrontend);
}

function isUnmigratedOrUnavailableError(error: unknown): boolean {
  if (error instanceof CmsError && error.code === 'setup_required') {
    return true;
  }
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; message?: string };
  const code = err.code ?? '';
  const message = err.message ?? '';
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST204' ||
    /does not exist|schema cache|fetch failed|ECONNREFUSED|ENOTFOUND/i.test(message)
  );
}

export interface ListPublicCmsProjectsOptions {
  area?: string;
  client?: SupabaseClient;
}

export async function listPublicCmsProjectsWithSource(
  options: ListPublicCmsProjectsOptions = {},
): Promise<{ projects: PublicProjectItem[]; source: 'cms' | 'fallback' }> {
  let client: SupabaseClient;
  try {
    client = options.client ?? getCmsAnonClient();
  } catch (error) {
    if (isUnmigratedOrUnavailableError(error)) {
      return { projects: getStaticFallbackProjects(options.area), source: 'fallback' };
    }
    throw error;
  }

  try {
    let query = client
      .from('cms_public_projects')
      .select(PUBLIC_PROJECT_COLUMNS)
      .order('is_featured', { ascending: false })
      .order('display_order', { ascending: true })
      .order('published_at', { ascending: false, nullsFirst: false });

    const normalizedArea = options.area?.trim();
    if (normalizedArea) {
      query = query.eq('area_scope', normalizedArea.toUpperCase());
    }

    const { data, error } = await query;
    if (error) {
      if (isUnmigratedOrUnavailableError(error)) {
        return { projects: getStaticFallbackProjects(options.area), source: 'fallback' };
      }
      throw new CmsError('database_error', 'No se pudieron cargar los proyectos públicos.', 500);
    }

    const rows = (data ?? []) as unknown as CmsPublicProjectRow[];
    return {
      projects: rows.map(mapPublicProjectRowToFrontend),
      source: 'cms',
    };
  } catch (error) {
    if (isUnmigratedOrUnavailableError(error)) {
      return { projects: getStaticFallbackProjects(options.area), source: 'fallback' };
    }
    throw error;
  }
}

export async function listPublicCmsProjects(
  options: ListPublicCmsProjectsOptions = {},
): Promise<PublicProjectItem[]> {
  const { projects } = await listPublicCmsProjectsWithSource(options);
  return projects;
}
