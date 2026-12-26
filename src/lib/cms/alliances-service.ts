/**
 * Capa de servicios CRUD, calibración visual (`logo_scale`, `logo_brightness`),
 * gestión de orden/vigencia, flujo editorial dual (`editorial-workflow.ts`)
 * con registro en `cms_audit_logs` y consulta pública sobre `cms_public_alliances` (CMS-23).
 *
 * Permisos:
 * - Lectura/Creación/Edición/Publicación en área: `admin` (ALL), `dcc` (ALL),
 *   `director` (RRPP) y `delegate` (RRPP).
 * - Resolución de `pending_review`: `admin` (ALL), `dcc` (ALL) y `director` (RRPP).
 * - Eliminación física (`DELETE`): exclusivamente `admin` (ALL).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CmsActor,
  CmsAllianceCreateInput,
  CmsAllianceFilters,
  CmsAllianceRow,
  CmsAllianceUpdateInput,
  CmsAuditAction,
  CmsContentStatus,
  CmsPaginatedResult,
  CmsPublicAlliance,
} from '../../types/cms';
import { getCmsAnonClient, getCmsServiceClient } from './client';
import {
  assertCmsActorActive,
  assertCmsAreaAccess,
  getCmsEditorialCapabilities,
  resolveEditorialTransition,
} from './editorial-workflow';
import { CmsError } from './errors';
import { getAlliancesFallback, withFallback } from './fallback';
import {
  validateAllianceFilters,
  validateAllianceStatusTransitionInput,
  validateCreateAllianceInput,
  validateUpdateAllianceInput,
  validateUuid,
} from './alliances-validation';

export const CMS_ALLIANCES_AREA_SCOPE = 'RRPP' as const;

export interface CmsAllianceDbCreatePayload extends CmsAllianceCreateInput {
  created_by: string;
  reviewed_by: string | null;
  published_at: string | null;
}

export interface CmsAllianceAuditContext {
  actorId: string;
  actorEmail: string;
  actorRole: CmsActor['role'];
  reviewComment?: string;
}

export interface CmsAlliancesRepository {
  list(filters: CmsAllianceFilters): Promise<{ rows: CmsAllianceRow[]; total: number }>;
  getById(id: string): Promise<CmsAllianceRow | null>;
  create(payload: CmsAllianceDbCreatePayload, audit: CmsAllianceAuditContext): Promise<CmsAllianceRow>;
  update(
    id: string,
    expectedStatus: CmsContentStatus,
    patch: CmsAllianceUpdateInput,
    audit: CmsAllianceAuditContext,
  ): Promise<CmsAllianceRow>;
  transitionStatus(
    id: string,
    expectedStatus: CmsContentStatus,
    nextStatus: CmsContentStatus,
    action: CmsAuditAction,
    audit: CmsAllianceAuditContext,
  ): Promise<CmsAllianceRow>;
  delete(id: string, audit: CmsAllianceAuditContext): Promise<{ deleted: true; id: string }>;
}

export interface CmsPublicAlliancesRepository {
  listPublic(): Promise<CmsPublicAlliance[]>;
}

const ALLIANCE_COLUMNS = [
  'id',
  'slug',
  'name',
  'logo_url',
  'website_url',
  'logo_scale',
  'logo_brightness',
  'display_order',
  'is_active',
  'status',
  'created_by',
  'reviewed_by',
  'published_at',
  'created_at',
  'updated_at',
].join(', ');

const PUBLIC_ALLIANCE_COLUMNS = [
  'id',
  'slug',
  'name',
  'logo_url',
  'website_url',
  'logo_scale',
  'logo_brightness',
  'display_order',
  'published_at',
].join(', ');

export function normalizeCmsAllianceRow(raw: Record<string, unknown>): CmsAllianceRow {
  const rawScale = Number(raw.logo_scale ?? 1);
  const rawBrightness = Number(raw.logo_brightness ?? 200);
  const rawOrder = Number(raw.display_order ?? 0);

  return {
    id: String(raw.id),
    slug: String(raw.slug),
    name: String(raw.name),
    logo_url: String(raw.logo_url),
    website_url:
      typeof raw.website_url === 'string' && raw.website_url.trim() ? raw.website_url : null,
    logo_scale: Number.isFinite(rawScale) ? Math.round(rawScale * 100) / 100 : 1,
    logo_brightness: Number.isFinite(rawBrightness) ? Math.round(rawBrightness) : 200,
    display_order: Number.isFinite(rawOrder) ? Math.trunc(rawOrder) : 0,
    is_active: Boolean(raw.is_active ?? true),
    status: (raw.status as CmsContentStatus) ?? 'draft',
    created_by: typeof raw.created_by === 'string' ? raw.created_by : null,
    reviewed_by: typeof raw.reviewed_by === 'string' ? raw.reviewed_by : null,
    published_at:
      raw.published_at instanceof Date
        ? raw.published_at.toISOString()
        : typeof raw.published_at === 'string'
          ? raw.published_at
          : null,
    created_at:
      raw.created_at instanceof Date
        ? raw.created_at.toISOString()
        : String(raw.created_at ?? new Date().toISOString()),
    updated_at:
      raw.updated_at instanceof Date
        ? raw.updated_at.toISOString()
        : String(raw.updated_at ?? new Date().toISOString()),
  };
}

export function normalizeCmsPublicAllianceRow(raw: Record<string, unknown>): CmsPublicAlliance {
  const rawScale = Number(raw.logo_scale ?? 1);
  const rawBrightness = Number(raw.logo_brightness ?? 200);
  const rawOrder = Number(raw.display_order ?? 0);

  return {
    id: String(raw.id),
    slug: String(raw.slug),
    name: String(raw.name),
    logo_url: String(raw.logo_url),
    website_url:
      typeof raw.website_url === 'string' && raw.website_url.trim() ? raw.website_url : null,
    logo_scale: Number.isFinite(rawScale) ? Math.round(rawScale * 100) / 100 : 1,
    logo_brightness: Number.isFinite(rawBrightness) ? Math.round(rawBrightness) : 200,
    display_order: Number.isFinite(rawOrder) ? Math.trunc(rawOrder) : 0,
    published_at:
      raw.published_at instanceof Date
        ? raw.published_at.toISOString()
        : typeof raw.published_at === 'string'
          ? raw.published_at
          : null,
  };
}

/**
 * Verifica que el actor pertenezca a `admin` (ALL), `dcc` (ALL) o `director`/`delegate` de `RRPP`.
 */
export function assertCmsAlliancesAccess(actor: CmsActor): void {
  assertCmsActorActive(actor);
  assertCmsAreaAccess(actor, CMS_ALLIANCES_AREA_SCOPE, 'alianzas');

  const isGlobalAllowed =
    (actor.role === 'admin' || actor.role === 'dcc') && actor.area_scope === 'ALL';
  const isRrppAllowed =
    (actor.role === 'director' || actor.role === 'delegate') &&
    actor.area_scope === CMS_ALLIANCES_AREA_SCOPE;

  if (!isGlobalAllowed && !isRrppAllowed) {
    throw new CmsError(
      'forbidden',
      `Tu cuenta (${actor.role} / ${actor.area_scope}) no tiene permisos sobre el módulo de Alianzas (RRPP).`,
      403,
    );
  }
}

function buildAlliancesSearchOrFilter(term: string): string {
  const search = term.trim();
  if (!search) return '';

  const useRegex = search.includes('*');
  const sqlPattern = useRegex
    ? search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : `%${search.replace(/[\\_%]/g, '\\$&')}%`;
  const pattern = `"${sqlPattern.replace(/[\\"]/g, '\\$&')}"`;
  const operator = useRegex ? 'imatch' : 'ilike';
  return `name.${operator}.${pattern},slug.${operator}.${pattern}`;
}

function isMissingRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  return /Could not find the function/i.test(error.message ?? '');
}

function mapAllianceDbWriteError(
  error: { code?: string; message?: string },
  fallbackMessage: string,
): CmsError {
  const message = error.message || '';
  if (message.startsWith('not_found:')) {
    return new CmsError(
      'not_found',
      message.slice('not_found:'.length).trim() || 'Alianza no encontrada.',
      404,
    );
  }
  if (message.startsWith('forbidden:')) {
    return new CmsError(
      'forbidden',
      message.slice('forbidden:'.length).trim() ||
        'No tienes permisos para realizar esta operación sobre Alianzas.',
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
  if (message.startsWith('status_conflict:')) {
    return new CmsError(
      'status_conflict',
      message.slice('status_conflict:'.length).trim() ||
        'El estado de la alianza cambió concurrentemente.',
      409,
    );
  }
  if (error.code === '23505' || /duplicate key/i.test(message)) {
    return new CmsError(
      'duplicate_slug',
      'Ya existe una organización aliada registrada con ese slug. Elige un slug diferente.',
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

export function createSupabaseCmsAlliancesRepository(
  clientOverride?: SupabaseClient,
): CmsAlliancesRepository {
  const resolveClient = () => clientOverride ?? getCmsServiceClient();

  return {
    async list(filters) {
      const client = resolveClient();
      const from = (filters.page - 1) * filters.pageSize;
      const to = from + filters.pageSize - 1;

      let query = client
        .from('cms_alliances')
        .select(ALLIANCE_COLUMNS, { count: 'exact' })
        .order('display_order', { ascending: true })
        .order('name', { ascending: true })
        .range(from, to);

      if (filters.status) query = query.eq('status', filters.status);
      if (filters.is_active !== undefined) query = query.eq('is_active', filters.is_active);
      if (filters.search) {
        const orFilter = buildAlliancesSearchOrFilter(filters.search);
        if (orFilter) {
          query = query.or(orFilter);
        }
      }

      const { data, count, error } = await query;
      if (error) {
        throw new CmsError('database_error', 'No se pudo consultar el listado de alianzas.', 500);
      }

      const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map(
        normalizeCmsAllianceRow,
      );
      return {
        rows,
        total: count ?? 0,
      };
    },

    async getById(id) {
      const client = resolveClient();
      const { data, error } = await client
        .from('cms_alliances')
        .select(ALLIANCE_COLUMNS)
        .eq('id', id)
        .maybeSingle();

      if (error) {
        throw new CmsError('database_error', 'No se pudo obtener el detalle de la alianza.', 500);
      }
      if (!data) return null;
      return normalizeCmsAllianceRow(data as unknown as Record<string, unknown>);
    },

    async create(payload, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_alliance_create', {
        p_payload: payload,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
        p_actor_role: audit.actorRole,
      });

      if (isMissingRpcError(error)) {
        const { data: fallbackRow, error: insertError } = await client
          .from('cms_alliances')
          .insert(payload)
          .select(ALLIANCE_COLUMNS)
          .single();

        if (insertError || !fallbackRow) {
          throw mapAllianceDbWriteError(
            insertError ?? {},
            'No se pudo crear la alianza en la base de datos.',
          );
        }
        return normalizeCmsAllianceRow(fallbackRow as unknown as Record<string, unknown>);
      }

      if (error || !data) {
        throw mapAllianceDbWriteError(
          error ?? {},
          'No se pudo crear la alianza en la base de datos.',
        );
      }
      return normalizeCmsAllianceRow(data as unknown as Record<string, unknown>);
    },

    async update(id, expectedStatus, patch, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_alliance_update', {
        p_id: id,
        p_expected_status: expectedStatus,
        p_patch: patch,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
        p_changed_fields: Object.keys(patch),
      });

      if (isMissingRpcError(error)) {
        const { data: fallbackRow, error: updateError } = await client
          .from('cms_alliances')
          .update(patch)
          .eq('id', id)
          .eq('status', expectedStatus)
          .select(ALLIANCE_COLUMNS)
          .maybeSingle();

        if (updateError) {
          throw mapAllianceDbWriteError(
            updateError,
            'No se pudo actualizar la alianza en la base de datos.',
          );
        }
        if (!fallbackRow) {
          throw new CmsError(
            'status_conflict',
            'El estado de la alianza cambió concurrentemente.',
            409,
          );
        }
        return normalizeCmsAllianceRow(fallbackRow as unknown as Record<string, unknown>);
      }

      if (error || !data) {
        throw mapAllianceDbWriteError(
          error ?? {},
          'No se pudo actualizar la alianza en la base de datos.',
        );
      }
      return normalizeCmsAllianceRow(data as unknown as Record<string, unknown>);
    },

    async transitionStatus(id, expectedStatus, nextStatus, action, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_alliance_transition_status', {
        p_id: id,
        p_expected_status: expectedStatus,
        p_next_status: nextStatus,
        p_action: action,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
        p_actor_role: audit.actorRole,
        p_review_comment: audit.reviewComment ?? null,
      });

      if (isMissingRpcError(error)) {
        const shouldStampReviewer =
          nextStatus === 'published' ||
          (expectedStatus === 'pending_review' && nextStatus === 'draft');

        const { data: fallbackRow, error: updateError } = await client
          .from('cms_alliances')
          .update({
            status: nextStatus,
            ...(shouldStampReviewer ? { reviewed_by: audit.actorId } : {}),
          })
          .eq('id', id)
          .eq('status', expectedStatus)
          .select(ALLIANCE_COLUMNS)
          .maybeSingle();

        if (updateError) {
          throw mapAllianceDbWriteError(
            updateError,
            'No se pudo cambiar el estado editorial de la alianza.',
          );
        }
        if (!fallbackRow) {
          throw new CmsError(
            'status_conflict',
            'El estado de la alianza cambió concurrentemente.',
            409,
          );
        }
        return normalizeCmsAllianceRow(fallbackRow as unknown as Record<string, unknown>);
      }

      if (error || !data) {
        throw mapAllianceDbWriteError(
          error ?? {},
          'No se pudo cambiar el estado editorial de la alianza.',
        );
      }
      return normalizeCmsAllianceRow(data as unknown as Record<string, unknown>);
    },

    async delete(id, audit) {
      const client = resolveClient();
      const { data, error } = await client.rpc('cms_alliance_delete', {
        p_id: id,
        p_actor_id: audit.actorId,
        p_actor_email: audit.actorEmail,
      });

      if (isMissingRpcError(error)) {
        const { data: deletedRow, error: deleteError } = await client
          .from('cms_alliances')
          .delete()
          .eq('id', id)
          .select('id')
          .maybeSingle();

        if (deleteError) {
          throw mapAllianceDbWriteError(
            deleteError,
            'No se pudo eliminar la alianza de la base de datos.',
          );
        }
        if (!deletedRow) {
          throw new CmsError('not_found', 'La alianza ya fue eliminada o no existe.', 404);
        }
        return { deleted: true, id };
      }

      if (error || !data) {
        throw mapAllianceDbWriteError(
          error ?? {},
          'No se pudo eliminar la alianza de la base de datos.',
        );
      }
      return data as { deleted: true; id: string };
    },
  };
}

export function createSupabaseCmsPublicAlliancesRepository(
  clientOverride?: SupabaseClient,
): CmsPublicAlliancesRepository {
  const resolveClient = () => clientOverride ?? getCmsAnonClient();

  return {
    async listPublic() {
      const client = resolveClient();
      const { data, error } = await client
        .from('cms_public_alliances')
        .select(PUBLIC_ALLIANCE_COLUMNS)
        .order('display_order', { ascending: true })
        .order('name', { ascending: true });

      if (error) {
        throw new CmsError(
          'database_error',
          `No se pudo consultar cms_public_alliances: ${error.message}`,
          500,
        );
      }

      return ((data ?? []) as unknown as Record<string, unknown>[]).map(
        normalizeCmsPublicAllianceRow,
      );
    },
  };
}

export async function listCmsAlliances(
  actor: CmsActor,
  rawFilters: CmsAllianceFilters | URLSearchParams | Record<string, unknown> = {
    page: 1,
    pageSize: 50,
  },
  repository: CmsAlliancesRepository = createSupabaseCmsAlliancesRepository(),
): Promise<CmsPaginatedResult<CmsAllianceRow>> {
  assertCmsAlliancesAccess(actor);

  const filters =
    rawFilters instanceof URLSearchParams ||
    !('page' in rawFilters && 'pageSize' in rawFilters)
      ? validateAllianceFilters(rawFilters)
      : validateAllianceFilters({ ...rawFilters });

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

export async function getCmsAllianceById(
  actor: CmsActor,
  rawId: string,
  repository: CmsAlliancesRepository = createSupabaseCmsAlliancesRepository(),
): Promise<CmsAllianceRow> {
  assertCmsAlliancesAccess(actor);
  const id = validateUuid(rawId);

  const alliance = await repository.getById(id);
  if (!alliance) {
    throw new CmsError('not_found', 'No se encontró la alianza solicitada.', 404);
  }

  return alliance;
}

export async function createCmsAlliance(
  actor: CmsActor,
  rawInput: unknown,
  repository: CmsAlliancesRepository = createSupabaseCmsAlliancesRepository(),
): Promise<CmsAllianceRow> {
  assertCmsAlliancesAccess(actor);
  const validated = validateCreateAllianceInput(rawInput);

  const capabilities = getCmsEditorialCapabilities(actor);
  if (!capabilities.allowedInitialStatuses.includes(validated.status)) {
    throw new CmsError(
      'forbidden',
      `Tu rol (${actor.role}) no puede crear una alianza directamente en estado '${validated.status}'.`,
      403,
    );
  }

  if (validated.status !== 'draft') {
    resolveEditorialTransition(actor, 'draft', validated.status, {
      entityAreaScope: CMS_ALLIANCES_AREA_SCOPE,
    });
  }

  const isDirectPublish = validated.status === 'published';
  const nowIso = new Date().toISOString();

  const dbPayload: CmsAllianceDbCreatePayload = {
    ...validated,
    created_by: actor.userId,
    reviewed_by: isDirectPublish ? actor.userId : null,
    published_at: isDirectPublish ? nowIso : null,
  };

  return repository.create(dbPayload, {
    actorId: actor.userId,
    actorEmail: actor.email,
    actorRole: actor.role,
  });
}

export async function updateCmsAlliance(
  actor: CmsActor,
  rawId: string,
  rawInput: unknown,
  repository: CmsAlliancesRepository = createSupabaseCmsAlliancesRepository(),
): Promise<CmsAllianceRow> {
  assertCmsAlliancesAccess(actor);
  const id = validateUuid(rawId);
  const patch = validateUpdateAllianceInput(rawInput);

  const current = await repository.getById(id);
  if (!current) {
    throw new CmsError('not_found', 'No se encontró la alianza a actualizar.', 404);
  }

  return repository.update(id, current.status, patch, {
    actorId: actor.userId,
    actorEmail: actor.email,
    actorRole: actor.role,
  });
}

export async function transitionCmsAllianceStatus(
  actor: CmsActor,
  rawId: string,
  nextStatusRaw: CmsContentStatus | string,
  reviewCommentRaw?: string,
  repository: CmsAlliancesRepository = createSupabaseCmsAlliancesRepository(),
): Promise<CmsAllianceRow> {
  assertCmsAlliancesAccess(actor);
  const id = validateUuid(rawId);

  const { status: nextStatus, review_comment } = validateAllianceStatusTransitionInput({
    status: nextStatusRaw,
    ...(reviewCommentRaw !== undefined ? { review_comment: reviewCommentRaw } : {}),
  });

  const current = await repository.getById(id);
  if (!current) {
    throw new CmsError('not_found', 'No se encontró la alianza para cambiar de estado.', 404);
  }

  const action = resolveEditorialTransition(actor, current.status, nextStatus, {
    entityAreaScope: CMS_ALLIANCES_AREA_SCOPE,
    reviewComment: review_comment,
  });

  return repository.transitionStatus(id, current.status, nextStatus, action, {
    actorId: actor.userId,
    actorEmail: actor.email,
    actorRole: actor.role,
    reviewComment: review_comment,
  });
}

export async function deleteCmsAlliance(
  actor: CmsActor,
  rawId: string,
  repository: CmsAlliancesRepository = createSupabaseCmsAlliancesRepository(),
): Promise<{ deleted: true; id: string }> {
  assertCmsActorActive(actor);
  const capabilities = getCmsEditorialCapabilities(actor);
  if (!capabilities.canHardDelete) {
    throw new CmsError(
      'forbidden',
      'Solo un administrador global (admin) puede eliminar alianzas definitivamente. Usa archivar o desactivar vigencia.',
      403,
    );
  }

  const id = validateUuid(rawId);
  return repository.delete(id, {
    actorId: actor.userId,
    actorEmail: actor.email,
    actorRole: actor.role,
  });
}

export interface GetPublicAlliancesOptions {
  repository?: CmsPublicAlliancesRepository;
  fallbackOnError?: boolean;
}

/**
 * Obtiene las organizaciones aliadas activas y publicadas desde `public.cms_public_alliances`
 * ordenadas por `display_order ASC, name ASC`. Si Supabase no está configurado o falla,
 * responde con `getAlliancesFallback()` para preservar la disponibilidad del Home.
 */
export async function getPublicAlliances(
  options: GetPublicAlliancesOptions = {},
): Promise<CmsPublicAlliance[]> {
  const {
    repository = createSupabaseCmsPublicAlliancesRepository(),
    fallbackOnError = true,
  } = options;

  if (!fallbackOnError) {
    return repository.listPublic();
  }

  return withFallback(
    () => repository.listPublic(),
    () => getAlliancesFallback(),
    'cms_public_alliances',
  );
}
