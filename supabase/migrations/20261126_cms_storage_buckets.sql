-- ============================================================================
-- CMS UNICODE — Buckets de Supabase Storage y Políticas RLS Multimedia
-- Archivo: supabase/migrations/20261126_cms_storage_buckets.sql
-- Motor: PostgreSQL 15+ / Supabase
--
-- Alcance:
-- - Crea de forma idempotente los 4 buckets públicos del CMS (`events-media`,
--   `projects-media`, `alliances-logos`, `institutional-media`) con límites de
--   tamaño y tipos MIME permitidos (`image/webp`, `image/png`).
-- - Configura políticas RLS en `storage.objects` alineadas con
--   `public.cms_current_permission()` y aislamiento por prefijo `area_scope/`.
-- - Elimina la dependencia de despliegue con la migración abierta de `#186`.
-- ============================================================================

-- 0. Compatibilidad para entornos PostgreSQL locales sin esquema `storage` (ej. PGlite).
--    En Supabase real el esquema `storage` ya existe y este bloque no realiza cambios.
DO $$
BEGIN
    IF to_regnamespace('storage') IS NULL THEN
        CREATE SCHEMA storage;

        CREATE TABLE storage.buckets (
            id                 text        PRIMARY KEY,
            name               text        NOT NULL,
            owner              uuid,
            owner_id           text,
            public             boolean     NOT NULL DEFAULT false,
            avif_autodetection boolean     NOT NULL DEFAULT false,
            file_size_limit    bigint,
            allowed_mime_types text[],
            created_at         timestamptz NOT NULL DEFAULT now(),
            updated_at         timestamptz NOT NULL DEFAULT now()
        );

        CREATE TABLE storage.objects (
            id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
            bucket_id        text        NOT NULL REFERENCES storage.buckets(id) ON DELETE CASCADE,
            name             text        NOT NULL,
            owner            uuid,
            owner_id         text,
            metadata         jsonb       NOT NULL DEFAULT '{}'::jsonb,
            created_at       timestamptz NOT NULL DEFAULT now(),
            updated_at       timestamptz NOT NULL DEFAULT now(),
            last_accessed_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (bucket_id, name)
        );

        ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

        GRANT USAGE ON SCHEMA storage TO public, anon, authenticated, service_role;
        GRANT SELECT ON storage.buckets, storage.objects TO anon;
        GRANT ALL ON storage.buckets, storage.objects TO authenticated, service_role;
    END IF;
END
$$;

-- 1. Registro / actualización idempotente de los 4 buckets del CMS
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
    ('events-media',        'events-media',        true, 5242880, ARRAY['image/webp', 'image/png']),
    ('projects-media',      'projects-media',      true, 5242880, ARRAY['image/webp', 'image/png']),
    ('alliances-logos',     'alliances-logos',     true, 2097152, ARRAY['image/webp', 'image/png']),
    ('institutional-media', 'institutional-media', true, 5242880, ARRAY['image/webp', 'image/png'])
ON CONFLICT (id) DO UPDATE SET
    public             = EXCLUDED.public,
    file_size_limit    = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Políticas RLS en `storage.objects` alineadas con `public.cms_current_permission()`
DROP POLICY IF EXISTS "CMS Lectura publica de multimedia" ON storage.objects;
CREATE POLICY "CMS Lectura publica de multimedia"
    ON storage.objects
    FOR SELECT
    TO public
    USING (
        bucket_id IN ('events-media', 'projects-media', 'alliances-logos', 'institutional-media')
    );

DROP POLICY IF EXISTS "CMS Subida de multimedia por area" ON storage.objects;
CREATE POLICY "CMS Subida de multimedia por area"
    ON storage.objects
    FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id IN ('events-media', 'projects-media', 'alliances-logos', 'institutional-media')
        AND EXISTS (
            SELECT 1 FROM public.cms_current_permission() cp
            WHERE cp.area_scope = 'ALL'
               OR split_part(name, '/', 1) = cp.area_scope
        )
    );

DROP POLICY IF EXISTS "CMS Actualizacion de multimedia por area" ON storage.objects;
CREATE POLICY "CMS Actualizacion de multimedia por area"
    ON storage.objects
    FOR UPDATE
    TO authenticated
    USING (
        bucket_id IN ('events-media', 'projects-media', 'alliances-logos', 'institutional-media')
        AND EXISTS (
            SELECT 1 FROM public.cms_current_permission() cp
            WHERE cp.area_scope = 'ALL'
               OR split_part(name, '/', 1) = cp.area_scope
        )
    )
    WITH CHECK (
        bucket_id IN ('events-media', 'projects-media', 'alliances-logos', 'institutional-media')
        AND EXISTS (
            SELECT 1 FROM public.cms_current_permission() cp
            WHERE cp.area_scope = 'ALL'
               OR split_part(name, '/', 1) = cp.area_scope
        )
    );

DROP POLICY IF EXISTS "CMS Eliminacion de multimedia por area" ON storage.objects;
CREATE POLICY "CMS Eliminacion de multimedia por area"
    ON storage.objects
    FOR DELETE
    TO authenticated
    USING (
        bucket_id IN ('events-media', 'projects-media', 'alliances-logos', 'institutional-media')
        AND EXISTS (
            SELECT 1 FROM public.cms_current_permission() cp
            WHERE cp.area_scope = 'ALL'
               OR split_part(name, '/', 1) = cp.area_scope
        )
    );
