import { recruitmentRpc } from '../recruitment/database';
import { RecruitmentError } from '../recruitment/validation';
import { AREA_IDS, type AreaId } from '../recruitment/types';

export type CmsEventStatus = 'draft' | 'pending_review' | 'published' | 'archived';

export interface CmsEventRecord {
  id: string;
  title: string;
  description: string;
  area: AreaId;
  status: CmsEventStatus;
  previousStatus: CmsEventStatus | null;
  imageUrl: string | null;
  eventDate: string | null;
  location: string;
  archivedAt: string | null;
  archivedBy: string | null;
  archiveReason: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveCmsEventInput {
  id?: string | null;
  title: string;
  description?: string;
  area: string;
  status?: CmsEventStatus;
  imageUrl?: string | null;
  eventDate?: string | null;
  location?: string;
}

export async function listCmsEvents(options: { status?: string; area?: string } = {}): Promise<{ events: CmsEventRecord[] }> {
  return recruitmentRpc<{ events: CmsEventRecord[] }>('cms_events_list', {
    p_status: options.status || null,
    p_area: options.area || null,
  });
}

export async function saveCmsEvent(input: SaveCmsEventInput): Promise<{ event: CmsEventRecord }> {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > 200) {
    throw new RecruitmentError('configuration', 'El título del evento es obligatorio (máximo 200 caracteres).');
  }

  const area = typeof input.area === 'string' ? input.area.toUpperCase() : '';
  if (!(AREA_IDS as readonly string[]).includes(area)) {
    throw new RecruitmentError('invalid_area', 'Área de evento no válida.');
  }

  const status: CmsEventStatus = input.status && ['draft', 'pending_review', 'published', 'archived'].includes(input.status)
    ? input.status
    : 'draft';

  let eventDate: string | null = null;
  if (input.eventDate) {
    const parsed = Date.parse(input.eventDate);
    if (!Number.isFinite(parsed)) {
      throw new RecruitmentError('configuration', 'Fecha del evento inválida.');
    }
    eventDate = new Date(parsed).toISOString();
  }

  return recruitmentRpc<{ event: CmsEventRecord }>('cms_event_save', {
    p_id: input.id || null,
    p_title: title,
    p_description: (input.description || '').trim().slice(0, 4000),
    p_area: area,
    p_status: status,
    p_image_url: input.imageUrl ? input.imageUrl.trim().slice(0, 500) : null,
    p_event_date: eventDate,
    p_location: (input.location || '').trim().slice(0, 200),
  });
}

export async function archiveCmsEvent(
  id: string,
  actor: string,
  reason = '',
  scopeArea: string | null = null
): Promise<{ event: CmsEventRecord }> {
  return recruitmentRpc<{ event: CmsEventRecord }>('cms_event_archive', {
    p_id: id,
    p_actor: actor,
    p_reason: reason.trim().slice(0, 500),
    p_scope_area: scopeArea,
  });
}

export async function restoreCmsEvent(
  id: string,
  actor: string,
  targetStatus: 'draft' | 'pending_review' | 'published' | null = null,
  scopeArea: string | null = null
): Promise<{ event: CmsEventRecord }> {
  return recruitmentRpc<{ event: CmsEventRecord }>('cms_event_restore', {
    p_id: id,
    p_actor: actor,
    p_target_status: targetStatus,
    p_scope_area: scopeArea,
  });
}
