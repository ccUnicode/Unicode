/**
 * Validaciones estrictas y sanitización para el módulo de Proyectos (`public.cms_projects`).
 * Reutiliza el generador de slugs, validador UUID y reglas editoriales compartidas.
 */
import {
  CMS_AREA_SCOPES,
  CMS_CONTENT_STATUSES,
  CMS_PROJECT_IMAGE_POSITIONS,
  CMS_PROJECT_STATUSES,
  type CmsAreaScope,
  type CmsContentStatus,
  type CmsProjectCreateInput,
  type CmsProjectFilters,
  type CmsProjectImagePosition,
  type CmsProjectOperationalStatus,
  type CmsProjectTeamMember,
  type CmsProjectUpdateInput,
} from '../../types/cms';
import { CmsError } from './errors';
import {
  generateEventSlug,
  validateStatusTransitionInput,
  validateUuid,
} from './events-validation';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const MAX_PG_INT32 = 2_147_483_647;
const MAX_SCREENSHOTS = 12;
const MAX_TEAM_MEMBERS = 30;
const MAX_TECH_STACK_ITEMS = 30;

export { validateStatusTransitionInput, validateUuid };

export function generateProjectSlug(title: string): string {
  return generateEventSlug(title);
}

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
      { [fieldKey]: 'Campo obligatorio.' },
    );
  }
  const cleaned = value.trim().normalize('NFC');
  if (!cleaned) {
    throw new CmsError('validation_error', `El campo ${fieldLabel} no puede estar vacío.`, 400, {
      [fieldKey]: 'No puede estar vacío.',
    });
  }
  if (cleaned.length > maxLength) {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} excede el máximo de ${maxLength} caracteres.`,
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

function readOptionalString(
  value: unknown,
  fieldLabel: string,
  maxLength: number,
  fieldKey: string,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new CmsError('validation_error', `El campo ${fieldLabel} debe ser texto.`, 400, {
      [fieldKey]: 'Debe ser texto.',
    });
  }
  const cleaned = value.trim().normalize('NFC');
  if (!cleaned) return null;
  if (cleaned.length > maxLength) {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} excede el máximo de ${maxLength} caracteres.`,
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

function validateSafeUrl(
  value: unknown,
  fieldLabel: string,
  required: boolean,
  fieldKey: string,
): string | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    if (required) {
      throw new CmsError('validation_error', `El campo ${fieldLabel} es obligatorio.`, 400, {
        [fieldKey]: 'Campo obligatorio.',
      });
    }
    return null;
  }

  if (typeof value !== 'string') {
    throw new CmsError('validation_error', `El campo ${fieldLabel} debe ser una URL válida.`, 400, {
      [fieldKey]: 'URL inválida.',
    });
  }

  const cleaned = value.trim();
  if (cleaned.length > 2048 || /[\u0000-\u0020\u007f]/.test(cleaned)) {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} contiene espacios o caracteres no permitidos.`,
      400,
      { [fieldKey]: 'URL insegura o malformada.' },
    );
  }

  if (cleaned.startsWith('/')) {
    if (cleaned.startsWith('//')) {
      throw new CmsError(
        'validation_error',
        `El campo ${fieldLabel} no puede iniciar con '//'.`,
        400,
        { [fieldKey]: 'Ruta relativa inválida.' },
      );
    }
    return cleaned;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} debe ser una URL https://, http:// o una ruta relativa '/...'.`,
      400,
      { [fieldKey]: 'URL inválida.' },
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} utiliza un protocolo no permitido (${parsed.protocol}). Solo se acepta https://, http:// o ruta relativa '/...'.`,
      400,
      { [fieldKey]: 'Protocolo no permitido.' },
    );
  }

  return cleaned;
}

function validateSlugValue(rawSlug: unknown, fallbackTitle?: string): string {
  const candidate =
    rawSlug === undefined || rawSlug === null || (typeof rawSlug === 'string' && !rawSlug.trim())
      ? fallbackTitle
        ? generateProjectSlug(fallbackTitle)
        : ''
      : typeof rawSlug === 'string'
        ? rawSlug.trim().toLowerCase()
        : '';

  if (!candidate || candidate.length > 160 || !SLUG_REGEX.test(candidate)) {
    throw new CmsError(
      'validation_error',
      'El campo slug debe estar en formato kebab-case (solo minúsculas, números y guiones, máx. 160 caracteres).',
      400,
      { slug: 'Formato kebab-case requerido.' },
    );
  }
  return candidate;
}

function validateAreaScope(value: unknown): CmsAreaScope {
  if (typeof value !== 'string') {
    throw new CmsError(
      'validation_error',
      `El área (area_scope) es obligatoria. Valores permitidos: ${CMS_AREA_SCOPES.join(', ')}.`,
      400,
      { area_scope: 'Área inválida.' },
    );
  }
  const normalized = value.trim().toUpperCase();
  if (!(CMS_AREA_SCOPES as readonly string[]).includes(normalized)) {
    throw new CmsError(
      'validation_error',
      `Área inválida (${value}). Valores permitidos: ${CMS_AREA_SCOPES.join(', ')}.`,
      400,
      { area_scope: 'Sigla de área no reconocida.' },
    );
  }
  return normalized as CmsAreaScope;
}

function validateContentStatus(value: unknown): CmsContentStatus {
  if (
    typeof value !== 'string' ||
    !(CMS_CONTENT_STATUSES as readonly string[]).includes(value.trim())
  ) {
    throw new CmsError(
      'validation_error',
      `Estado editorial inválido. Valores permitidos: ${CMS_CONTENT_STATUSES.join(', ')}.`,
      400,
      { status: 'Estado editorial inválido.' },
    );
  }
  return value.trim() as CmsContentStatus;
}

function validateProjectStatus(value: unknown, defaultValue: CmsProjectOperationalStatus = 'Active'): CmsProjectOperationalStatus {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (
    typeof value !== 'string' ||
    !(CMS_PROJECT_STATUSES as readonly string[]).includes(value.trim())
  ) {
    throw new CmsError(
      'validation_error',
      `El campo project_status es inválido. Valores permitidos: ${CMS_PROJECT_STATUSES.join(', ')}.`,
      400,
      { project_status: 'Debe ser Active o Inactive.' },
    );
  }
  return value.trim() as CmsProjectOperationalStatus;
}

function validateImagePosition(value: unknown): CmsProjectImagePosition {
  if (value === undefined || value === null || value === '') return 'center';
  if (
    typeof value !== 'string' ||
    !(CMS_PROJECT_IMAGE_POSITIONS as readonly string[]).includes(value.trim().toLowerCase())
  ) {
    throw new CmsError(
      'validation_error',
      `El campo image_position es inválido. Valores permitidos: ${CMS_PROJECT_IMAGE_POSITIONS.join(', ')}.`,
      400,
      { image_position: `Valores permitidos: ${CMS_PROJECT_IMAGE_POSITIONS.join(', ')}.` },
    );
  }
  return value.trim().toLowerCase() as CmsProjectImagePosition;
}

function validateDisplayOrder(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_PG_INT32) {
    throw new CmsError(
      'validation_error',
      `El campo display_order debe ser un número entero entre 0 y ${MAX_PG_INT32}.`,
      400,
      { display_order: `Debe ser entero entre 0 y ${MAX_PG_INT32}.` },
    );
  }
  return value;
}

function validateBooleanField(
  value: unknown,
  fieldLabel: string,
  defaultValue: boolean,
  fieldKey: string,
): boolean {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'boolean') {
    throw new CmsError(
      'validation_error',
      `El campo ${fieldLabel} debe ser booleano (true/false).`,
      400,
      { [fieldKey]: 'Debe ser booleano.' },
    );
  }
  return value;
}

function validateScreenshots(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new CmsError(
      'validation_error',
      'El campo screenshots debe ser un arreglo de URLs.',
      400,
      { screenshots: 'Debe ser un arreglo.' },
    );
  }
  if (value.length > MAX_SCREENSHOTS) {
    throw new CmsError(
      'validation_error',
      `El campo screenshots admite como máximo ${MAX_SCREENSHOTS} capturas.`,
      400,
      { screenshots: `Máximo ${MAX_SCREENSHOTS} capturas.` },
    );
  }

  const cleaned: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item === 'string' && !item.trim()) continue;
    const validUrl = validateSafeUrl(item, `captura screenshots[${i}]`, true, 'screenshots')!;
    cleaned.push(validUrl);
  }
  return cleaned;
}

function validateLinkedInValue(value: unknown, index: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new CmsError(
      'validation_error',
      `El campo team[${index}].linkedin debe ser texto.`,
      400,
      { team: 'LinkedIn inválido.' },
    );
  }
  const cleaned = value.trim();
  if (!cleaned) return null;
  if (cleaned.length > 500 || /[\u0000-\u0020\u007f]/.test(cleaned)) {
    throw new CmsError(
      'validation_error',
      `El campo team[${index}].linkedin contiene caracteres no permitidos.`,
      400,
      { team: 'LinkedIn inválido.' },
    );
  }

  // Si incluye esquema explícito, solo se permite https:// o http://
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) {
    const parsedUrl = validateSafeUrl(cleaned, `team[${index}].linkedin`, true, 'team');
    return parsedUrl;
  }

  if (cleaned.startsWith('//') || cleaned.startsWith('/')) {
    throw new CmsError(
      'validation_error',
      `El campo team[${index}].linkedin debe ser un usuario de LinkedIn o una URL https:// válida.`,
      400,
      { team: 'Formato de LinkedIn inválido.' },
    );
  }

  return cleaned;
}

function validateTeam(value: unknown): CmsProjectTeamMember[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new CmsError(
      'validation_error',
      'El campo team debe ser un arreglo de integrantes.',
      400,
      { team: 'Debe ser un arreglo.' },
    );
  }
  if (value.length > MAX_TEAM_MEMBERS) {
    throw new CmsError(
      'validation_error',
      `El campo team admite como máximo ${MAX_TEAM_MEMBERS} integrantes.`,
      400,
      { team: `Máximo ${MAX_TEAM_MEMBERS} integrantes.` },
    );
  }

  return value.map((entry, index) => {
    const obj = assertPlainObject(
      entry,
      `Cada integrante en team[${index}] debe ser un objeto válido.`,
    );
    const name = readRequiredString(obj.name, `nombre del integrante team[${index}].name`, 150, 'team');
    const linkedin = validateLinkedInValue(obj.linkedin, index);
    const image = validateSafeUrl(obj.image, `imagen del integrante team[${index}].image`, false, 'team');
    const role = readOptionalString(obj.role, `rol del integrante team[${index}].role`, 100, 'team');

    return {
      name,
      linkedin,
      image,
      ...(role !== null ? { role } : {}),
    };
  });
}

function validateTechStack(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new CmsError(
      'validation_error',
      'El campo tech_stack debe ser un arreglo de textos.',
      400,
      { tech_stack: 'Debe ser un arreglo.' },
    );
  }
  if (value.length > MAX_TECH_STACK_ITEMS) {
    throw new CmsError(
      'validation_error',
      `El campo tech_stack admite como máximo ${MAX_TECH_STACK_ITEMS} tecnologías.`,
      400,
      { tech_stack: `Máximo ${MAX_TECH_STACK_ITEMS} tecnologías.` },
    );
  }

  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new CmsError(
        'validation_error',
        'Cada elemento de tech_stack debe ser texto.',
        400,
        { tech_stack: 'Elementos inválidos.' },
      );
    }
    const text = item.trim().normalize('NFC');
    if (!text) continue;
    if (text.length > 60 || CONTROL_CHARS_REGEX.test(text)) {
      throw new CmsError(
        'validation_error',
        'Cada tecnología en tech_stack debe tener como máximo 60 caracteres válidos.',
        400,
        { tech_stack: 'Etiqueta demasiado larga o con caracteres no permitidos.' },
      );
    }
    const key = text.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(text);
    }
  }
  return cleaned;
}

export function validateCreateProjectInput(input: unknown): CmsProjectCreateInput {
  const source = assertPlainObject(input);

  const title = readRequiredString(source.title, 'título (title)', 200, 'title');
  const description = readRequiredString(source.description, 'descripción corta (description)', 2000, 'description');
  const long_description = readRequiredString(
    source.long_description,
    'descripción extendida (long_description)',
    15_000,
    'long_description',
  );
  const area_scope = validateAreaScope(source.area_scope);
  const thumbnail_url = validateSafeUrl(
    source.thumbnail_url,
    'miniatura (thumbnail_url)',
    true,
    'thumbnail_url',
  )!;

  const slug = validateSlugValue(source.slug, title);
  const project_status = validateProjectStatus(source.project_status, 'Active');
  const faculty_badge =
    source.faculty_badge === undefined ||
    source.faculty_badge === null ||
    (typeof source.faculty_badge === 'string' && !source.faculty_badge.trim())
      ? area_scope
      : readRequiredString(source.faculty_badge, 'etiqueta visible (faculty_badge)', 40, 'faculty_badge');
  const category = readOptionalString(source.category, 'categoría (category)', 60, 'category');
  const is_featured = validateBooleanField(source.is_featured, 'is_featured', false, 'is_featured');
  const image_position = validateImagePosition(source.image_position);
  const screenshots = validateScreenshots(source.screenshots);
  const team = validateTeam(source.team);
  const tech_stack = validateTechStack(source.tech_stack);
  const external_url = validateSafeUrl(source.external_url, 'enlace externo (external_url)', false, 'external_url');
  const repo_url = validateSafeUrl(source.repo_url, 'repositorio (repo_url)', false, 'repo_url');
  const display_order = validateDisplayOrder(source.display_order);
  const status = source.status === undefined ? 'draft' : validateContentStatus(source.status);

  return {
    slug,
    title,
    description,
    long_description,
    project_status,
    area_scope,
    faculty_badge,
    category,
    is_featured,
    thumbnail_url,
    image_position,
    screenshots,
    team,
    tech_stack,
    external_url,
    repo_url,
    display_order,
    status,
  };
}

export function validateUpdateProjectInput(input: unknown): CmsProjectUpdateInput {
  const source = assertPlainObject(input);

  if (Object.hasOwn(source, 'status')) {
    throw new CmsError(
      'validation_error',
      'El estado editorial no se actualiza por este endpoint; utiliza PATCH /api/cms/projects/:id/status.',
      400,
      { status: 'Usa el endpoint dedicado /status.' },
    );
  }

  const patch: CmsProjectUpdateInput = {};

  if (Object.hasOwn(source, 'slug')) {
    patch.slug = validateSlugValue(source.slug);
  }
  if (Object.hasOwn(source, 'title')) {
    patch.title = readRequiredString(source.title, 'título (title)', 200, 'title');
  }
  if (Object.hasOwn(source, 'description')) {
    patch.description = readRequiredString(
      source.description,
      'descripción corta (description)',
      2000,
      'description',
    );
  }
  if (Object.hasOwn(source, 'long_description')) {
    patch.long_description = readRequiredString(
      source.long_description,
      'descripción extendida (long_description)',
      15_000,
      'long_description',
    );
  }
  if (Object.hasOwn(source, 'project_status')) {
    patch.project_status = validateProjectStatus(source.project_status);
  }
  if (Object.hasOwn(source, 'area_scope')) {
    patch.area_scope = validateAreaScope(source.area_scope);
  }
  if (Object.hasOwn(source, 'faculty_badge')) {
    patch.faculty_badge = readRequiredString(
      source.faculty_badge,
      'etiqueta visible (faculty_badge)',
      40,
      'faculty_badge',
    );
  }
  if (Object.hasOwn(source, 'category')) {
    patch.category = readOptionalString(source.category, 'categoría (category)', 60, 'category');
  }
  if (Object.hasOwn(source, 'is_featured')) {
    patch.is_featured = validateBooleanField(source.is_featured, 'is_featured', false, 'is_featured');
  }
  if (Object.hasOwn(source, 'thumbnail_url')) {
    patch.thumbnail_url = validateSafeUrl(
      source.thumbnail_url,
      'miniatura (thumbnail_url)',
      true,
      'thumbnail_url',
    )!;
  }
  if (Object.hasOwn(source, 'image_position')) {
    patch.image_position = validateImagePosition(source.image_position);
  }
  if (Object.hasOwn(source, 'screenshots')) {
    patch.screenshots = validateScreenshots(source.screenshots);
  }
  if (Object.hasOwn(source, 'team')) {
    patch.team = validateTeam(source.team);
  }
  if (Object.hasOwn(source, 'tech_stack')) {
    patch.tech_stack = validateTechStack(source.tech_stack);
  }
  if (Object.hasOwn(source, 'external_url')) {
    patch.external_url = validateSafeUrl(
      source.external_url,
      'enlace externo (external_url)',
      false,
      'external_url',
    );
  }
  if (Object.hasOwn(source, 'repo_url')) {
    patch.repo_url = validateSafeUrl(source.repo_url, 'repositorio (repo_url)', false, 'repo_url');
  }
  if (Object.hasOwn(source, 'display_order')) {
    patch.display_order = validateDisplayOrder(source.display_order);
  }

  if (Object.keys(patch).length === 0) {
    throw new CmsError(
      'validation_error',
      'Debes enviar al menos un campo editable válido para actualizar.',
      400,
    );
  }

  return patch;
}

export function validateProjectFilters(
  raw: URLSearchParams | Record<string, unknown>,
): CmsProjectFilters {
  const getParam = (key: string): unknown =>
    raw instanceof URLSearchParams ? raw.get(key) ?? undefined : raw[key];

  const statusRaw = getParam('status');
  const projectStatusRaw = getParam('project_status');
  const areaRaw = getParam('area_scope');
  const featuredRaw = getParam('is_featured');
  const searchRaw = getParam('search');
  const pageRaw = getParam('page');
  const pageSizeRaw = getParam('pageSize');

  const filters: CmsProjectFilters = {
    page: 1,
    pageSize: 20,
  };

  if (statusRaw !== undefined && statusRaw !== '') {
    filters.status = validateContentStatus(statusRaw);
  }

  if (projectStatusRaw !== undefined && projectStatusRaw !== '') {
    filters.project_status = validateProjectStatus(projectStatusRaw);
  }

  if (areaRaw !== undefined && areaRaw !== '') {
    filters.area_scope = validateAreaScope(areaRaw);
  }

  if (featuredRaw !== undefined && featuredRaw !== '') {
    if (featuredRaw === true || featuredRaw === 'true') filters.is_featured = true;
    else if (featuredRaw === false || featuredRaw === 'false') filters.is_featured = false;
    else {
      throw new CmsError(
        'validation_error',
        'El filtro is_featured debe ser true o false.',
        400,
        { is_featured: 'Valor booleano inválido.' },
      );
    }
  }

  if (searchRaw !== undefined && searchRaw !== '') {
    if (typeof searchRaw !== 'string') {
      throw new CmsError('validation_error', 'El filtro search debe ser texto.', 400);
    }
    const cleaned = searchRaw.trim().normalize('NFC');
    if (cleaned.length > 120 || CONTROL_CHARS_REGEX.test(cleaned)) {
      throw new CmsError(
        'validation_error',
        'El término de búsqueda no puede exceder 120 caracteres ni contener caracteres de control.',
        400,
      );
    }
    if (cleaned) filters.search = cleaned;
  }

  if (pageRaw !== undefined && pageRaw !== '') {
    const pageNum = typeof pageRaw === 'number' ? pageRaw : Number(pageRaw);
    if (!Number.isInteger(pageNum) || pageNum < 1) {
      throw new CmsError('validation_error', 'El parámetro page debe ser un entero >= 1.', 400, {
        page: 'Entero >= 1.',
      });
    }
    filters.page = pageNum;
  }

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
