import { demoApplications, demoVideo } from '../../../lib/recruitment/demo';
import type { APIRoute } from 'astro';
import { canAccessRecruitmentPanel, canEditAllAreaProfiles, managesRecruitment, sessionStore, type AdminSession } from '../../../lib/session-store';
import { directors, removeDirector, saveDirector } from '../../../lib/admin-access';
import { verifyVideoTicket } from '../../../lib/video-ticket';
import { verifyUnsubscribe } from '../../../lib/unsubscribe';
import { streamDriveVideo } from '../../../lib/recruitment-storage';
import * as recruitment from '../../../lib/recruitment/service';
import { withPreviewKey } from '../../../lib/recruitment/database';
import { RecruitmentError } from '../../../lib/recruitment/validation';

export const prerender = false;
const env = (key: string): string | undefined => import.meta.env[key] || process.env[key];
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } });
async function body(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new RecruitmentError('invalid_body', 'La solicitud debe usar JSON.');
  if (Number(request.headers.get('content-length') || 0) > 128 * 1024) throw new RecruitmentError('invalid_body', 'La solicitud es demasiado grande.', 413);
  if (!request.body) throw new RecruitmentError('invalid_body', 'La solicitud está vacía.');
  const reader = request.body.getReader(); const decoder = new TextDecoder(); let size = 0; let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 128 * 1024) {
        await reader.cancel().catch(() => undefined);
        throw new RecruitmentError('invalid_body', 'La solicitud es demasiado grande.', 413);
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  try { return JSON.parse(text); } catch { throw new RecruitmentError('invalid_body', 'Solicitud JSON inválida.'); }
}
function bearer(request: Request): string {
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer [A-Za-z0-9_.=+/\-]{20,2048}$/.test(authorization)) throw new RecruitmentError('unauthorized', 'No autorizado. Usa tu enlace personal o inicia sesión.', 401);
  return authorization.slice(7);
}
async function admin(request: Request): Promise<AdminSession> {
  const session = env('ADMIN_PASSWORD') ? await sessionStore.verify(bearer(request)) : null;
  if (!session) throw new RecruitmentError('unauthorized', 'No autorizado. Inicia sesión nuevamente.', 401);
  return session;
}
const forbidden = () => new RecruitmentError('forbidden', 'Tu cuenta no tiene acceso a esta sección.', 403);
/** Origins this deployment answers to. Behind Vercel, request.url can carry an internal host. */
function allowedOrigins(request: Request): Set<string> {
  const origins = new Set([new URL(request.url).origin]);
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (host) origins.add(`${request.headers.get('x-forwarded-proto')?.split(',')[0].trim() || 'https'}://${host.split(',')[0].trim()}`);
  try { origins.add(new URL(env('RECRUITMENT_BASE_URL') || '').origin); } catch { /* Not configured. */ }
  return origins;
}
/** Returns the browser's origin once it is verified to be this site (used for Drive CORS). */
function sameOrigin(request: Request): string {
  const origin = request.headers.get('origin');
  const allowed = allowedOrigins(request);
  if (origin && !allowed.has(origin)) throw new RecruitmentError('origin_not_allowed', 'Origen de solicitud no autorizado.', 403);
  return origin || [...allowed][allowed.size - 1];
}
const CHUNK = 3 * 1024 * 1024;
/**
 * Signed playback of a Drive video: without `raw` a minimal player page, with `raw` one
 * capped byte range per request (the player keeps asking for the next one).
 */
async function playVideo(request: Request, id: string): Promise<Response> {
  const url = new URL(request.url);
  if (!(await verifyVideoTicket(id, url.searchParams.get('t')))) return new Response('El enlace del video venció. Vuelve a abrirlo desde el panel.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
  if (!url.searchParams.has('raw')) {
    const source = `${url.pathname}?t=${encodeURIComponent(url.searchParams.get('t')!)}&raw=1`;
    return new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Video de postulación</title><style>html,body{margin:0;height:100%;background:#0a0a0a}video{display:block;width:100%;height:100%;object-fit:contain}</style></head><body><video src="${source}" controls autoplay preload="auto" playsinline></video><script>const v=document.querySelector('video');v.play().catch(()=>{v.muted=true;v.play().catch(()=>{});});</script></body></html>`,
      { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'" } });
  }
  const video = await recruitment.videoForPlayback(id);
  const size = video.bytes;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || 'bytes=0-');
  let start = range && range[1] ? Number(range[1]) : 0;
  let end = range && range[2] ? Number(range[2]) : size - 1;
  if (range && !range[1] && range[2]) { start = Math.max(0, size - Number(range[2])); end = size - 1; }
  if (!range || start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
  end = Math.min(end, start + CHUNK - 1, size - 1);
  const drive = await streamDriveVideo({ provider: 'drive', fileId: video.fileId, applicationId: id, uploadId: video.uploadId }, start, end);
  if (!drive.ok || !drive.body) return new Response('No se pudo leer el video.', { status: 502, headers });
  return new Response(drive.body, { status: 206, headers: { ...headers, 'Content-Type': video.contentType, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) } });
}
/**
 * Opt-out of reminders or withdraw application. GET shows the confirmation options;
 * the button, or the mail app's one-click unsubscribe, sends the POST that applies it.
 */
async function optOut(request: Request, id: string): Promise<Response> {
  const page = (title: string, text: string, form = '') => new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#e4e4e7;font-family:system-ui,sans-serif;padding:24px}main{max-width:480px;text-align:center}h1{color:#fff;font-size:22px}p{line-height:1.6;color:#a1a1aa}.buttons{display:flex;flex-wrap:wrap;justify-content:center;gap:12px;margin-top:20px}button{padding:12px 22px;border:0;border-radius:999px;background:#75d32d;color:#0a0a0a;font-weight:700;font-size:14px;cursor:pointer}.btn-danger{background:#dc2626;color:#fff;}</style></head><body><main><h1>${title}</h1><p>${text}</p>${form}</main></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" } });
  const url = new URL(request.url);
  const token = url.searchParams.get('t');
  if (!(await verifyUnsubscribe(id, token))) return page('Enlace no válido', 'Este enlace no es correcto. Usa el que viene en tu correo.');
  const action = url.searchParams.get('action');
  if (request.method === 'POST') {
    if (action === 'withdraw') {
      await recruitment.transition(id, { status: 'withdrawn', reason: 'Postulación retirada por el postulante desde el enlace del correo.' }, 'postulante');
      await recruitment.unsubscribe(id);
      return page('Postulación retirada', 'Tu postulación a UNICODE ha sido retirada y no recibirás más recordatorios.');
    }
    await recruitment.unsubscribe(id);
    return page('Listo', 'Ya no te enviaremos recordatorios. Tu postulación queda guardada.');
  }
  return page('Gestión de correos y postulación', 'Elige qué deseas hacer con tu postulación en UNICODE:',
    `<div class="buttons">
      <form method="post" action="${url.pathname}?t=${encodeURIComponent(token!)}&action=unsubscribe"><button type="submit">Dejar de recibir recordatorios</button></form>
      <form method="post" action="${url.pathname}?t=${encodeURIComponent(token!)}&action=withdraw"><button type="submit" class="btn-danger">Retirar mi postulación</button></form>
    </div>`);
}
export const ALL: APIRoute = ({ request, params }) => withPreviewKey(request.headers.get('x-recruitment-preview'), () => handle(request, params.path));
async function handle(request: Request, rawPath: string | undefined): Promise<Response> {
  try {
    const path = (rawPath || '').split('/'); const method = request.method;
    if (!['GET', 'POST', 'PUT', 'PATCH'].includes(method)) return json({ error: 'Método no permitido.', code: 'method_not_allowed' }, 405);
    // Mail apps send the one-click unsubscribe POST without a browser origin.
    if (path[0] === 'unsubscribe' && path[1] && path.length === 2 && ['GET', 'POST'].includes(method)) return await optOut(request, recruitment.requireUuid(path[1]));
    const origin = method !== 'GET' ? sameOrigin(request) : undefined;
    if (path.join('/') === 'config' && method === 'GET') return json(await recruitment.publicConfig());
    if (path[0] === 'video' && path[1] && path.length === 2 && method === 'GET') return await playVideo(request, recruitment.requireUuid(path[1]));
    if (path.join('/') === 'drafts' && method === 'POST') {
      const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown';
      return json(await recruitment.createDraft(await body(request), new URL(request.url).origin, ip), 201);
    }
    if (path[0] === 'drafts' && path[1]) {
      const id = recruitment.requireUuid(path[1]); const token = bearer(request); const action = path.slice(2).join('/');
      if (!action && method === 'GET') return json(await recruitment.getDraft(id, token));
      if (!action && method === 'PATCH') return json(await recruitment.patchDraft(id, token, await body(request)));
      if (method === 'POST') {
        if (action === 'recording-attempt') return json(await recruitment.recordingAttempt(id, token));
        if (action === 'technical-failure') return json(await recruitment.technicalFailure(id, token, await body(request)));
        if (action === 'video-session') return json(await recruitment.videoSession(id, token, await body(request), origin));
        if (action === 'video-complete') return json(await recruitment.videoComplete(id, token, await body(request)));
        if (action === 'submit') return json(await recruitment.submitDraft(id, token));
        if (action === 'discard') return json(await recruitment.discardDraft(id, token));
      }
    }
    if (path[0] === 'admin') {
      const action = path.slice(1).join('/');
      if (action === 'process-emails' && ['GET', 'POST'].includes(method) && env('CRON_SECRET') && request.headers.get('authorization') === `Bearer ${env('CRON_SECRET')}`) return json(await recruitment.processEmails());
      const session = await admin(request);
      if (action === 'session' && method === 'GET') {
        return json({
          session,
          managesRecruitment: managesRecruitment(session),
          canEditAllAreaProfiles: canEditAllAreaProfiles(session),
          canAccessRecruitmentPanel: canAccessRecruitmentPanel(session),
        });
      }
      if (session.role === 'demo') {
        // Route before every production read/mutation, including arbitrary application IDs.
        if (method !== 'GET') return json({ error: 'La cuenta de demostración solo permite consultar. No se cambió nada ni se enviaron correos.' }, 403);
        if (action === 'area-evaluation') return json(await recruitment.areaEvaluation());
        if (action === 'config') return json(await recruitment.adminConfig());
        if (action === 'config-history') return json({ events: [] });
        if (action === 'templates') return json(await recruitment.getTemplates());
        if (action === 'directors') return json({ directors: [] });
        if (action === 'queue') return json({ queue: [{ id: 'demo-email', applicationId: 'dddddddd-dddd-4ddd-8ddd-000000000001', templateKey: 'submitted', status: 'sent', attempts: 1, nextAttemptAt: null, lastError: null, createdAt: '2026-10-01T15:00:00Z', sentAt: '2026-10-01T15:00:00Z' }] });
        if (path[1] === 'applications') {
          const config = (await recruitment.adminConfig()).config;
          if (path.length === 2) return json(demoApplications(config));
          const id = recruitment.requireUuid(path[2]);
          if (path.length === 3) return json(demoApplications(config, id));
          if (path.length === 4 && path[3] === 'decision') return json(await recruitment.decisionPreview(id, true));
          if (path.length === 4 && path[3] === 'video') return json(demoVideo(config, id));
        }
        throw new RecruitmentError('not_found', 'Ruta no disponible en demostración.', 404);
      }
      if (path[1] === 'applications' && path[3] === 'decision' && path.length === 4 && method === 'GET') return json(await recruitment.decisionPreview(recruitment.requireUuid(path[2])));
      // Every director can play the videos shown in /admin; managing the call stays with GTH.
      if (path[1] === 'applications' && path[3] === 'video' && path.length === 4 && method === 'GET') return json(await recruitment.adminVideo(recruitment.requireUuid(path[2])));
      // Transitioning an application: directors can decide on applicants of their own area; GTH and admin decide on all.
      if (path[1] === 'applications' && path[3] === 'transition' && path.length === 4 && method === 'POST') {
        const id = recruitment.requireUuid(path[2]);
        const actor = session.role === 'director' ? session.email : 'contraseña de administración';
        return json(await recruitment.transition(id, await body(request), actor, session.role === 'director' && session.area !== 'GTH' ? session.area : null));
      }
      if (action === 'area-evaluation') {
        if (method === 'GET') return json(await recruitment.areaEvaluation());
        if (method === 'PUT') return json(await recruitment.closeAreaEvaluation(await body(request), session.role === 'director' ? session.email : 'administración', session.role === 'director' && session.area !== 'GTH' ? session.area : null));
      }
      const actor = session.role === 'director' ? session.email : 'contraseña de administración';
      // Any authenticated director can read call config & revision history, and propose or manage area requirements per role.
      if (action === 'config' && method === 'GET') return json(await recruitment.adminConfig());
      if (action === 'config-history' && method === 'GET') {
        const url = new URL(request.url);
        const limitParam = Number(url.searchParams.get('limit') || '50');
        const kindParam = url.searchParams.get('kind') || null;
        return json(await recruitment.configHistory(Number.isFinite(limitParam) ? limitParam : 50, kindParam));
      }
      if (path[1] === 'area-profiles' && path[2] && path.length === 3 && method === 'PUT') {
        const targetArea = path[2].toUpperCase();
        const payload = await body(request) as Record<string, unknown>;
        const mode = typeof payload.mode === 'string' ? payload.mode : 'propose';
        if (!['publish', 'propose', 'approve', 'reject'].includes(mode)) {
          throw new RecruitmentError('configuration', 'Modo de operación inválido.');
        }
        if (mode !== 'propose' && !canEditAllAreaProfiles(session)) throw forbidden();
        if (mode === 'propose' && !canEditAllAreaProfiles(session) && !(session.role === 'director' && session.area === targetArea)) {
          throw forbidden();
        }
        const expectedRevision = typeof payload.expectedRevision === 'number' ? payload.expectedRevision : null;
        return json(await recruitment.saveAreaProfile(targetArea, payload, mode as 'publish' | 'propose' | 'approve' | 'reject', actor, expectedRevision));
      }
      if (!managesRecruitment(session)) throw forbidden();
      if (action === 'directors' && method === 'GET') return json(await directors());
      if (action === 'directors' && method === 'PUT') return json(await directors(await body(request), actor));
      if (action === 'directors' && method === 'POST') return json(await saveDirector(await body(request), actor));
      if (action === 'directors/remove' && method === 'POST') return json(await removeDirector(await body(request), actor));
      if (action === 'config' && ['PUT', 'PATCH'].includes(method)) return json(await recruitment.saveConfig(await body(request), actor));
      if (action === 'applications' && method === 'GET') return json(await recruitment.adminApplications());
      if (path[1] === 'applications' && path[2]) {
        const id = recruitment.requireUuid(path[2]);
        if (path.length === 3 && method === 'GET') return json(await recruitment.adminApplications(id));
        if (path[3] === 'transition' && path.length === 4 && method === 'POST') return json(await recruitment.transition(id, await body(request), actor));
        if (path[3] === 'delete' && path.length === 4 && method === 'POST') return json(await recruitment.deleteApplication(id, actor));
        if (path[3] === 'video' && path.length === 4 && method === 'GET') return json(await recruitment.adminVideo(id));
      }
      if (action === 'templates' && method === 'GET') return json(await recruitment.getTemplates());
      if (action === 'templates' && method === 'PUT') return json(await recruitment.saveTemplates(await body(request)));
      if (action === 'queue' && method === 'GET') return json(await recruitment.getQueue());
      if (action === 'process-emails' && method === 'POST') return json(await recruitment.processEmails());
      if (action === 'preview-link' && method === 'POST') return json(await recruitment.createPreviewLink(origin!));
      if (action === 'preview-link/disable' && method === 'POST') return json(await recruitment.disablePreviewLink());
      if (action === 'purge-tests' && method === 'POST') return json(await recruitment.purgeTestApplications());
      if (action === 'remind-all' && method === 'POST') return json(await recruitment.remindAll(actor));
    }
    return json({ error: 'Ruta no encontrada.', code: 'not_found' }, 404);
  } catch (error) {
    if (error instanceof RecruitmentError) return json({ error: error.message, code: error.code }, error.status);
    return json({ error: 'No se pudo completar la solicitud. Intenta nuevamente.', code: 'server_error' }, 503);
  }
}
