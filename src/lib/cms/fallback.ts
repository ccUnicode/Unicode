import {
  CMS_EVENT_CATEGORIES,
  type CmsCallPublicSettings,
  type CmsEvent,
  type CmsEventCategory,
  type CmsPublicAlliance,
} from '../../types/cms';
import { upcomingEvents, completedEvents } from '../../data/events';

const DEFAULT_FALLBACK_CATEGORY: CmsEventCategory = 'Charla';
const DEFAULT_FALLBACK_THUMBNAIL = '/mascota/mascota-unicode-fondo-individual.webp';

function toSlug(value: string, fallback: string): string {
  const normalized = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || fallback;
}

function normalizeEventCategory(category?: string | null): CmsEventCategory {
  if (!category) return DEFAULT_FALLBACK_CATEGORY;
  const trimmed = category.trim();
  return (CMS_EVENT_CATEGORIES as readonly string[]).includes(trimmed)
    ? (trimmed as CmsEventCategory)
    : DEFAULT_FALLBACK_CATEGORY;
}

/**
 * Genera eventos de respaldo a partir de los datos estáticos de `src/data/events.ts`,
 * alineados con el contrato único snake_case de `public.cms_events`.
 * Se utiliza ante indisponibilidad temporal de la base de datos para no interrumpir el servicio público.
 */
export function getEventsFallback(): CmsEvent[] {
  const nowIso = new Date().toISOString();

  const upcoming: CmsEvent[] = upcomingEvents.map((e, index) => ({
    id: e.id || `fallback-upcoming-${index}`,
    slug: toSlug(e.speaker, `upcoming-event-${index + 1}`),
    title: e.speaker,
    summary: e.topic || null,
    description: e.description,
    event_date: nowIso,
    end_date: null,
    display_date: e.date || null,
    time_range: e.time || null,
    location: e.location,
    category: DEFAULT_FALLBACK_CATEGORY,
    area_scope: 'DCC',
    speaker: e.speaker || null,
    speaker_image_url: e.speakerImage || null,
    thumbnail_url: e.speakerImage || DEFAULT_FALLBACK_THUMBNAIL,
    background_image_url: e.backgroundImage || null,
    external_url: e.registrationUrl || null,
    attendees_count: 0,
    highlights: [],
    is_featured: true,
    status: 'published',
    created_by: null,
    reviewed_by: null,
    published_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  }));

  const completed: CmsEvent[] = completedEvents.map((e, index) => ({
    id: `fallback-completed-${index}`,
    slug: toSlug(e.title, `completed-event-${index + 1}`),
    title: e.title,
    summary: e.description.slice(0, 160),
    description: e.description,
    event_date: nowIso,
    end_date: null,
    display_date: e.date || null,
    time_range: null,
    location: e.location,
    category: normalizeEventCategory(e.category),
    area_scope: 'DCC',
    speaker: e.speaker || null,
    speaker_image_url: null,
    thumbnail_url: e.image || DEFAULT_FALLBACK_THUMBNAIL,
    background_image_url: null,
    external_url: e.link ? e.link : null,
    attendees_count: Number.isInteger(e.attendees) && e.attendees >= 0 ? e.attendees : 0,
    highlights: Array.isArray(e.highlights) ? e.highlights : [],
    is_featured: false,
    status: 'published',
    created_by: null,
    reviewed_by: null,
    published_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  }));

  return [...upcoming, ...completed];
}

/**
 * Configuración de respaldo por defecto para /call ante fallas de base de datos.
 */
export function getCallConfigFallback(): CmsCallPublicSettings {
  return {
    enabled: true,
    title: 'Convocatoria General',
    subtitle: 'Únete al Centro Cultural UNICODE',
    heroDescription:
      'Buscamos estudiantes apasionados por la tecnología, la innovación y el trabajo en equipo.',
    opensAt: null,
    closesAt: null,
    extensionAt: null,
    scheduleStages: [
      {
        id: 'stage-1',
        title: 'Inscripciones y Postulación',
        description: 'Registro de datos personales y área de interés.',
        startDate: new Date().toISOString(),
        endDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        status: 'active',
        order: 1,
      },
      {
        id: 'stage-2',
        title: 'Evaluación y Entrevistas',
        description: 'Revisión de perfiles y entrevistas por directores de área.',
        startDate: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString(),
        endDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
        status: 'upcoming',
        order: 2,
      },
    ],
    areaRequirements: [
      {
        areaId: 'ID',
        name: 'Investigación y Desarrollo',
        description: 'Desarrollo de software, investigación tecnológica y proyectos open-source.',
        requirements: ['Compromiso semanal de 6 horas', 'Interés en desarrollo web o IA'],
        profiles: ['Frontend Developer', 'Backend Developer', 'Data Analyst'],
        enabled: true,
      },
    ],
    registrationUrl: '/postular',
  };
}

/**
 * Respaldo estático de organizaciones aliadas para el carrusel del Home (`alliances.astro`)
 * ante ausencia de variables `.env` o indisponibilidad temporal de Supabase.
 * Preserva exactamente los factores de normalización visual originales (`logo_scale` y `logo_brightness`).
 */
export function getAlliancesFallback(): CmsPublicAlliance[] {
  const fallbackItems: ReadonlyArray<{
    slug: string;
    name: string;
    file: string;
    scale: number;
    brightness: number;
  }> = [
    {
      slug: 'centro-cultural-de-ciberseguridad',
      name: 'Centro Cultural de Ciberseguridad',
      file: 'centro-cultural-de-ciberseguridad.png',
      scale: 1.0,
      brightness: 200,
    },
    {
      slug: 'cibersec-uni',
      name: 'Cibersec UNI',
      file: 'cibersec-uni.png',
      scale: 1.8,
      brightness: 200,
    },
    {
      slug: 'data-science-research-peru',
      name: 'Data Science Research Peru',
      file: 'data-science-research-peru.png',
      scale: 0.85,
      brightness: 200,
    },
    {
      slug: 'iahe-uni',
      name: 'IAHE UNI',
      file: 'iahe-uni.jpeg',
      scale: 1.0,
      brightness: 200,
    },
    {
      slug: 'ieee-computer-society-upc',
      name: 'IEEE Computer Society UPC',
      file: 'ieee-computer-society-upc.png',
      scale: 1.0,
      brightness: 200,
    },
    {
      slug: 'innova-unmsm',
      name: 'Innova UNMSM',
      file: 'innova-unmsm.jpeg',
      scale: 1.0,
      brightness: 200,
    },
    {
      slug: 'lead-utp',
      name: 'Lead UTP',
      file: 'lead-utp.jpg',
      scale: 2.8,
      brightness: 250,
    },
  ];

  return fallbackItems.map((item, index) => ({
    id: `fallback-alliance-${index + 1}`,
    slug: item.slug,
    name: item.name,
    logo_url: `/alliance-logos/${item.file}`,
    website_url: null,
    logo_scale: item.scale,
    logo_brightness: item.brightness,
    display_order: index + 1,
    published_at: null,
  }));
}

/**
 * Envuelve una consulta con fallback seguro y logueo estandarizado de errores.
 */
export async function withFallback<T>(
  operation: () => Promise<T>,
  fallbackValue: T | (() => T),
  contextName: string
): Promise<T> {
  try {
    return await operation();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[CMS Fallback] Operación '${contextName}' falló. Usando datos de respaldo. Causa:`, message);
    return typeof fallbackValue === 'function' ? (fallbackValue as () => T)() : fallbackValue;
  }
}
