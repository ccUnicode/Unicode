import type { CmsEvent, CmsEventCategory, CmsCallPublicSettings } from '../../types/cms';
import { upcomingEvents, completedEvents } from '../../data/events';

const VALID_EVENT_CATEGORIES = new Set<CmsEventCategory>([
  'Hackathon',
  'Workshop',
  'Charla',
  'Competencia',
  'Panel',
  'Integración',
  'Social',
  'Clase',
  'Summit',
]);

function normalizeFallbackCategory(raw?: string): CmsEventCategory {
  if (raw && VALID_EVENT_CATEGORIES.has(raw as CmsEventCategory)) {
    return raw as CmsEventCategory;
  }
  return 'Charla';
}

/**
 * Genera eventos de respaldo a partir de los datos estáticos de `src/data/events.ts`.
 * Se utiliza ante indisponibilidad temporal de la base de datos para no interrumpir el servicio público.
 */
export function getEventsFallback(): CmsEvent[] {
  const nowIso = new Date().toISOString();

  const upcoming: CmsEvent[] = upcomingEvents.map((e, index) => ({
    id: e.id || `fallback-upcoming-${index}`,
    slug: (e.speaker || `upcoming-${index}`).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    title: e.speaker,
    summary: e.topic,
    description: e.description,
    event_date: nowIso,
    end_date: null,
    display_date: e.date,
    time_range: e.time,
    location: e.location,
    category: 'Charla',
    area_scope: 'DCC',
    speaker: e.speaker,
    speaker_image_url: e.speakerImage || '/mascota/mascota-unicode-fondo-individual.webp',
    thumbnail_url: e.speakerImage || '/mascota/mascota-unicode-fondo-individual.webp',
    background_image_url: e.backgroundImage,
    external_url: e.registrationUrl,
    attendees_count: 0,
    highlights: [],
    is_featured: true,
    status: 'published',
    created_at: nowIso,
    updated_at: nowIso,
  }));

  const completed: CmsEvent[] = completedEvents.map((e, index) => ({
    id: `fallback-completed-${index}`,
    slug: e.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    title: e.title,
    summary: null,
    description: e.description,
    event_date: nowIso,
    end_date: null,
    display_date: e.date,
    time_range: null,
    location: e.location,
    category: normalizeFallbackCategory(e.category),
    area_scope: 'DCC',
    speaker: e.speaker,
    speaker_image_url: null,
    thumbnail_url: e.image,
    background_image_url: null,
    external_url: e.link ?? null,
    attendees_count: e.attendees,
    highlights: e.highlights,
    is_featured: false,
    status: 'published',
    created_at: nowIso,
    updated_at: nowIso,
  }));

  return [...upcoming, ...completed];
}

/**
 * Configuración de respaldo segura para /call ante indisponibilidad de base de datos.
 * Mantiene `enabled: false` y fechas por confirmar para no inventar plazos ni habilitar
 * postulaciones cuando el estado real no pudo verificarse.
 */
export function getCallConfigFallback(): CmsCallPublicSettings {
  return {
    enabled: false,
    title: 'Convocatoria UNICODE',
    subtitle: 'Estado y fechas por confirmar',
    heroDescription:
      'No pudimos consultar el estado actual de la convocatoria en este momento. Vuelve a intentarlo en unos minutos o revisa nuestras redes oficiales.',
    opensAt: null,
    closesAt: null,
    extensionAt: null,
    scheduleStages: [
      {
        id: 'stage-1',
        title: 'Inscripciones y Postulación',
        description: 'Fechas por confirmar.',
        startDate: '',
        endDate: '',
        status: 'upcoming',
        order: 1,
      },
      {
        id: 'stage-2',
        title: 'Evaluación y Entrevistas',
        description: 'Fechas por confirmar.',
        startDate: '',
        endDate: '',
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
        enabled: false,
      },
    ],
    registrationUrl: null,
  };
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
