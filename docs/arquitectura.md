# Arquitectura del Sistema

## 1. Propósito del sistema

El propósito principal de la Landing Page de Unicode es centralizar y potenciar la presencia digital de la organización, sirviendo como el canal oficial de comunicación para:
* **Visibilidad institucional:** Presentar la misión, visión y estructura interna de Unicode a la comunidad universitaria y profesional.
* **Difusión de áreas especializadas:** Explicar detalladamente las funciones y aportes de cada una de las divisiones de la organización: Investigación y Desarrollo (`ID`), Relaciones Públicas (`RRPP`), Gestión de Talento Humano (`GTH`), Académica (`ACD`) y Dirección de Creación y Contenido (`DCC`).
* **Exposición de portafolio:** Difundir los proyectos tecnológicos desarrollados, eventos organizados y logros de los miembros.
* **Atracción de talento:** Servir de plataforma de reclutamiento mediante el módulo interactivo de Convocatoria para captar nuevos integrantes.

---

## 2. Vista general de la arquitectura

El sistema está diseñado bajo una arquitectura de **Frontend en el cliente integrado con Backend-as-a-Service (BaaS)** mediante el patrón de componentes web:

* **Cliente Frontend:** Compuesto por interfaces responsivas desarrolladas en Astro y estilizadas de manera dinámica. Los componentes manejan su propia lógica de presentación y eventos.
* **Integración Directa BaaS:** La persistencia de datos y la administración de los registros se delegan en la nube a través del SDK oficial de Supabase.
* **Acceso Seguro:** El cliente se comunica con el backend interactuando con las variables expuestas en el navegador:
  * `SUPABASE_URL`: Dirección HTTP de acceso al proyecto.
  * `SUPABASE_ANON_KEY`: Token público para autenticación del cliente.
  * La seguridad de los datos está blindada mediante políticas de seguridad a nivel de fila (**RLS - Row Level Security**) configuradas en Supabase, lo cual asegura que un cliente anónimo solo pueda realizar inserciones (`INSERT`), bloqueando cualquier lectura (`SELECT`) o modificación.

---

## 3. Componentes principales y flujos

El sistema se estructura en tres capas principales:

1. **Frontend UI:** Componentes como `register-modal.astro` y la página `admin.astro` que interactúan directamente con el usuario.
2. **Capa de validación y control:** Funciones de validación implementadas en los scripts del cliente y endpoints de API en Astro (`/api/apply` y `/api/admin-applicants`) que actúan como middleware de validación dura, sanitización contra XSS y control de acceso.
3. **Persistencia (Base de Datos):** La capa de datos implementada en Supabase que expone la tabla `applicants`.

### Flujo de datos para Postulación:
* El postulante completa los datos solicitados en el formulario de la interfaz gráfica.
* Los scripts del frontend ejecutan validaciones previas de longitud, formato de correo y obligatoriedad.
* Se realiza una petición HTTP `POST` hacia la ruta `/api/apply`.
* El endpoint de la API recibe la petición, sanitiza los campos en inglés e invoca al SDK de Supabase con permisos administrativos (`supabaseAdmin`) para realizar la inserción segura en la tabla `applicants`.

---

## 4. Diagrama general del sistema

El siguiente diagrama detalla los flujos de comunicación y persistencia entre los diferentes componentes del sistema:

```mermaid
graph TD
    subgraph client ["Cliente (Navegador)"]
        User([Usuario / Postulante]) -->|Completa datos| Form[register-modal.astro]
        Form -->|Validaciones de Formato| ClientVal[Script de Validación]
        Admin([Administrador]) -->|Accede| AdminUI[admin.astro]
    end

    subgraph server ["Servidor (Astro Endpoints)"]
        ClientVal -->|POST /api/apply| API_Apply[apply.ts]
        AdminUI -->|GET /api/admin-applicants| API_Admin[admin-applicants.ts]
    end

    subgraph db ["Persistencia (Supabase BaaS)"]
        API_Apply -->|Insert con supabaseAdmin| Supabase[(Supabase Engine)]
        API_Admin -->|Select con supabaseAdmin| Supabase
        Supabase -->|Estructura física| Table[(applicants Table)]
    end
```

---

## 5. Riesgos técnicos conocidos

* **Dependencia de infraestructura de terceros:** El sistema depende directamente del estado operativo del servicio en la nube de Supabase y la latencia de su API externa.
* **Exposición pública de variables del cliente:** La llave `SUPABASE_ANON_KEY` y la `SUPABASE_URL` se cargan en el cliente. Si bien es el estándar de Supabase, obliga a tener una configuración de políticas RLS perfectamente auditada en la tabla `applicants` para evitar que usuarios malintencionados lean o borren datos de otros postulantes utilizando herramientas externas.
* **Validaciones exclusivas:** Las limitaciones de validación estricta de formatos a nivel de interfaz de usuario deben estar perfectamente sincronizadas con las restricciones físicas de la tabla en PostgreSQL (como la restricción `UNIQUE` para el campo `email`) para evitar excepciones del servidor no controladas.

---

## 6. Arquitectura del CMS (Monorepo Híbrido Astro + Supabase)

El **CMS de UNICODE** se incorpora dentro del mismo repositorio bajo una arquitectura de **Monorepo Unificado**, permitiendo gestionar el contenido dinámico del sitio (Eventos y Parámetros Públicos de Convocatoria en la Primera Entrega) reutilizando al 100% los componentes de diseño, estilos Tailwind CSS y la infraestructura existente de Supabase.

### 6.1. Estructura Modular de Directorios

La estructura dentro de `/src/` y `/supabase/` aísla las responsabilidades del CMS sin generar colisiones con la landing pública:

```text
/
├── docs/                        # Documentación técnica de arquitectura y contratos
│   └── arquitectura.md          # Esta especificación
├── src/
│   ├── types/
│   │   ├── cms.ts               # Contratos TypeScript de entidades, DTOs y permisos
│   │   └── index.ts             # Exportador unificado de interfaces del proyecto
│   ├── pages/
│   │   ├── events.astro         # Vista pública SSR con caché SWR (consume cms_events)
│   │   ├── call.astro           # Vista pública SSR de convocatoria (consume recruitment_config)
│   │   ├── admin/
│   │   │   ├── index.astro      # Dashboard central del panel administrativo
│   │   │   ├── recruitment.astro# Panel de operaciones de convocatoria (existente)
│   │   │   ├── events/          # Vistas CMS para gestión de eventos (listado, edición, creación)
│   │   │   └── call/            # Vista CMS para parámetros públicos de convocatoria
│   │   └── api/
│   │       └── cms/             # Endpoints internos protegidos para operaciones CRUD
│   │           ├── events/      # Handlers: GET, POST, PUT, DELETE, transition-status
│   │           ├── call-config/ # Handlers para configuración pública de /call
│   │           └── media/       # Handlers para subida/firma en Supabase Storage
│   └── lib/
│       ├── cms/                 # Lógica de negocio y servicios del CMS
│       │   ├── events-service.ts# Servicios CRUD y validaciones de estado para eventos
│       │   ├── call-service.ts  # Servicios para lectura/escritura de parámetros en recruitment_config
│       │   └── permissions.ts   # Verificación de roles y area_scope
│       └── supabase.ts          # Clientes Supabase (cliente anónimo y service_role)
└── supabase/
    └── migrations/              # Scripts DDL para tablas cms_*, RLS y Storage
```

### 6.2. Estrategia de Renderizado Híbrido (SSR + Caché SWR)

Para balancear la inmediatez en la publicación de contenido con el rendimiento extremo exigido por UNICODE (**LCP < 2.5s**):

1. **Renderizado en el Servidor (SSR Bajo Demanda):**
   - Las vistas dinámicas alimentadas por el CMS (`/events`, `/call`) y las rutas protegidas del panel administrativo (`/admin/*`) se configuran con `export const prerender = false` en Astro (adaptador de servidor `@astrojs/vercel` o `@astrojs/node`).
   - Se descarta depender de regeneración estática completa (SSG + webhooks), de modo que el servidor consulta directamente Supabase en cada revalidación.

2. **Estrategia de Caché SWR (Stale-While-Revalidate) y Ventana de Visibilidad:**
   - **Vistas Públicas Dinámicas (`/events`, `/call`):** Se emiten con la cabecera:
     ```http
     Cache-Control: public, s-maxage=60, stale-while-revalidate=600
     ```
     *Comportamiento y retraso esperado:* Las peticiones son servidas desde el CDN/Edge durante **60 segundos** (`s-maxage=60`). Entre el segundo 60 y el segundo 660, el primer visitante recibe la versión en caché al instante mientras el CDN revalida en segundo plano (`stale-while-revalidate=600`). En consecuencia, sin purga activa bajo demanda por `Cache-Tag`, un cambio publicado, retirado o cerrado puede tardar hasta **60 segundos** (más 1 petición *stale* de revalidación) en reflejarse para todos los usuarios.
   - **Reglas de invalidación por página:**
     - `/events` (etiqueta `cms:events`): se invalida al publicar (`published`), archivar (`archived`), despublicar (`draft`) o editar un evento publicado en `cms_events`.
     - `/call` (etiqueta `cms:call-config`): se invalida al abrir/cerrar la convocatoria, modificar fechas (`opensAt`, `closesAt`, `extensionAt`), cronograma o requisitos por área en `recruitment_config`.
   - **Vistas Administrativas y Endpoints de Mutación (`/admin/*`, `/api/cms/*`):** Se emiten con control de caché estricto (visibilidad inmediata en el panel):
     ```http
     Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0
     ```

### 6.3. Ciclo de Vida Editorial Dual (Flujo de 1 Paso y 2 Pasos)

Todos los registros de `cms_events` utilizan el enumerado `cms_content_status` (`draft`, `pending_review`, `published`, `archived`), combinando publicación directa en **1 paso** (Admin, DCC, Directores y Delegados en su área) con una revisión en **2 pasos** opcional para los Delegados:

```mermaid
stateDiagram-v2
    [*] --> Draft : Creador (Delegado / Director / DCC / Admin)
    Draft --> Pending_Review : Delegado envía a revisión (opcional)
    Draft --> Published : Delegado / Director / DCC / Admin publica directo (1 paso)
    Draft --> Archived : Delegado / Director / DCC / Admin archiva borrador
    Pending_Review --> Draft : Director / DCC / Admin devuelve con observaciones
    Pending_Review --> Published : Director / DCC / Admin aprueba
    Pending_Review --> Archived : Director / DCC / Admin archiva
    Published --> Archived : Delegado / Director / DCC / Admin retira evento
    Published --> Draft : Delegado / Director / DCC / Admin despublica para editar
    Archived --> Published : Delegado / Director / DCC / Admin republica
    Archived --> Draft : Delegado / Director / DCC / Admin restaura a borrador
```

* **Borrador (`draft`):** Contenido en preparación. Solo visible por el equipo autorizado del mismo `area_scope` y roles globales (`admin`, `dcc`).
* **En Revisión (`pending_review`):** Contenido que un **Delegado de Área** decidió enviar a revisión, esperando validación de su Director de Área, DCC o Admin.
* **Publicado (`published`):** Aprobado oficialmente y visible al público en `ccunicode.org`. Un **Delegado** puede publicar y editar registros publicados únicamente dentro de su `area_scope`.
* **Archivado (`archived`):** Evento concluido o retirado de la cartelera principal, conservado en base de datos para historial y métricas sin borrado destructivo.

### 6.4. Modelo de Permisos Desacoplado (RBAC & `area_scope`)

Para resolver el requerimiento organizativo sin bloquear la arquitectura ante la decisión de Presidencia (centralización en DCC vs. autogestión por áreas), el sistema alinea los roles físicos de `cms_user_permissions` (CMS-1) con la capa de aplicación:

* **Roles en Base de Datos (`cms_user_permissions.role`):**
  * `admin` (`area_scope: 'ALL'`, `canPublish: true`): Control total del sistema, gestión de permisos y publicación/eliminación en todas las áreas.
  * `dcc` (`area_scope: 'ALL'`, `canPublish: true`): Crea, edita, aprueba y publica directamente (1 paso) eventos y novedades de todas las áreas, y administra contenido público de `/call`.
  * `director` (`area_scope: '<AREA>'`, `canPublish: true`): Crea, edita, publica directamente (1 paso), aprueba envíos (`pending_review -> published`) y archiva únicamente dentro de su `area_scope`.
  * `delegate` (`area_scope: '<AREA>'`, `canPublish: true`): Crea, edita, publica directamente, archiva y restaura únicamente dentro de su `area_scope`; enviar a `pending_review` es opcional. No aprueba ni devuelve envíos en revisión.
* **Mapeo a Roles Lógicos de Aplicación (`CmsRole`):**
  * `admin` -> `'admin'` (`canPublish: true`)
  * `dcc` / `director` -> `'approver'` (`canPublish: true`)
  * `delegate` -> `'editor'` (`canPublish: true`)
* **Alcance por Área (`area_scope`):**
  * Valores: `'ID' | 'RRPP' | 'GTH' | 'ACD' | 'DCC' | 'LGE' | 'FIN' | 'ALL'`.

