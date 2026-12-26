/**
 * Validaciones estrictas, sanitización y reglas de calibración visual
 * para la tabla `public.cms_alliances` (CMS-23).
 */
import {
  CMS_ALLIANCE_BRIGHTNESS_LIMITS,
  CMS_ALLIANCE_SCALE_LIMITS,
  CMS_CONTENT_STATUSES,
  type CmsAllianceCreateInput,
  type CmsAllianceFilters,
  type CmsAllianceStatusTransitionInput,
  type CmsAllianceUpdateInput,
  type CmsContentStatus,
} from '../../types/cms';
import {
  validateRejectionComment,
  validateReviewComment,
} from './editorial-workflow';
import { CmsError } from './errors';
import { validateUuid } from './events-validation';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const ALLOWED_UPDATE_KEYS = new Set([
  'slug',
  'name',
  'logo_url',
  'website_url',
  'logo_scale',
  'logo_brightness',
  'display_order',
  'is_active',
]);

function assertPlainObject(
  value: unknown,
  message = 'El cuerpo debe ser un objeto JSON válido.',
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CmsError('invalid_body', message, 400);
  }
  return value as Record<string, unknown>;
}

function readRequiredString(
  value: unknown,
  fieldLabel: string,
  maxLength: number,
  fieldKey: string,
): string {
  if (typeof value !== 'string') {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} es obligatorio y debe ser texto.`,
      400,
      { [fieldKey]: 'Debe ser una cadena de texto no vacía.' },
    );
  }
  const cleaned = value.trim().normalize('NFC');
  if (!cleaned) {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} es obligatorio.`,
      400,
      { [fieldKey]: 'No puede estar vacío.' },
    );
  }
  if (cleaned.length > maxLength) {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} no puede exceder ${maxLength} caracteres.`,
      400,
      { [fieldKey]: `Máximo ${maxLength} caracteres.` },
    );
  }
  if (CONTROL_CHARS_REGEX.test(cleaned)) {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} contiene caracteres de control no permitidos.`,
      400,
      { [fieldKey]: 'Contiene caracteres no permitidos.' },
    );
  }
  return cleaned;
}

export function generateAllianceSlug(name: string): string {
  const normalized = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 160)
    .replace(/-+$/g, '');

  if (!normalized || !SLUG_REGEX.test(normalized)) {
    throw new CmsError(
      'validation_error',
      'No se pudo autogenerar un slug válido a partir del nombre; ingresa un slug en formato kebab-case.',
      400,
      { slug: 'Slug inválido.' },
    );
  }

  return normalized;
}

export function validateAllianceSlug(rawSlug: unknown, fallbackName?: string): string {
  if ((rawSlug === undefined || rawSlug === null || rawSlug === '') && fallbackName) {
    return generateAllianceSlug(fallbackName);
  }

  const slug = readRequiredString(rawSlug, 'slug', 160, 'slug').toLowerCase();
  if (!SLUG_REGEX.test(slug)) {
    throw new CmsError(
      'validation_error',
      'El slug solo puede contener letras minúsculas, números y guiones simples (kebab-case).',
      400,
      { slug: 'Formato kebab-case requerido (ej. cibersec-uni).' },
    );
  }
  return slug;
}

export function validateAllianceLogoUrl(value: unknown): string {
  const cleaned = readRequiredString(value, 'logo_url', 2048, 'logo_url');

  // Permitir rutas locales relativas seguras (/alliance-logos/...)
  if (cleaned.startsWith('/') && !cleaned.startsWith('//') && !cleaned.includes('\\')) {
    return cleaned;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new CmsError(
      'validation_error',
      'El campo logo_url debe ser una URL válida (https:// o ruta relativa /...).',
      400,
      { logo_url: 'URL de logotipo inválida.' },
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CmsError(
      'validation_error',
      'El campo logo_url solo acepta protocolos http o https.',
      400,
      { logo_url: 'Protocolo no permitido.' },
    );
  }

  return cleaned;
}

export function validateAllianceWebsiteUrl(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new CmsError(
      'validation_error',
      'El campo website_url debe ser una cadena de texto o nulo.',
      400,
      { website_url: 'Tipo inválido.' },
    );
  }

  const cleaned = value.trim();
  if (!cleaned) return null;

  if (cleaned.length > 2048 || CONTROL_CHARS_REGEX.test(cleaned)) {
    throw new CmsError(
      'validation_error',
      'El campo website_url excede la longitud máxima o contiene caracteres no permitidos.',
      400,
      { website_url: 'URL inválida.' },
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new CmsError(
      'validation_error',
      'El sitio web oficial debe ser una URL completa válida (ej. https://ejemplo.org).',
      400,
      { website_url: 'Debe iniciar con https:// o http://.' },
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CmsError(
      'validation_error',
      'El sitio web oficial solo admite protocolos http o https.',
      400,
      { website_url: 'Protocolo no permitido.' },
    );
  }

  return parsed.toString();
}

export function validateLogoScale(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return CMS_ALLIANCE_SCALE_LIMITS.DEFAULT;
  }

  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    throw new CmsError(
      'validation_error',
      'El campo logo_scale debe ser un número válido.',
      400,
      { logo_scale: 'Número requerido.' },
    );
  }

  const rounded = Math.round(num * 100) / 100;
  if (rounded < CMS_ALLIANCE_SCALE_LIMITS.MIN || rounded > CMS_ALLIANCE_SCALE_LIMITS.MAX) {
    throw new CmsError(
      'validation_error',
      `El factor logo_scale debe estar entre ${CMS_ALLIANCE_SCALE_LIMITS.MIN.toFixed(2)} y ${CMS_ALLIANCE_SCALE_LIMITS.MAX.toFixed(2)}.`,
      400,
      {
        logo_scale: `Rango permitido: ${CMS_ALLIANCE_SCALE_LIMITS.MIN.toFixed(2)} a ${CMS_ALLIANCE_SCALE_LIMITS.MAX.toFixed(2)}.`,
      },
    );
  }

  return rounded;
}

export function validateLogoBrightness(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return CMS_ALLIANCE_BRIGHTNESS_LIMITS.DEFAULT;
  }

  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(num)) {
    throw new CmsError(
      'validation_error',
      'El campo logo_brightness debe ser un número entero.',
      400,
      { logo_brightness: 'Entero requerido.' },
    );
  }

  if (num < CMS_ALLIANCE_BRIGHTNESS_LIMITS.MIN || num > CMS_ALLIANCE_BRIGHTNESS_LIMITS.MAX) {
    throw new CmsError(
      'validation_error',
      `El brillo logo_brightness debe estar entre ${CMS_ALLIANCE_BRIGHTNESS_LIMITS.MIN}% y ${CMS_ALLIANCE_BRIGHTNESS_LIMITS.MAX}%.`,
      400,
      {
        logo_brightness: `Rango permitido: ${CMS_ALLIANCE_BRIGHTNESS_LIMITS.MIN} a ${CMS_ALLIANCE_BRIGHTNESS_LIMITS.MAX}.`,
      },
    );
  }

  return num;
}

export function validateDisplayOrder(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return 0;
  }

  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(num) || num < 0 || num > 10000) {
    throw new CmsError(
      'validation_error',
      'El orden de visualización (display_order) debe ser un entero entre 0 y 10000.',
      400,
      { display_order: 'Entero entre 0 y 10000.' },
    );
  }

  return num;
}

function validateBooleanField(
  value: unknown,
  defaultValue: boolean,
  fieldKey: string,
): boolean {
  if (value === undefined || value === null) return defaultValue;
  if (typeof value !== 'boolean') {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldKey} debe ser booleano (true o false).`,
      400,
      { [fieldKey]: 'Booleano requerido.' },
    );
  }
  return value;
}

function validateContentStatus(
  value: unknown,
  defaultStatus: CmsContentStatus = 'draft',
): CmsContentStatus {
  if (value === undefined || value === null || value === '') {
    return defaultStatus;
  }
  if (
    typeof value !== 'string' ||
    !(CMS_CONTENT_STATUSES as readonly string[]).includes(value.trim())
  ) {
    throw new CmsError(
      'validation_error',
      `Estado editorial inválido. Valores permitidos: ${CMS_CONTENT_STATUSES.join(', ')}.`,
      400,
      { status: 'Estado editorial no válido.' },
    );
  }
  return value.trim() as CmsContentStatus;
}

export function validateCreateAllianceInput(rawInput: unknown): CmsAllianceCreateInput {
  const body = assertPlainObject(rawInput);

  const name = readRequiredString(body.name, 'name', 150, 'name');
  const slug = validateAllianceSlug(body.slug, name);
  const logo_url = validateAllianceLogoUrl(body.logo_url);
  const website_url = validateAllianceWebsiteUrl(body.website_url);
  const logo_scale = validateLogoScale(body.logo_scale);
  const logo_brightness = validateLogoBrightness(body.logo_brightness);
  const display_order = validateDisplayOrder(body.display_order);
  const is_active = validateBooleanField(body.is_active, true, 'is_active');
  const status = validateContentStatus(body.status, 'draft');

  return {
    slug,
    name,
    logo_url,
    website_url,
    logo_scale,
    logo_brightness,
    display_order,
    is_active,
    status,
  };
}

export function validateUpdateAllianceInput(rawInput: unknown): CmsAllianceUpdateInput {
  const body = assertPlainObject(rawInput);

  if ('status' in body) {
    throw new CmsError(
      'validation_error',
      'El estado editorial no se modifica por PATCH general; utiliza PATCH /api/cms/alliances/:id/status.',
      400,
      { status: 'Usa el endpoint de transición de estado.' },
    );
  }

  for (const key of Object.keys(body)) {
    if (!ALLOWED_UPDATE_KEYS.has(key)) {
      throw new CmsError(
        'validation_error',
        `El campo '${key}' no es editable o no existe en cms_alliances.`,
        400,
        { [key]: 'Campo no permitido.' },
      );
    }
  }

  const patch: CmsAllianceUpdateInput = {};

  if ('name' in body) {
    patch.name = readRequiredString(body.name, 'name', 150, 'name');
  }
  if ('slug' in body) {
    patch.slug = validateAllianceSlug(body.slug);
  }
  if ('logo_url' in body) {
    patch.logo_url = validateAllianceLogoUrl(body.logo_url);
  }
  if ('website_url' in body) {
    patch.website_url = validateAllianceWebsiteUrl(body.website_url);
  }
  if ('logo_scale' in body) {
    patch.logo_scale = validateLogoScale(body.logo_scale);
  }
  if ('logo_brightness' in body) {
    patch.logo_brightness = validateLogoBrightness(body.logo_brightness);
  }
  if ('display_order' in body) {
    patch.display_order = validateDisplayOrder(body.display_order);
  }
  if ('is_active' in body) {
    patch.is_active = validateBooleanField(body.is_active, true, 'is_active');
  }

  if (Object.keys(patch).length === 0) {
    throw new CmsError(
      'validation_error',
      'Debes enviar al menos un campo válido para actualizar la alianza.',
      400,
    );
  }

  return patch;
}

export function validateAllianceStatusTransitionInput(
  rawInput: unknown,
): CmsAllianceStatusTransitionInput {
  const body = assertPlainObject(rawInput);

  if (body.status === undefined || body.status === null || body.status === '') {
    throw new CmsError(
      'validation_error',
      'El campo status es obligatorio para cambiar el estado editorial.',
      400,
      { status: 'Estado destino requerido.' },
    );
  }

  const status = validateContentStatus(body.status);
  const rawComment = body.review_comment;
  const review_comment =
    status === 'draft' && typeof rawComment === 'string' && rawComment.trim()
      ? validateRejectionComment(rawComment)
      : validateReviewComment(rawComment);

  return {
    status,
    ...(review_comment !== undefined ? { review_comment } : {}),
  };
}

function readRawParam(raw: URLSearchParams | Record<string, unknown>, key: string): unknown {
  return raw instanceof URLSearchParams ? raw.get(key) ?? undefined : raw[key];
}

export function validateAllianceFilters(
  raw: CmsAllianceFilters | URLSearchParams | Record<string, unknown>,
): CmsAllianceFilters {
  const source = raw instanceof URLSearchParams ? raw : { ...raw };
  const filters: CmsAllianceFilters = {
    page: 1,
    pageSize: 50,
  };

  const statusRaw = readRawParam(source, 'status');
  if (typeof statusRaw === 'string' && statusRaw.trim()) {
    filters.status = validateContentStatus(statusRaw.trim());
  }

  const activeRaw = readRawParam(source, 'is_active');
  if (activeRaw !== undefined && activeRaw !== null && activeRaw !== '') {
    if (typeof activeRaw === 'boolean') {
      filters.is_active = activeRaw;
    } else if (activeRaw === 'true' || activeRaw === '1') {
      filters.is_active = true;
    } else if (activeRaw === 'false' || activeRaw === '0') {
      filters.is_active = false;
    } else {
      throw new CmsError(
        'validation_error',
        'El filtro is_active debe ser true o false.',
        400,
        { is_active: 'Usa true o false.' },
      );
    }
  }

  const searchRaw = readRawParam(source, 'search');
  if (typeof searchRaw === 'string' && searchRaw.trim()) {
    const cleaned = searchRaw.trim().normalize('NFC');
    if (cleaned.length > 120 || CONTROL_CHARS_REGEX.test(cleaned)) {
      throw new CmsError(
        'validation_error',
        'El término de búsqueda es inválido o excede 120 caracteres.',
        400,
        { search: 'Máximo 120 caracteres sin controles.' },
      );
    }
    filters.search = cleaned;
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

export { validateUuid };
