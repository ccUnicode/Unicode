import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '../supabase';
import {
  CMS_AREA_IDS,
  type CmsAreaId,
  type CmsCallPublicSettings,
  type CmsCallScheduleStage,
  type CmsCallAreaRequirement,
  type UpdateCmsCallPublicSettingsInput,
  type CmsSessionUser,
} from '../../types/cms';
import { getCallConfigFallback } from './fallback';

/**
 * Error especializado para la capa de servicios de Convocatoria en el CMS.
 */
export class CmsCallServiceError extends Error {
  constructor(
    public readonly code:
      | 'FORBIDDEN_AREA'
      | 'VALIDATION_ERROR'
      | 'CONCURRENCY_CONFLICT'
      | 'DATABASE_ERROR'
      | 'NOT_FOUND',
    message: string,
    public readonly status: number = 400,
    public readonly details: unknown = null
  ) {
    super(message);
    this.name = 'CmsCallServiceError';
  }
}

export interface CallConfigResult {
  revision: number;
  settings: CmsCallPublicSettings;
  updatedAt: string;
}

export interface CallServiceDeps {
  client?: Pick<SupabaseClient, 'from' | 'rpc'>;
  executeRpc?: (
    name: string,
    args: {
      p_expected_revision: number;
      p_patch: Record<string, unknown>;
      p_actor: string;
      p_reason: string;
    }
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
}

const VALID_STAGE_STATUSES = new Set(['upcoming', 'active', 'completed']);
const VALID_CMS_AREAS = new Set<string>(CMS_AREA_IDS);

function readEnv(name: string): string | undefined {
  return (import.meta.env?.[name] as string | undefined) || process.env[name];
}

function isSupabaseConfigured(): boolean {
  const url = readEnv('PUBLIC_SUPABASE_URL');
  const key = readEnv('SUPABASE_SERVICE_ROLE_KEY') || readEnv('PUBLIC_SUPABASE_ANON_KEY');
  if (!url || !key) return false;
  if (url.includes('mock-project.supabase.co') || key === 'mock-anon-key') return false;
  return true;
}

/**
 * Valida una fecha ISO-8601 con zona horaria explícita (misma regla que `recruitment/validation.ts`).
 */
function validateTimezoneIsoDate(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new CmsCallServiceError('VALIDATION_ERROR', `El campo ${field} debe ser texto ISO-8601.`, 422, { field });
  }
  const text = value.trim();
  if (!text) return null;
  if (!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(text) || !Number.isFinite(Date.parse(text))) {
    throw new CmsCallServiceError('VALIDATION_ERROR', `${field} debe incluir su zona horaria (ej. -05:00 o Z).`, 422, { field });
  }
  return new Date(text).toISOString();
}

/**
 * Valida URLs de enlaces o imágenes (permite rutas internas `/` o `https://` / `http://`, bloqueando `javascript:`, `data:`, `//`).
 */
function validateSafeUrl(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new CmsCallServiceError('VALIDATION_ERROR', `El campo ${field} debe ser una URL válida.`, 422, { field });
  }
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('//')) {
    throw new CmsCallServiceError('VALIDATION_ERROR', `El campo ${field} no puede ser una URL protocol-relative (//).`, 422, { field });
  }

  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Protocolo no permitido');
    }
    return trimmed;
  } catch {
    throw new CmsCallServiceError(
      'VALIDATION_ERROR',
      `El campo ${field} debe ser una ruta interna (/...) o URL http(s) válida.`,
      422,
      { field }
    );
  }
}

function validateText(value: unknown, field: string, maxLength: number, required = false): string {
  if (typeof value !== 'string') {
    throw new CmsCallServiceError('VALIDATION_ERROR', `El campo ${field} debe ser texto.`, 422, { field });
  }
  const cleaned = value.trim().normalize('NFC');
  if (required && !cleaned) {
    throw new CmsCallServiceError('VALIDATION_ERROR', `El campo ${field} es obligatorio.`, 422, { field });
  }
  if (cleaned.length > maxLength) {
    throw new CmsCallServiceError(
      'VALIDATION_ERROR',
      `El campo ${field} excede el máximo de ${maxLength} caracteres.`,
      422,
      { field }
    );
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(cleaned)) {
    throw new CmsCallServiceError('VALIDATION_ERROR', `El campo ${field} contiene caracteres no permitidos.`, 422, { field });
  }
  return cleaned;
}

function validateScheduleStages(raw: unknown): CmsCallScheduleStage[] {
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new CmsCallServiceError('VALIDATION_ERROR', 'El cronograma (scheduleStages) debe ser un arreglo de hasta 20 etapas.', 422, {
      field: 'scheduleStages',
    });
  }

  const seenIds = new Set<string>();
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new CmsCallServiceError('VALIDATION_ERROR', `La etapa #${idx + 1} del cronograma es inválida.`, 422, {
        field: 'scheduleStages',
      });
    }
    const stage = item as Record<string, unknown>;
    const id = validateText(stage.id, `scheduleStages[${idx}].id`, 80, true);
    if (seenIds.has(id)) {
      throw new CmsCallServiceError('VALIDATION_ERROR', `El ID de etapa '${id}' está duplicado en el cronograma.`, 422, {
        field: 'scheduleStages',
      });
    }
    seenIds.add(id);

    const title = validateText(stage.title, `scheduleStages[${idx}].title`, 150, true);
    const description =
      stage.description !== undefined && stage.description !== null
        ? validateText(stage.description, `scheduleStages[${idx}].description`, 500, false)
        : undefined;

    const startDate = validateTimezoneIsoDate(stage.startDate, `scheduleStages[${idx}].startDate`);
    const endDate = validateTimezoneIsoDate(stage.endDate, `scheduleStages[${idx}].endDate`);
    if (!startDate || !endDate) {
      throw new CmsCallServiceError(
        'VALIDATION_ERROR',
        `La etapa '${title}' debe incluir fechas de inicio y fin con zona horaria.`,
        422,
        { field: 'scheduleStages' }
      );
    }
    if (Date.parse(startDate) > Date.parse(endDate)) {
      throw new CmsCallServiceError(
        'VALIDATION_ERROR',
        `En la etapa '${title}', la fecha de fin debe ser igual o posterior a la fecha de inicio.`,
        422,
        { field: 'scheduleStages' }
      );
    }

    if (typeof stage.status !== 'string' || !VALID_STAGE_STATUSES.has(stage.status)) {
      throw new CmsCallServiceError(
        'VALIDATION_ERROR',
        `Estado inválido en etapa '${title}'. Valores permitidos: upcoming, active, completed.`,
        422,
        { field: 'scheduleStages' }
      );
    }

    if (typeof stage.order !== 'number' || !Number.isInteger(stage.order) || stage.order < 0) {
      throw new CmsCallServiceError(
        'VALIDATION_ERROR',
        `El orden de la etapa '${title}' debe ser un entero mayor o igual a 0.`,
        422,
        { field: 'scheduleStages' }
      );
    }

    return {
      id,
      title,
      ...(description !== undefined ? { description } : {}),
      startDate,
      endDate,
      status: stage.status as CmsCallScheduleStage['status'],
      order: stage.order,
    };
  });
}

function validateAreaRequirements(raw: unknown): CmsCallAreaRequirement[] {
  if (!Array.isArray(raw) || raw.length > 15) {
    throw new CmsCallServiceError('VALIDATION_ERROR', 'Los requisitos por área deben ser un arreglo válido.', 422, {
      field: 'areaRequirements',
    });
  }

  const seenAreas = new Set<string>();
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new CmsCallServiceError('VALIDATION_ERROR', `El elemento #${idx + 1} de areaRequirements es inválido.`, 422, {
        field: 'areaRequirements',
      });
    }
    const req = item as Record<string, unknown>;
    if (typeof req.areaId !== 'string' || !VALID_CMS_AREAS.has(req.areaId)) {
      throw new CmsCallServiceError('VALIDATION_ERROR', `Área desconocida en areaRequirements[${idx}].`, 422, {
        field: 'areaRequirements',
      });
    }
    if (seenAreas.has(req.areaId)) {
      throw new CmsCallServiceError('VALIDATION_ERROR', `El área '${req.areaId}' está duplicada en areaRequirements.`, 422, {
        field: 'areaRequirements',
      });
    }
    seenAreas.add(req.areaId);

    const name = validateText(req.name, `areaRequirements[${idx}].name`, 150, true);
    const description = validateText(req.description ?? '', `areaRequirements[${idx}].description`, 1000, false);

    if (!Array.isArray(req.requirements) || req.requirements.length > 20) {
      throw new CmsCallServiceError('VALIDATION_ERROR', `Los requisitos de '${name}' deben ser una lista válida.`, 422, {
        field: 'areaRequirements',
      });
    }
    const requirements = req.requirements.map((r, rIdx) =>
      validateText(r, `areaRequirements[${idx}].requirements[${rIdx}]`, 300, true)
    );

    if (!Array.isArray(req.profiles) || req.profiles.length > 20) {
      throw new CmsCallServiceError('VALIDATION_ERROR', `Los perfiles de '${name}' deben ser una lista válida.`, 422, {
        field: 'areaRequirements',
      });
    }
    const profiles = req.profiles.map((p, pIdx) =>
      validateText(p, `areaRequirements[${idx}].profiles[${pIdx}]`, 150, true)
    );

    let quota: number | null | undefined = undefined;
    if (req.quota !== undefined && req.quota !== null) {
      if (typeof req.quota !== 'number' || !Number.isInteger(req.quota) || req.quota < 0 || req.quota > 10_000) {
        throw new CmsCallServiceError('VALIDATION_ERROR', `Cupo inválido en el área '${name}'.`, 422, {
          field: 'areaRequirements',
        });
      }
      quota = req.quota;
    } else if (req.quota === null) {
      quota = null;
    }

    if (typeof req.enabled !== 'boolean') {
      throw new CmsCallServiceError('VALIDATION_ERROR', `El campo enabled del área '${name}' debe ser booleano.`, 422, {
        field: 'areaRequirements',
      });
    }

    return {
      areaId: req.areaId as CmsAreaId,
      name,
      description,
      requirements,
      profiles,
      ...(quota !== undefined ? { quota } : {}),
      enabled: req.enabled,
    };
  });
}

/**
 * Normaliza y combina los datos de `recruitment_config.settings` con el nodo `publicCall`,
 * garantizando una estructura completa de tipo `CmsCallPublicSettings`.
 */
export function normalizeCallPublicSettings(
  rawSettings: Record<string, unknown> | null | undefined
): CmsCallPublicSettings {
  const fallback = getCallConfigFallback();
  if (!rawSettings) {
    return fallback;
  }

  const publicCall = (rawSettings.publicCall && typeof rawSettings.publicCall === 'object'
    ? rawSettings.publicCall
    : {}) as Record<string, unknown>;

  let scheduleStages: CmsCallScheduleStage[] = fallback.scheduleStages;
  if (Array.isArray(publicCall.scheduleStages) && publicCall.scheduleStages.length > 0) {
    scheduleStages = publicCall.scheduleStages as CmsCallScheduleStage[];
  }

  let areaRequirements: CmsCallAreaRequirement[] = fallback.areaRequirements;
  if (Array.isArray(publicCall.areaRequirements) && publicCall.areaRequirements.length > 0) {
    areaRequirements = publicCall.areaRequirements as CmsCallAreaRequirement[];
  } else if (Array.isArray(rawSettings.areas)) {
    areaRequirements = (rawSettings.areas as Array<{ id: string; name?: string; enabled?: boolean }>).map(
      (area) => ({
        areaId: area.id as CmsAreaId,
        name: area.name || area.id,
        description: `Área de ${area.name || area.id} en UNICODE.`,
        requirements: ['Compromiso semanal de 6 horas', 'Interés en formación continua'],
        profiles: ['Miembro General', 'Practicante'],
        enabled: Boolean(area.enabled),
      })
    );
  }

  return {
    enabled: typeof rawSettings.enabled === 'boolean' ? rawSettings.enabled : fallback.enabled,
    title: typeof rawSettings.title === 'string' ? rawSettings.title : fallback.title,
    subtitle: typeof publicCall.subtitle === 'string' ? publicCall.subtitle : fallback.subtitle,
    heroDescription:
      typeof publicCall.heroDescription === 'string'
        ? publicCall.heroDescription
        : fallback.heroDescription,
    opensAt: typeof rawSettings.opensAt === 'string' ? rawSettings.opensAt : null,
    closesAt: typeof rawSettings.closesAt === 'string' ? rawSettings.closesAt : null,
    extensionAt: typeof rawSettings.extensionAt === 'string' ? rawSettings.extensionAt : null,
    scheduleStages,
    areaRequirements,
    registrationUrl:
      typeof publicCall.registrationUrl === 'string'
        ? publicCall.registrationUrl
        : fallback.registrationUrl,
    bannerImageUrl:
      typeof publicCall.bannerImageUrl === 'string' ? publicCall.bannerImageUrl : null,
  };
}

/**
 * Lectura administrativa estricta para el editor `/admin/call` y `GET /api/cms/call-config`.
 * Si la base de datos falla o no responde, lanza `CmsCallServiceError` para distinguir una falla real
 * de una configuración guardada.
 */
export async function getCallAdminConfig(deps: CallServiceDeps = {}): Promise<CallConfigResult> {
  const client = deps.client ?? supabaseAdmin;

  if (!deps.client && !isSupabaseConfigured()) {
    throw new CmsCallServiceError(
      'DATABASE_ERROR',
      'La base de datos de Supabase no está configurada en este entorno.',
      503
    );
  }

  const { data, error } = await client
    .from('recruitment_config')
    .select('settings, revision, updated_at')
    .eq('singleton', true)
    .single();

  if (error) {
    throw new CmsCallServiceError(
      'DATABASE_ERROR',
      `No se pudo leer la configuración de convocatoria: ${error.message}`,
      503
    );
  }

  if (!data) {
    throw new CmsCallServiceError(
      'NOT_FOUND',
      'No se encontró el registro de configuración de convocatoria (recruitment_config).',
      404
    );
  }

  return {
    revision: Number(data.revision) || 1,
    settings: normalizeCallPublicSettings(data.settings as Record<string, unknown>),
    updatedAt: data.updated_at || new Date().toISOString(),
  };
}

/**
 * Lectura resiliente exclusivamente para la vista pública `/call`.
 * Degrada elegantemente a `getCallConfigFallback()` (`enabled: false`, fechas por confirmar)
 * si la base de datos no responde.
 */
export async function getCallPublicConfig(deps: CallServiceDeps = {}): Promise<CallConfigResult> {
  try {
    return await getCallAdminConfig(deps);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn('[CMS Call Service] Falló lectura pública de recruitment_config. Usando respaldo seguro:', message);
    return {
      revision: 1,
      settings: getCallConfigFallback(),
      updatedAt: new Date().toISOString(),
    };
  }
}

/**
 * Traduce errores provenientes del RPC transaccional `recruitment_cms_update_call_config`
 * hacia `CmsCallServiceError` tipados.
 */
function mapRpcErrorToServiceError(message: string): CmsCallServiceError {
  const separator = message.indexOf(': ');
  const code = separator > 0 ? message.slice(0, separator) : '';
  const cleanMessage = separator > 0 ? message.slice(separator + 2) : message;

  switch (code) {
    case 'revision_conflict':
      return new CmsCallServiceError('CONCURRENCY_CONFLICT', cleanMessage, 409);
    case 'not_found':
      return new CmsCallServiceError('NOT_FOUND', cleanMessage, 404);
    case 'configuration':
    case 'reason_required':
      return new CmsCallServiceError('VALIDATION_ERROR', cleanMessage, 422);
    default:
      return new CmsCallServiceError('DATABASE_ERROR', `Error al guardar configuración: ${message}`, 500);
  }
}

/**
 * Actualiza los parámetros públicos de Convocatoria en una única transacción atómica SQL
 * (`recruitment_cms_update_call_config`), validando reglas de apertura de recruitment,
 * cronograma/requisitos/enlaces, concurrencia optimista (`revision`), auditoría en
 * `recruitment_config_events` y reactivación de borradores vencidos.
 */
export async function updateCallPublicConfig(
  input: UpdateCmsCallPublicSettingsInput,
  actor: CmsSessionUser,
  deps: CallServiceDeps = {}
): Promise<CallConfigResult> {
  // 1. Validación de permisos RBAC
  const isAuthorized =
    actor.role === 'admin' ||
    // Por rol y no por canPublish: un delegado publica eventos de su área, pero no abre la convocatoria.
    (actor.role === 'approver' && (actor.areaScope === 'ALL' || actor.areaScope === 'GTH'));

  if (!isAuthorized) {
    throw new CmsCallServiceError(
      'FORBIDDEN_AREA',
      'No tienes permisos suficientes para modificar los parámetros de Convocatoria (requiere Admin o Dirección GTH).',
      403
    );
  }

  // 2. Validación de motivo de cambio (auditoría obligatoria)
  if (!input.reason || typeof input.reason !== 'string' || !input.reason.trim()) {
    throw new CmsCallServiceError(
      'VALIDATION_ERROR',
      'Es obligatorio especificar un motivo descriptivo (reason) para la auditoría del cambio.',
      422,
      { field: 'reason' }
    );
  }
  const cleanReason = validateText(input.reason, 'reason', 500, true);

  // 3. Validación estricta de campos entrantes antes de tocar la BD
  const incoming = input.settings || {};
  const patch: Record<string, unknown> = {};
  const publicCallPatch: Record<string, unknown> = {};

  if (incoming.enabled !== undefined) {
    if (typeof incoming.enabled !== 'boolean') {
      throw new CmsCallServiceError('VALIDATION_ERROR', 'El campo enabled debe ser booleano.', 422, { field: 'enabled' });
    }
    patch.enabled = incoming.enabled;
  }

  if (incoming.title !== undefined) {
    patch.title = validateText(incoming.title, 'title', 150, true);
  }

  if (incoming.opensAt !== undefined) {
    patch.opensAt = validateTimezoneIsoDate(incoming.opensAt, 'opensAt');
  }
  if (incoming.closesAt !== undefined) {
    patch.closesAt = validateTimezoneIsoDate(incoming.closesAt, 'closesAt');
  }
  if (incoming.extensionAt !== undefined) {
    patch.extensionAt = validateTimezoneIsoDate(incoming.extensionAt, 'extensionAt');
  }

  if (incoming.subtitle !== undefined) {
    publicCallPatch.subtitle = validateText(incoming.subtitle, 'subtitle', 200, false);
  }
  if (incoming.heroDescription !== undefined) {
    publicCallPatch.heroDescription = validateText(incoming.heroDescription, 'heroDescription', 1000, false);
  }
  if (incoming.scheduleStages !== undefined) {
    publicCallPatch.scheduleStages = validateScheduleStages(incoming.scheduleStages);
  }
  if (incoming.areaRequirements !== undefined) {
    publicCallPatch.areaRequirements = validateAreaRequirements(incoming.areaRequirements);
  }
  if (incoming.registrationUrl !== undefined) {
    publicCallPatch.registrationUrl = validateSafeUrl(incoming.registrationUrl, 'registrationUrl');
  }
  if (incoming.bannerImageUrl !== undefined) {
    publicCallPatch.bannerImageUrl = validateSafeUrl(incoming.bannerImageUrl, 'bannerImageUrl');
  }

  if (Object.keys(publicCallPatch).length > 0) {
    patch.publicCall = publicCallPatch;
  }

  // Validaciones cronológicas previas si se enviaron fechas en el patch
  if (patch.opensAt && patch.closesAt && Date.parse(String(patch.opensAt)) >= Date.parse(String(patch.closesAt))) {
    throw new CmsCallServiceError('VALIDATION_ERROR', 'El cierre debe ser posterior a la apertura.', 422, {
      field: 'closesAt',
    });
  }
  if (patch.extensionAt && patch.closesAt === null) {
    throw new CmsCallServiceError('VALIDATION_ERROR', 'La prórroga requiere una fecha de cierre definida.', 422, {
      field: 'extensionAt',
    });
  }
  if (
    patch.extensionAt &&
    patch.closesAt &&
    Date.parse(String(patch.extensionAt)) < Date.parse(String(patch.closesAt))
  ) {
    throw new CmsCallServiceError(
      'VALIDATION_ERROR',
      'La prórroga debe ser igual o posterior al cierre.',
      422,
      { field: 'extensionAt' }
    );
  }

  if (!Number.isInteger(input.expectedRevision)) {
    throw new CmsCallServiceError(
      'VALIDATION_ERROR',
      'Es obligatorio enviar expectedRevision (la revisión que leyó el editor).',
      422,
      { field: 'expectedRevision' }
    );
  }

  // 4. Ejecución atómica en una sola transacción mediante RPC PostgreSQL
  const rpcArgs = {
    p_expected_revision: input.expectedRevision as number,
    p_patch: patch,
    p_actor: actor.email || 'administracion',
    p_reason: cleanReason,
  };

  let rpcResult: { data: unknown; error: { message: string } | null };

  if (deps.executeRpc) {
    rpcResult = await deps.executeRpc('recruitment_cms_update_call_config', rpcArgs);
  } else {
    const client = deps.client ?? supabaseAdmin;
    if (!deps.client && !isSupabaseConfigured()) {
      throw new CmsCallServiceError(
        'DATABASE_ERROR',
        'La base de datos de Supabase no está configurada en este entorno.',
        503
      );
    }
    const response = await client.rpc('recruitment_cms_update_call_config', rpcArgs);
    rpcResult = { data: response.data, error: response.error };
  }

  if (rpcResult.error) {
    throw mapRpcErrorToServiceError(rpcResult.error.message);
  }

  const payload = (rpcResult.data || {}) as {
    revision?: number;
    settings?: Record<string, unknown>;
    updatedAt?: string;
  };

  return {
    revision: Number(payload.revision) || 1,
    settings: normalizeCallPublicSettings(payload.settings),
    updatedAt: payload.updatedAt || new Date().toISOString(),
  };
}
