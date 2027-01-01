import type { CmsAreaScope, CmsEditorialStatus } from '../../types/cms';

export const CMS_EVENT_CATEGORY_OPTIONS = [
  { value: 'Hackathon', label: 'Hackathon' },
  { value: 'Workshop', label: 'Workshop' },
  { value: 'Charla', label: 'Charla' },
  { value: 'Competencia', label: 'Competencia' },
  { value: 'Panel', label: 'Panel' },
  { value: 'Integración', label: 'Integración' },
  { value: 'Social', label: 'Social' },
  { value: 'Clase', label: 'Clase' },
  { value: 'Summit', label: 'Summit' },
] as const;

export type CmsEventCategoryOption = (typeof CMS_EVENT_CATEGORY_OPTIONS)[number]['value'];

export interface CmsEventViewModel {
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
  category: string;
  area_scope: CmsAreaScope;
  speaker: string | null;
  speaker_image_url: string | null;
  thumbnail_url: string;
  background_image_url: string | null;
  external_url: string | null;
  attendees_count: number;
  highlights: string[];
  is_featured: boolean;
  status: CmsEditorialStatus;
  created_at?: string;
  updated_at?: string;
}

export interface CmsEventFormValues {
  title: string;
  slug: string;
  summary: string;
  description: string;
  eventDate: string;
  endDate: string;
  displayDate: string;
  timeRange: string;
  location: string;
  category: string;
  areaScope: string;
  speaker: string;
  thumbnailUrl: string;
  externalUrl: string;
  attendeesCount: string;
  highlightsText: string;
  isFeatured: boolean;
}

const MAX_EVENT_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB (events-media bucket limit)
const ALLOWED_EVENT_IMAGE_MIME_TYPES = new Set(['image/webp', 'image/png']);

/**
 * Generates a URL-safe kebab-case slug from an event title.
 */
export function slugifyEventTitle(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Converts an ISO-8601 timestamp into a `YYYY-MM-DD` string for `<input type="date">`.
 */
export function toDateInputValue(isoValue: string | null | undefined): string {
  if (!isoValue) return '';
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(isoValue.trim());
  return match ? match[1] : '';
}

/**
 * Converts a `YYYY-MM-DD` date input into an ISO-8601 UTC timestamp accepted by CMS-13.
 */
export function fromDateInputToIso(dateValue: string): string | null {
  const trimmed = dateValue.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00Z`;
  }
  return trimmed;
}

/**
 * Validates that an uploaded event image complies with `events-media` bucket rules
 * (.webp or .png, max 5 MB).
 */
export function validateEventImageFile(file: { type: string; size: number }): {
  valid: boolean;
  error?: string;
} {
  if (!ALLOWED_EVENT_IMAGE_MIME_TYPES.has(file.type)) {
    return {
      valid: false,
      error: 'Formato no permitido. Usa únicamente imágenes WebP (.webp) o PNG (.png).',
    };
  }
  if (file.size > MAX_EVENT_IMAGE_BYTES) {
    return {
      valid: false,
      error: 'La imagen supera el límite máximo de 5 MB permitido para events-media.',
    };
  }
  return { valid: true };
}

/**
 * Maps form values into the exact JSON payload contract expected by CMS-13 endpoints.
 */
export function buildEventPayload(values: CmsEventFormValues): Record<string, unknown> {
  const title = values.title.trim();
  const slug = values.slug.trim() || slugifyEventTitle(title);
  const parsedAttendees = Number.parseInt(values.attendeesCount.trim(), 10);
  const highlights = values.highlightsText
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);

  return {
    title,
    slug,
    summary: values.summary.trim() || null,
    description: values.description.trim(),
    event_date: fromDateInputToIso(values.eventDate),
    end_date: fromDateInputToIso(values.endDate),
    display_date: values.displayDate.trim() || null,
    time_range: values.timeRange.trim() || null,
    location: values.location.trim(),
    category: values.category.trim(),
    area_scope: values.areaScope.trim().toUpperCase(),
    speaker: values.speaker.trim() || null,
    thumbnail_url: values.thumbnailUrl.trim(),
    external_url: values.externalUrl.trim() || null,
    attendees_count: Number.isFinite(parsedAttendees) && parsedAttendees >= 0 ? parsedAttendees : 0,
    highlights,
    is_featured: Boolean(values.isFeatured),
  };
}
