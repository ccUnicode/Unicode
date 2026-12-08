import type { APIRoute } from 'astro';
import {
  archiveCmsEvent,
  listCmsEvents,
  restoreCmsEvent,
  saveCmsEvent,
  type CmsEventRecord,
  type CmsEventStatus,
} from '../../../../lib/cms/events-service';
import { requireUuid } from '../../../../lib/recruitment/service';
import { RecruitmentError } from '../../../../lib/recruitment/validation';
import { canAccessRecruitmentPanel, canEditAllAreaProfiles, sessionStore } from '../../../../lib/session-store';

export const prerender = false;

const env = (key: string): string | undefined => import.meta.env[key] || process.env[key];
const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });

function bearer(request: Request): string {
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer [A-Za-z0-9_.=+/\-]{20,2048}$/.test(authorization)) {
    throw new RecruitmentError('unauthorized', 'No autorizado. Inicia sesión nuevamente.', 401);
  }
  return authorization.slice(7);
}

async function parseBody(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    throw new RecruitmentError('invalid_body', 'La solicitud debe usar JSON.');
  }
  const parsed = await request.json().catch(() => null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RecruitmentError('invalid_body', 'Solicitud JSON inválida.');
  }
  return parsed as Record<string, unknown>;
}

const DEMO_EVENTS: CmsEventRecord[] = [
  {
    id: 'eeeeeeee-eeee-4eee-8eee-000000000001',
    title: 'Tech Day 2026',
    description: 'Jornada de IA, Data e Infraestructura Cloud en el Auditorio CTIC.',
    area: 'ID',
    status: 'published',
    previousStatus: null,
    imageUrl: '/projects/thumbnails/techday-thumbnail.webp',
    eventDate: '2026-04-18T14:00:00Z',
    location: 'Auditorio CTIC - UNI',
    archivedAt: null,
    archivedBy: null,
    archiveReason: '',
    createdAt: '2026-04-01T10:00:00Z',
    updatedAt: '2026-04-10T10:00:00Z',
  },
  {
    id: 'eeeeeeee-eeee-4eee-8eee-000000000002',
    title: 'Frontiers AI Summit 2025',
    description: 'Encuentro sobre automatización, predicción y transformación digital.',
    area: 'ACD',
    status: 'archived',
    previousStatus: 'published',
    imageUrl: null,
    eventDate: '2025-12-18T16:00:00Z',
    location: 'Auditorio FIIS - UNI',
    archivedAt: '2026-01-15T18:00:00Z',
    archivedBy: 'gth@uni.pe',
    archiveReason: 'Evento concluido del ciclo 2025-2',
    createdAt: '2025-11-20T10:00:00Z',
    updatedAt: '2026-01-15T18:00:00Z',
  },
];

export const ALL: APIRoute = async ({ request, params }) => {
  try {
    const session = env('ADMIN_PASSWORD') ? await sessionStore.verify(bearer(request)) : null;
    if (!session || !canAccessRecruitmentPanel(session)) {
      throw new RecruitmentError('unauthorized', 'No autorizado. Inicia sesión nuevamente.', 401);
    }

    const segments = (params.path || '').split('/').filter(Boolean);
    const method = request.method;

    if (session.role === 'demo') {
      if (method !== 'GET') {
        return json({ error: 'La cuenta de demostración solo permite consultar.' }, 403);
      }
      return json({ events: DEMO_EVENTS });
    }

    const actor = session.role === 'director' ? session.email : 'contraseña de administración';
    const scopeArea = canEditAllAreaProfiles(session) ? null : session.role === 'director' ? session.area : null;

    if (segments.length === 0 && method === 'GET') {
      const url = new URL(request.url);
      const status = url.searchParams.get('status') || undefined;
      const area = url.searchParams.get('area') || undefined;
      return json(await listCmsEvents({ status, area }));
    }

    if (segments.length === 0 && method === 'POST') {
      const body = await parseBody(request);
      const targetArea = typeof body.area === 'string' ? body.area.toUpperCase() : '';
      if (!canEditAllAreaProfiles(session) && !(session.role === 'director' && session.area === targetArea)) {
        throw new RecruitmentError('forbidden', 'Solo puedes registrar eventos de tu propia área.', 403);
      }
      const requestedStatus = typeof body.status === 'string' ? (body.status as CmsEventStatus) : 'draft';
      const safeStatus: CmsEventStatus = canEditAllAreaProfiles(session) || requestedStatus !== 'published'
        ? requestedStatus
        : 'pending_review';
      return json(
        await saveCmsEvent({
          id: typeof body.id === 'string' ? body.id : null,
          title: typeof body.title === 'string' ? body.title : '',
          description: typeof body.description === 'string' ? body.description : '',
          area: targetArea,
          status: safeStatus,
          imageUrl: typeof body.imageUrl === 'string' ? body.imageUrl : null,
          eventDate: typeof body.eventDate === 'string' ? body.eventDate : null,
          location: typeof body.location === 'string' ? body.location : '',
        }),
        201
      );
    }

    if (segments.length === 2 && method === 'POST') {
      const id = requireUuid(segments[0]);
      const action = segments[1];
      const body = await parseBody(request).catch(() => ({} as Record<string, unknown>));

      if (action === 'archive') {
        const reason = typeof body.reason === 'string' ? body.reason : '';
        return json(await archiveCmsEvent(id, actor, reason, scopeArea));
      }

      if (action === 'restore') {
        const targetStatus = typeof body.targetStatus === 'string' && ['draft', 'pending_review', 'published'].includes(body.targetStatus)
          ? (body.targetStatus as 'draft' | 'pending_review' | 'published')
          : null;
        return json(await restoreCmsEvent(id, actor, targetStatus, scopeArea));
      }
    }

    return json({ error: 'Ruta no encontrada.', code: 'not_found' }, 404);
  } catch (error) {
    if (error instanceof RecruitmentError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    return json({ error: 'No se pudo completar la solicitud.', code: 'server_error' }, 503);
  }
};
