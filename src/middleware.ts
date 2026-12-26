import { defineMiddleware } from 'astro:middleware';
import { handleCmsMiddleware } from './lib/cms/middleware';

/**
 * Middleware central de Astro para el CMS de UNICODE.
 * Delega en `handleCmsMiddleware` para facilitar pruebas deterministas
 * manteniendo intactas las rutas de Postulaciones (`/admin`, `/admin/recruitment`).
 */
export const onRequest = defineMiddleware((context, next) =>
  handleCmsMiddleware(context, next),
);
