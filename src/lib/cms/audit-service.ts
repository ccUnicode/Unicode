/**
 * Servicio de consulta paginada y filtrada sobre `public.cms_audit_logs`.
 * Respeta el aislamiento estricto por `area_scope` del actor autenticado.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CMS_AREA_SCOPES,
  CMS_AUDIT_ACTIONS,
  CMS_AUDIT_ENTITY_TYPES,
  type CmsActor,
  type CmsAreaScope,
  type CmsAuditAction,
  type CmsAuditEntityType,
  type CmsAuditLogFilters,
  type CmsAuditLogRow,
  type CmsPaginatedResult,
} from '../../types/cms';
import { getCmsServiceClient } from './client';
import { assertCmsActorActive } from './editorial-workflow';
import { CmsError } from './errors';
import { validateUuid } from './events-validation';

export interface CmsAuditLogsRepository {
  list(filters: CmsAuditLogFilters): Promise<{ rows: CmsAuditLogRow[]; total: number }>;
}

const AUDIT_COLUMNS = [
  'id',
  'entity_type',
  'entity_id',
  'action',
  'from_status',
  'to_status',
  'actor_id',
  'actor_email',
  'area_scope',
  'metadata',
  'created_at',
].join(', ');

function readRawParam(raw: URLSearchParams | Record<string, unknown>, key: string): unknown {
  return raw instanceof URLSearchParams ? raw.get(key) ?? undefined : raw[key];
}

export function validateAuditLogFilters(
  raw: CmsAuditLogFilters | URLSearchParams | Record<string, unknown>,
): CmsAuditLogFilters {
  const source = raw instanceof URLSearchParams ? raw : { ...raw };
  const filters: CmsAuditLogFilters = { page: 1, pageSize: 20 };

  const entityTypeRaw = readRawParam(source, 'entity_type');
  if (typeof entityTypeRaw === 'string' && entityTypeRaw.trim()) {
    const entityType = entityTypeRaw.trim();
    if (!(CMS_AUDIT_ENTITY_TYPES as readonly string[]).includes(entityType)) {
      throw new CmsError(
        'validation_error',
        `Tipo de entidad inválido (${entityType}). Valores permitidos: ${CMS_AUDIT_ENTITY_TYPES.join(', ')}.`,
        400,
        { entity_type: 'Entidad no permitida.' },
      );
    }
    filters.entity_type = entityType as CmsAuditEntityType;
  }

  const entityIdRaw = readRawParam(source, 'entity_id');
  if (typeof entityIdRaw === 'string' && entityIdRaw.trim()) {
    filters.entity_id = validateUuid(entityIdRaw.trim());
  }

  const actionRaw = readRawParam(source, 'action');
  if (typeof actionRaw === 'string' && actionRaw.trim()) {
    const action = actionRaw.trim();
    if (!(CMS_AUDIT_ACTIONS as readonly string[]).includes(action)) {
      throw new CmsError(
        'validation_error',
        `Acción de auditoría inválida (${action}). Valores permitidos: ${CMS_AUDIT_ACTIONS.join(', ')}.`,
        400,
        { action: 'Acción no reconocida.' },
      );
    }
    filters.action = action as CmsAuditAction;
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

export function createSupabaseCmsAuditRepository(
  clientOverride?: SupabaseClient,
): CmsAuditLogsRepository {
  const resolveClient = () => clientOverride ?? getCmsServiceClient();

  return {
    async list(filters) {
      const client = resolveClient();
      const from = (filters.page - 1) * filters.pageSize;
      const to = from + filters.pageSize - 1;

      let query = client
        .from('cms_audit_logs')
        .select(AUDIT_COLUMNS, { count: 'exact' })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to);

      if (filters.entity_type) query = query.eq('entity_type', filters.entity_type);
      if (filters.entity_id) query = query.eq('entity_id', filters.entity_id);
      if (filters.action) query = query.eq('action', filters.action);
      if (filters.area_scope) query = query.eq('area_scope', filters.area_scope);

      const { data, count, error } = await query;
      if (error) {
        throw new CmsError(
          'database_error',
          'No se pudo consultar el historial de auditoría del CMS.',
          500,
        );
      }

      const rows = ((data ?? []) as unknown as CmsAuditLogRow[]).map((row) => ({
        ...row,
        metadata:
          row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
            ? row.metadata
            : {},
      }));

      return {
        rows,
        total: count ?? 0,
      };
    },
  };
}

export async function listCmsAuditLogs(
  actor: CmsActor,
  rawFilters: CmsAuditLogFilters | URLSearchParams | Record<string, unknown> = {
    page: 1,
    pageSize: 20,
  },
  repository: CmsAuditLogsRepository = createSupabaseCmsAuditRepository(),
): Promise<CmsPaginatedResult<CmsAuditLogRow>> {
  assertCmsActorActive(actor);

  const filters =
    rawFilters instanceof URLSearchParams ||
    !('page' in rawFilters && 'pageSize' in rawFilters)
      ? validateAuditLogFilters(rawFilters)
      : validateAuditLogFilters({ ...rawFilters });

  if (actor.area_scope !== 'ALL') {
    if (filters.area_scope && filters.area_scope !== actor.area_scope) {
      throw new CmsError(
        'forbidden',
        `Solo puedes consultar trazabilidad de tu área (${actor.area_scope}).`,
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
