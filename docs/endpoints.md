# Especificación de Endpoints (API)

Este documento contiene la especificación técnica de los endpoints de la API local de la plataforma, detallando métodos HTTP, cabeceras, parámetros, payloads de petición, códigos de estado HTTP y ejemplos de respuesta.

---

## 1. `POST /api/apply`

Registra la postulación de un candidato para el proceso de convocatoria actual.

*   **Autenticación**: Ninguna (Acceso público).
*   **Cabeceras Requeridas**:
    *   `Content-Type: application/json`
    *   `X-Requested-With: XMLHttpRequest` (Protección básica CSRF)
*   **Cuerpo de la Petición (JSON)**:
    ```json
    {
      "first_name": "string (obligatorio, máx. 150 caracteres)",
      "last_name": "string (obligatorio, máx. 150 caracteres)",
      "email": "string (obligatorio, formato correo electrónico, máx. 150 caracteres)",
      "phone": "string (obligatorio, exactamente 9 dígitos numéricos)",
      "university": "string (obligatorio, máx. 150 caracteres)",
      "career": "string (obligatorio, máx. 150 caracteres)",
      "university_semester": "string (obligatorio, ciclo académico: '1'-'10' o '0' para egresado)",
      "first_choice_area": "string (obligatorio, área: GTH|ACD|RRPP|DCC|ID)",
      "second_choice_area": "string (opcional, área: GTH|ACD|RRPP|DCC|ID)",
      "application_reason": "string (obligatorio, máx. 2000 caracteres)"
    }
    ```

### Respuestas:
*   **200 OK**: Registro exitoso.
    ```json
    {
      "message": "¡Inscripción recibida correctamente!"
    }
    ```
*   **400 Bad Request**: Datos obligatorios faltantes o con formato/longitud no válida.
    ```json
    {
      "error": "El formato del correo electrónico no es válido."
    }
    ```
*   **403 Forbidden**: Solicitud no iniciada desde el cliente oficial (falta cabecera CSRF).
    ```json
    {
      "error": "Solicitud no autorizada."
    }
    ```
*   **409 Conflict**: Candidato ya registrado (restricción por correo electrónico único).
    ```json
    {
      "error": "Este correo electrónico ya ha sido registrado."
    }
    ```
*   **429 Too Many Requests**: Límite de envíos excedido (máx. 3 por IP en 10 minutos).
    ```json
    {
      "error": "Has enviado demasiadas postulaciones. Intenta de nuevo en unos minutos."
    }
    ```

---

## 2. `POST /api/admin-login`

Autentica al administrador y genera una sesión sin estado.

*   **Autenticación**: Ninguna.
*   **Cabeceras Requeridas**: `Content-Type: application/json`
*   **Cuerpo de la Petición (JSON)**:
    ```json
    {
      "password": "string (obligatorio)"
    }
    ```

### Respuestas:
*   **200 OK**: Credencial correcta. Retorna el token firmado HMAC.
    ```json
    {
      "success": true,
      "token": "payloadBase64.firmaHexadecimal"
    }
    ```
*   **401 Unauthorized**: Contraseña incorrecta. Indica intentos restantes antes del bloqueo.
    ```json
    {
      "error": "Contraseña incorrecta.",
      "attemptsRemaining": 4
    }
    ```
*   **429 Too Many Requests**: Bloqueo activo tras 5 intentos fallidos (bloqueo por 15 minutos).
    ```json
    {
      "error": "Demasiados intentos fallidos. Cuenta bloqueada por 15 minutos.",
      "locked": true,
      "remainingSeconds": 900
    }
    ```

---

## 3. `POST /api/admin-logout`

Invalida la sesión activa en el cliente.

*   **Autenticación**: Requiere token de sesión (opcional en esta capa debido al diseño stateless).
*   **Respuesta**:
    ```json
    {
      "success": true
    }
    ```

---

## 4. `GET /api/admin-applicants`

Retorna la lista de postulantes registrados con opciones de filtrado y ordenamiento.

*   **Autenticación**: Requiere token de sesión en la cabecera.
*   **Cabeceras Requeridas**: `Authorization: Bearer <token>`
*   **Parámetros de Consulta (Query Params)**:
    *   `area` (GTH|ACD|RRPP|DCC|ID) - Filtra por área de interés.
    *   `option` (all|first|second) - Filtra por prioridad de opción seleccionada.
    *   `order` (recent|priority) - Criterio de ordenamiento (por fecha de registro o por prioridad de opción).

### Respuestas:
*   **200 OK**: Retorna el listado estructurado de postulantes.
    ```json
    {
      "data": [
        {
          "id": "550e8400-e29b-41d4-a716-446655440000",
          "first_name": "Pedro",
          "last_name": "Ramos",
          "email": "pedro.ramos@uni.pe",
          "phone": "987654321",
          "university": "UNI",
          "career": "Ingeniería de Sistemas",
          "university_semester": "6",
          "first_choice_area": "ID",
          "second_choice_area": "DCC",
          "application_reason": "Motivación para aprender desarrollo...",
          "created_at": "2026-06-14T21:30:00.000Z"
        }
      ],
      "total": 1
    }
    ```
*   **401 Unauthorized**: Token de sesión ausente, inválido o expirado.
    ```json
    {
      "error": "No autorizado. Inicia sesión nuevamente."
    }
    ```

---

## 5. Arquitectura de Clientes Supabase en Astro SSR

Para garantizar seguridad absoluta, rendimiento y trazabilidad en las operaciones del CMS, la plataforma implementa una separación estricta entre clientes de Supabase según el contexto de ejecución:

| Cliente | Credencial Utilizada | Ámbito de Ejecución | Propósito y Reglas RLS |
| :--- | :--- | :--- | :--- |
| **`getCmsServiceClient()` / `getCmsAdminClient()` (`service_role`)** | `SUPABASE_SERVICE_ROLE_KEY` | **Exclusivamente Servidor** (Endpoints `/api/cms/*`, SSR Frontmatter en rutas administrativas protegidas). | Omite RLS para ejecutar mutaciones validadas por middleware, escribir en `cms_audit_logs`, actualizar `recruitment_config` e interactuar con el bucket `cms-media`. **Estrictamente prohibido exponerlo al cliente.** |
| **Cliente Autenticado (Sesión CMS)** | JWT de usuario autenticado / Cookies HTTP-Only | Servidor (Astro Middleware / `Astro.locals.user`). | Asocia la identidad del usuario (`id`, `email`, `role`, `dbRole`, `areaScope`, `canPublish`) para validar autorizaciones antes de ejecutar cualquier mutación en el backend. |
| **`getCmsAnonClient()` / `getCmsPublicClient()` (Cliente Anónimo)** | `PUBLIC_SUPABASE_ANON_KEY` | Servidor (Vistas públicas SSR) y Cliente (Landing pública). | Sujeto a **RLS estricto**: solo permite operaciones `SELECT` sobre registros con estado editorial `status = 'published'`, garantizando que borradores o contenidos en revisión nunca sean accesibles. |

---

## 6. Endpoints Internos del CMS (`/api/cms/*`)

Todos los endpoints administrativos requieren autenticación mediante sesión válida resuelta por `src/middleware.ts` (`Astro.locals.user`) o cabecera `Authorization: Bearer <jwt>`, y emiten cabeceras de prevención de caché:
```http
Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0
Pragma: no-cache
Expires: 0
```

Formato estándar de respuesta exitosa (en endpoints de autenticación y utilidades):
```json
{
  "success": true,
  "data": { ... },
  "meta": {
    "timestamp": "2026-11-22T16:00:00.000Z",
    "total": 1,
    "limit": 20,
    "offset": 0
  }
}
```

Formato estándar de respuesta de error:
```json
{
  "success": false,
  "error": {
    "code": "UNAUTHORIZED | FORBIDDEN_AREA | INVALID_STATUS_TRANSITION | NOT_FOUND | CONCURRENCY_CONFLICT | VALIDATION_ERROR",
    "message": "Mensaje legible para el usuario o interfaz.",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-22T16:00:00.000Z"
  }
}
```

---

### 6.0. Autenticación y Sesión del CMS (`/api/cms/auth/*`)

Endpoints dedicados al inicio, cierre y consulta de la sesión administrativa mediante Supabase Auth y cookies HTTP-Only seguras (`sb-access-token` y `sb-refresh-token`). Tras iniciar sesión en `/admin/login`, el usuario es redirigido por defecto a `/admin/dashboard` (sin segmento `/cms`), manteniendo separados los paneles de Postulaciones (`/admin` y `/admin/recruitment`).

#### 6.0.1. `POST /api/cms/auth/login`
Autentica a un usuario con credenciales oficiales en Supabase Auth y valida que posea permisos activos en `cms_user_permissions`.

*   **Autenticación**: Pública (Acceso libre para inicio de sesión).
*   **Cabeceras Requeridas**: `Content-Type: application/json`
*   **Cuerpo de la Petición (JSON)**:
    ```json
    {
      "email": "director.id@ccunicode.org",
      "password": "Password123!"
    }
    ```
*   **Cookies Establecidas**:
    *   `sb-access-token`: JWT de acceso de Supabase (HTTP-Only, Secure en producción, SameSite=Lax, Max-Age=7 días).
    *   `sb-refresh-token`: Token de refresco de sesión (HTTP-Only, Secure en producción, SameSite=Lax, Max-Age=7 días).
*   **Respuesta 200 OK**:
    ```json
    {
      "success": true,
      "data": {
        "user": {
          "id": "e3b0c442-98fc-1c14-9afb-4c2dd84f3c95",
          "email": "director.id@ccunicode.org",
          "role": "approver",
          "dbRole": "director",
          "areaScope": "ID",
          "canPublish": true
        },
        "redirectTo": "/admin/dashboard"
      },
      "meta": { "timestamp": "2026-11-23T12:00:00.000Z" }
    }
    ```
*   **Respuesta 401 Unauthorized**:
    ```json
    {
      "success": false,
      "error": {
        "code": "UNAUTHORIZED",
        "message": "Credenciales inválidas o cuenta sin permisos activos en el CMS.",
        "details": null
      },
      "meta": { "timestamp": "2026-11-23T12:00:00.000Z" }
    }
    ```

#### 6.0.2. `POST /api/cms/auth/logout`
Cierra la sesión activa en Supabase Auth e invalida y elimina las cookies HTTP-Only.

*   **Autenticación**: Pública / Opcional.
*   **Respuesta 200 OK**: `{ "success": true, "data": { "message": "Sesión finalizada correctamente." }, "meta": { "timestamp": "..." } }`

#### 6.0.3. `GET /api/cms/auth/me`
Retorna los datos de identidad y permisos del usuario actualmente autenticado (derivado de `Astro.locals.user`).

*   **Autenticación**: Obligatoria (Requiere cookie de sesión válida).
*   **Respuesta 200 OK**: `{ "success": true, "data": { "user": { ... } }, "meta": { "timestamp": "..." } }`
*   **Respuesta 401 Unauthorized**: No hay ninguna sesión activa en el CMS.

---

### 6.1. CMS Unicode — Eventos (`/api/cms/events`) — Implementado (CMS-13)

Conjunto de endpoints SSR (`export const prerender = false`) para administrar el módulo de Eventos y Novedades (`public.cms_events`) con auditoría atómica en `public.cms_audit_logs`.

#### Matriz de Permisos de Eventos
*   **Autenticación**: Reutiliza `Astro.locals.user` inyectado por `src/middleware.ts` (#187) — evitando releer cookies vencidas tras una renovación automática — con fallback a `Authorization: Bearer <jwt>` o cookie `sb-access-token` / `cms-access-token` cuando se invoca fuera del middleware.
*   **Flujo editorial por rol y `area_scope`**:
    *   `admin` (`ALL`): Acceso total en todas las áreas (`GET`, `POST`, `PATCH`, `/status`, `DELETE`).
    *   `dcc` (`ALL`): Crea, edita, publica directamente (1 paso) y archiva en todas las áreas. No puede eliminar definitivamente (`DELETE`).
    *   `director` (`<AREA>`): Crea, edita, publica directamente (1 paso), aprueba (`pending_review` → `published`), devuelve a borrador (`pending_review` → `draft`) y archiva únicamente dentro de su `area_scope`.
    *   `delegate` (`<AREA>`): Crea, edita, publica directamente (1 paso), archiva y restaura dentro de su propio `area_scope`, además de poder usar `'draft'` o `'pending_review'` de forma opcional. Todo cambio queda registrado con su `actor_id` y `actor_email` en `cms_audit_logs` (y `reviewed_by` + `published_at` al publicar). Recibe `403 Forbidden` si intenta acceder/mutar otra área, aprobar/devolver un envío en `pending_review` o eliminar definitivamente (`DELETE`).

#### 6.1.1. `GET /api/cms/events`
Lista eventos paginados filtrando automáticamente por el `area_scope` del actor cuando su rol es `director` o `delegate`.

*   **Autenticación**: Obligatoria (`admin`, `dcc`, `director`, `delegate`).
*   **Parámetros de Consulta (Query Params)**:
    *   `status` *(opcional)*: `draft` | `pending_review` | `published` | `archived`.
    *   `category` *(opcional)*: `Hackathon` | `Workshop` | `Charla` | `Competencia` | `Panel` | `Integración` | `Social` | `Clase` | `Summit`.
    *   `area_scope` *(opcional)*: `ALL` | `ID` | `RRPP` | `GTH` | `ACD` | `DCC` | `LGE` | `FIN`. Para `director` o `delegate`, si difiere de su propio `area_scope` retorna `403`.
    *   `is_featured` *(opcional)*: `true` | `false`.
    *   `search` *(opcional)*: Búsqueda por coincidencia parcial en `title`, `slug` o `speaker` (máx. 120 chars).
    *   `page` *(opcional, default: 1)*: Número de página (`>= 1`).
    *   `pageSize` *(opcional, default: 20)*: Cantidad de registros por página (`1..100`).
*   **Respuesta `200 OK`**:
    ```json
    {
      "data": [
        {
          "id": "e3b0c442-98fc-1c14-9afb-4c2dd84f3c95",
          "slug": "software-week-2026",
          "title": "Software Week 2026",
          "summary": "Congreso anual de ingeniería y tecnología",
          "description": "Congreso organizado por UNICODE en la FIIS-UNI.",
          "event_date": "2026-09-01T09:00:00-05:00",
          "end_date": "2026-09-05T18:00:00-05:00",
          "display_date": "1 – 5 Set",
          "time_range": "09:00 AM – 05:00 PM",
          "location": "Auditorio FIIS - UNI",
          "category": "Workshop",
          "area_scope": "DCC",
          "speaker": "Ponentes invitados",
          "thumbnail_url": "/events/software-week-banner.webp",
          "external_url": "https://luma.com/software-week",
          "attendees_count": 0,
          "highlights": ["Software", "Networking"],
          "is_featured": true,
          "status": "published",
          "published_at": "2026-08-20T14:30:00.000Z"
        }
      ],
      "pagination": { "page": 1, "pageSize": 20, "total": 12, "totalPages": 1 }
    }
    ```

#### 6.1.2. `POST /api/cms/events`
Crea un nuevo evento y registra la acción `'create'` en `cms_audit_logs`. Si `slug` no se envía, se autogenera en formato `kebab-case` desde `title`.

*   **Cabeceras Requeridas**: `Content-Type: application/json`
*   **Cuerpo de la Petición (JSON)**:
    ```json
    {
      "title": "Taller de Introducción a Supabase",
      "slug": "taller-introduccion-supabase",
      "summary": "Aprende Supabase desde cero con el equipo de ID.",
      "description": "Sesión práctica sobre diseño relacional y RLS en PostgreSQL.",
      "event_date": "2026-12-05T15:00:00-05:00",
      "end_date": "2026-12-05T17:00:00-05:00",
      "display_date": "5 Dic 2026",
      "time_range": "03:00 PM – 05:00 PM",
      "location": "Virtual (Google Meet)",
      "category": "Workshop",
      "area_scope": "ID",
      "speaker": "Alejandro Velarde",
      "thumbnail_url": "/events/supabase-workshop.webp",
      "external_url": "https://luma.com/unicode-supabase",
      "attendees_count": 0,
      "highlights": ["Supabase", "PostgreSQL"],
      "is_featured": false,
      "status": "draft"
    }
    ```
*   **Respuestas**:
    *   `201 Created`: `{ "data": { ...eventoCreado } }`
    *   `400 Bad Request`: Campos obligatorios faltantes, categoría/área inválida, `end_date < event_date` o URL insegura.
    *   `401 Unauthorized`: Sesión ausente, inválida o expirada.
    *   `403 Forbidden`: El usuario intenta crear en otra área o su cuenta no tiene acceso activo al CMS.
    *   `409 Conflict`: El `slug` ya existe (`code: "duplicate_slug"`).

#### 6.1.3. `GET /api/cms/events/:id`
Obtiene el detalle de un evento específico validando formato UUID y pertenencia a `area_scope`.
*   **Respuestas**: `200 OK`, `400 Bad Request` (`invalid_id`), `401 Unauthorized`, `403 Forbidden`, `404 Not Found`.

#### 6.1.4. `PATCH /api/cms/events/:id`
Actualiza campos editables de un evento y registra `'update'` con `changed_fields` en `cms_audit_logs`. No admite cambiar `status` directamente (usar `PATCH /api/cms/events/:id/status`).
*   **Permisos por área**: Un `delegate` puede editar eventos en cualquier estado dentro de su propio `area_scope`, pero recibe `403 Forbidden` al intentar editar eventos de otra área o moverlos fuera de su `area_scope`.
*   **Respuestas**: `200 OK`, `400 Bad Request`, `401 Unauthorized`, `403 Forbidden`, `404 Not Found`, `409 Conflict`.

#### 6.1.5. `DELETE /api/cms/events/:id`
Elimina definitivamente un evento y deja traza en `cms_audit_logs` (`metadata.operation = "hard_delete"`). Para retirar un evento sin borrarlo del historial, usar `PATCH /api/cms/events/:id/status` con `status: "archived"`. **Exclusivo para el rol `admin` (`area_scope = 'ALL'`).**
*   **Respuestas**: `200 OK` (`{ "deleted": true, "id": "..." }`), `401 Unauthorized`, `403 Forbidden`, `404 Not Found`.

#### 6.1.6. `PATCH /api/cms/events/:id/status`
Ejecuta una transición formal del ciclo de vida editorial (`draft`, `pending_review`, `published`, `archived`) validando el flujo editorial según `CMS_ALLOWED_TRANSITIONS_BY_ROLE` y registrando la acción (`submit_review`, `approve_publish`, `reject_to_draft`, `archive`, `restore`) en `cms_audit_logs`.
*   **Autenticación**:
    *   Transición `draft` → `pending_review`: `delegate`, `director`, `dcc` o `admin`.
    *   Publicación directa (`draft` → `published`), archivado y restauración: `delegate` o `director` (en su área), `dcc` o `admin`.
    *   Aprobación o devolución de un envío (`pending_review` → `published` / `draft`): Exclusivamente `director` (en su área), `dcc` o `admin`.
*   **Cuerpo de la Petición (JSON)**:
    ```json
    {
      "status": "published",
      "review_comment": "Contenido, enlaces de registro y banner validados por Dirección."
    }
    ```
*   **Respuestas**: `200 OK` (asigna automáticamente `reviewed_by` y `published_at` al publicar), `400 Bad Request` (`invalid_transition`), `401 Unauthorized`, `403 Forbidden`, `404 Not Found`, `409 Conflict` (`status_conflict`).

---

### 6.2. `GET /api/cms/call-config` *(planificado)*
Obtiene los parámetros públicos de la vista `/call` desde `recruitment_config.settings`.

*   **Autenticación**: Obligatoria (`admin` o `area_scope: 'GTH'`).
*   **Respuesta 200 OK**:
    ```json
    {
      "success": true,
      "data": {
        "revision": 4,
        "settings": {
          "enabled": true,
          "title": "Convocatoria 2026-II",
          "opensAt": "2026-08-01T00:00:00-05:00",
          "closesAt": "2026-08-31T23:59:59-05:00",
          "scheduleStages": [
            { "id": "stage-1", "title": "Inscripciones", "status": "completed", "order": 1 },
            { "id": "stage-2", "title": "Entrevistas", "status": "active", "order": 2 }
          ],
          "areaRequirements": [
            { "areaId": "ID", "name": "Investigación y Desarrollo", "requirements": ["..."], "enabled": true }
          ]
        }
      }
    }
    ```

---

### 6.3. `PUT /api/cms/call-config` *(planificado)*
Actualiza atómicamente los parámetros públicos de Convocatoria con control de concurrencia optimista y auditoría.

*   **Autenticación**: Exclusivamente `admin` o Director de `GTH`.
*   **Cabeceras Requeridas**: `Content-Type: application/json`
*   **Cuerpo de la Petición (JSON)**:
    ```json
    {
      "expectedRevision": 4,
      "settings": {
        "enabled": false,
        "closesAt": "2026-09-05T23:59:59-05:00"
      },
      "reason": "Cierre de recepción de postulaciones por límite de capacidad alcanzado."
    }
    ```
*   **Protocolo de Ejecución**:
    1. Verifica que la revisión actual en base de datos coincida con `expectedRevision`. Si no coincide, rechaza con `409 Conflict`.
    2. Aplica la mutación, incrementando atómicamente `revision = revision + 1`.
    3. Registra el evento en `recruitment_config_events` con el diferencial del cambio y la justificación.
*   **Respuestas**:
    *   **200 OK**: Parámetros actualizados exitosamente con la nueva revisión.
    *   **409 Conflict**: Conflicto de edición concurrente (`CONCURRENCY_CONFLICT`). El cliente debe recargar los datos antes de reintentar.

---

### 6.4. `POST /api/cms/media/upload` *(planificado)*
Genera una URL firmada o sube directamente un archivo multimedia al bucket `cms-media` de Supabase Storage.

*   **Autenticación**: Obligatoria.
*   **Restricciones**:
    *   Formatos permitidos: WebP, PNG, JPG, SVG.
    *   Tamaño máximo: 3 MB por imagen.
*   **Cuerpo de la Petición**: `multipart/form-data` con campo `file` y carpeta destino (`events/`, `call/`, `alliances/`).
*   **Respuesta 200 OK**:
    ```json
    {
      "success": true,
      "data": {
        "path": "events/software-week-banner.webp",
        "publicUrl": "https://<supabase-project>.supabase.co/storage/v1/object/public/cms-media/events/software-week-banner.webp"
      }
    }
    ```

---

## 7. Estrategia de Caché SWR e Invalidación

Para resolver la disyuntiva entre **LCP < 2.5s** e **inmediatez de publicación**, el sistema implementa la arquitectura Stale-While-Revalidate en capa de CDN (Vercel Edge / Cloudflare):

```mermaid
sequenceDiagram
    autonumber
    actor Usuario as Navegador Público
    participant CDN as Vercel Edge Cache (CDN)
    participant Astro as Astro SSR Server
    participant DB as Supabase (PostgreSQL)

    Usuario->>CDN: GET /events
    alt Caché vigente (edad < 60s)
        CDN-->>Usuario: 200 OK (Instantáneo desde memoria Edge, < 50ms)
    else Caché envejecida (60s < edad < 660s)
        CDN-->>Usuario: 200 OK (Stale content inmediato, < 50ms)
        CDN-)Astro: Revalidación asíncrona en segundo plano
        Astro->>DB: SELECT * FROM cms_events WHERE status = 'published'
        DB-->>Astro: Registros actualizados
        Astro-->>CDN: Actualiza versión en caché de CDN
    else Caché expirada (> 660s) o primera visita
        CDN->>Astro: Petición directa al servidor SSR
        Astro->>DB: Consulta con cliente anónimo y RLS
        DB-->>Astro: Datos vigentes
        Astro-->>CDN: Respuesta con Cache-Control s-maxage=60, SWR=600
        CDN-->>Usuario: 200 OK
    end
```

### Invalidación y Retraso Esperado tras Mutaciones
1. Las vistas públicas `/events` y `/call` emiten las etiquetas `Cache-Tag` (`cms:events` y `cms:call-config`, respectivamente) mediante `applyPublicDynamicCache()`.
2. En esta etapa **no se invoca una API externa de purga en Vercel/Cloudflare** tras cada mutación (`PATCH /api/cms/events/:id/status` o `PUT /api/cms/call-config`); la actualización se propaga por expiración del TTL de CDN:
   * **Retraso esperado:** Hasta **60 segundos** (`s-maxage=60`) más **1 petición *stale*** dentro de la ventana `stale-while-revalidate=600` mientras el servidor revalida en segundo plano.
3. Cuando se incorpore la purga activa bajo demanda por `Cache-Tag` (vía webhook o API de Vercel), cualquier fallo en la llamada de purga será **no bloqueante** (se registrará un warning en servidor y la vista se actualizará automáticamente al expirar el `s-maxage=60`).

---

## 8. Estrategia de Resiliencia, Fallback y Gestión de Errores

Para garantizar que la web pública de UNICODE nunca exponga pantallas de error 500 ante contingencias externas:

### 8.1. Degradación Elegante en Tiempo de Ejecución
Si el servicio de base de datos de Supabase experimenta latencia extrema, límite de conexiones o indisponibilidad temporal:
1. La consulta SSR envuelta con `withFallback()` captura la excepción sin propagar el fallo al servidor HTTP.
2. Se registra una advertencia en el log del servidor (`[CMS Fallback] Operación falló. Usando datos de respaldo.`).
3. Se inyecta la colección estática de respaldo (`getEventsFallback()` o `getCallConfigFallback()`), permitiendo que el visitante visualice la cartelera base de eventos o el estado seguro de convocatoria (`enabled: false`, fechas por confirmar) con status HTTP 200.

### 8.2. Catálogo de Códigos de Error Estandarizados

| Código de Error | HTTP Status | Causa Típica | Acción Recomendada para el Cliente |
| :--- | :---: | :--- | :--- |
| `UNAUTHORIZED` / `unauthorized` | 401 | Sesión inexistente o token JWT expirado. | Redirigir a `/admin/login`. |
| `FORBIDDEN_AREA` / `forbidden` | 403 | El usuario intenta editar o publicar contenido fuera de su `area_scope` o sin privilegios. | Mostrar advertencia de permisos insuficientes. |
| `INVALID_STATUS_TRANSITION` / `invalid_transition` | 400 | Transición editorial no permitida por la matriz de estados del rol (ej. pasar de `published` a `pending_review` o que un delegado intente aprobar un envío en revisión). | Mostrar las transiciones válidas para el rol y estado actual. |
| `NOT_FOUND` / `not_found` | 404 | El recurso solicitado no existe en base de datos. | Mostrar estado vacío o notificar que el registro fue retirado. |
| `CONCURRENCY_CONFLICT` / `status_conflict` / `duplicate_slug` | 409 | `expectedRevision` / estado concurrente desfasado o `slug` duplicado. | Recargar el registro más reciente o elegir otro `slug`. |
| `VALIDATION_ERROR` / `validation_error` | 400 / 422 | Payload con campos obligatorios ausentes o tipos de datos no válidos. | Resaltar los campos defectuosos en el formulario. |
| `STORAGE_ERROR` | 502 | Fallo en la subida o firma del bucket de Supabase Storage. | Solicitar reintentar la subida o verificar peso de imagen (< 3MB). |
| `INTERNAL_ERROR` / `database_error` | 500 | Error no previsto en capa de servidor o base de datos. | Reportar al equipo de ID con código de rastreo. |
