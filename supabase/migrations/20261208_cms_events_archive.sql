-- ============================================================================
-- Migración: CMS-20 - Archivo de Eventos Pasados y Consulta de Historial
-- Fecha: 2026-12-08
-- ============================================================================

-- 1. Columnas de trazabilidad de archivo en public.cms_events (no destructivo)
ALTER TABLE public.cms_events
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS archived_by TEXT NULL,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS previous_status cms_content_status_type NULL;

CREATE INDEX IF NOT EXISTS idx_cms_events_archived_at
  ON public.cms_events(archived_at DESC)
  WHERE status = 'archived';

-- 2. Actualizar trigger de transición para permitir operaciones autorizadas desde RPCs service_role
CREATE OR REPLACE FUNCTION public.check_cms_content_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    is_publisher BOOLEAN;
BEGIN
    IF current_setting('cms.bypass_transition_check', true) = 'on' THEN
        NEW.updated_at := now();
        RETURN NEW;
    END IF;

    is_publisher := public.can_publish_content(OLD.area);

    -- Si no es publicador e intenta alterar una fila publicada manteniéndola en 'published'
    IF NOT is_publisher AND OLD.status = 'published' AND NEW.status = 'published' THEN
        RAISE EXCEPTION 'Operación denegada: Un Delegado no puede modificar directamente contenido publicado sin regresarlo a estado pending_review.';
    END IF;

    -- Si no es publicador e intenta elevar el estado a 'published'
    IF NOT is_publisher AND NEW.status = 'published' THEN
        RAISE EXCEPTION 'Operación denegada: No cuentas con permisos de publicación para el área %.', OLD.area;
    END IF;

    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

-- 3. Ampliar consulta de recruitment_config_events para soportar todos los tipos de auditoría
DROP FUNCTION IF EXISTS public.recruitment_config_history(integer);
CREATE OR REPLACE FUNCTION public.recruitment_config_history(
  p_limit integer default 50,
  p_kind text default null
)
RETURNS jsonb
LANGUAGE sql
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'events',
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', e.id,
            'actor', e.actor,
            'kind', e.kind,
            'beforeValue', e.before_value,
            'afterValue', e.after_value,
            'createdAt', e.created_at
          )
          ORDER BY e.created_at DESC
        )
        FROM (
          SELECT id, actor, kind, before_value, after_value, created_at
          FROM recruitment_config_events
          WHERE (p_kind IS NULL OR p_kind = '' OR kind = p_kind)
          ORDER BY created_at DESC
          LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
        ) e
      ),
      '[]'::jsonb
    )
  );
$$;

-- 3. Listar eventos del CMS con filtro opcional por estado y área
CREATE OR REPLACE FUNCTION public.cms_events_list(
  p_status text default null,
  p_area text default null
)
RETURNS jsonb
LANGUAGE sql
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'events',
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', e.id,
            'title', e.title,
            'description', e.description,
            'area', e.area,
            'status', e.status,
            'previousStatus', e.previous_status,
            'imageUrl', e.image_url,
            'eventDate', e.event_date,
            'location', e.location,
            'archivedAt', e.archived_at,
            'archivedBy', e.archived_by,
            'archiveReason', e.archive_reason,
            'createdAt', e.created_at,
            'updatedAt', e.updated_at
          )
          ORDER BY coalesce(e.event_date, e.created_at) DESC, e.created_at DESC
        )
        FROM public.cms_events e
        WHERE (p_status IS NULL OR p_status = '' OR p_status = 'all' OR e.status::text = p_status)
          AND (p_area IS NULL OR p_area = '' OR p_area = 'ALL' OR e.area::text = p_area)
      ),
      '[]'::jsonb
    )
  );
$$;

-- 4. Crear o actualizar un evento del CMS
CREATE OR REPLACE FUNCTION public.cms_event_save(
  p_id uuid default null,
  p_title text default '',
  p_description text default '',
  p_area text default 'ID',
  p_status text default 'draft',
  p_image_url text default null,
  p_event_date timestamptz default null,
  p_location text default ''
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_row public.cms_events;
BEGIN
  IF length(trim(coalesce(p_title, ''))) = 0 THEN
    RAISE EXCEPTION 'configuration: El título del evento es obligatorio.';
  END IF;

  IF p_area NOT IN ('ID', 'RRPP', 'GTH', 'ACD', 'DCC', 'LGE', 'FIN') THEN
    RAISE EXCEPTION 'invalid_area: Área de evento no válida.';
  END IF;

  IF p_status NOT IN ('draft', 'pending_review', 'published', 'archived') THEN
    RAISE EXCEPTION 'configuration: Estado de evento no válido.';
  END IF;

  PERFORM set_config('cms.bypass_transition_check', 'on', true);

  IF p_id IS NULL THEN
    INSERT INTO public.cms_events (title, description, area, status, image_url, event_date, location)
    VALUES (
      trim(p_title),
      coalesce(trim(p_description), ''),
      p_area::unicode_area_type,
      p_status::cms_content_status_type,
      nullif(trim(coalesce(p_image_url, '')), ''),
      p_event_date,
      coalesce(trim(p_location), '')
    )
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.cms_events
    SET
      title = trim(p_title),
      description = coalesce(trim(p_description), ''),
      area = p_area::unicode_area_type,
      status = p_status::cms_content_status_type,
      image_url = nullif(trim(coalesce(p_image_url, '')), ''),
      event_date = p_event_date,
      location = coalesce(trim(p_location), ''),
      updated_at = now()
    WHERE id = p_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found: No se encontró el evento especificado.';
    END IF;
  END IF;

  v_id := v_row.id;

  RETURN jsonb_build_object(
    'event',
    jsonb_build_object(
      'id', v_row.id,
      'title', v_row.title,
      'description', v_row.description,
      'area', v_row.area,
      'status', v_row.status,
      'previousStatus', v_row.previous_status,
      'imageUrl', v_row.image_url,
      'eventDate', v_row.event_date,
      'location', v_row.location,
      'archivedAt', v_row.archived_at,
      'archivedBy', v_row.archived_by,
      'archiveReason', v_row.archive_reason,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

-- 5. Archivar un evento concluido preservando íntegramente sus datos
CREATE OR REPLACE FUNCTION public.cms_event_archive(
  p_id uuid,
  p_actor text,
  p_reason text default '',
  p_scope_area text default null
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row public.cms_events;
  v_actor text;
BEGIN
  SELECT * INTO v_row FROM public.cms_events WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: No se encontró el evento a archivar.';
  END IF;

  IF p_scope_area IS NOT NULL AND p_scope_area <> '' AND p_scope_area <> 'ALL' AND v_row.area::text <> p_scope_area THEN
    RAISE EXCEPTION 'forbidden: Solo puedes archivar eventos pertenecientes a tu área.';
  END IF;

  v_actor := coalesce(nullif(trim(p_actor), ''), 'administración');
  PERFORM set_config('cms.bypass_transition_check', 'on', true);

  IF v_row.status <> 'archived' THEN
    UPDATE public.cms_events
    SET
      previous_status = v_row.status,
      status = 'archived',
      archived_at = now(),
      archived_by = v_actor,
      archive_reason = left(coalesce(trim(p_reason), ''), 500),
      updated_at = now()
    WHERE id = p_id
    RETURNING * INTO v_row;
  END IF;

  RETURN jsonb_build_object(
    'event',
    jsonb_build_object(
      'id', v_row.id,
      'title', v_row.title,
      'description', v_row.description,
      'area', v_row.area,
      'status', v_row.status,
      'previousStatus', v_row.previous_status,
      'imageUrl', v_row.image_url,
      'eventDate', v_row.event_date,
      'location', v_row.location,
      'archivedAt', v_row.archived_at,
      'archivedBy', v_row.archived_by,
      'archiveReason', v_row.archive_reason,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

-- 6. Restaurar un evento archivado devolviéndolo a su estado previo (o al indicado)
CREATE OR REPLACE FUNCTION public.cms_event_restore(
  p_id uuid,
  p_actor text,
  p_target_status text default null,
  p_scope_area text default null
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row public.cms_events;
  v_next_status cms_content_status_type;
BEGIN
  SELECT * INTO v_row FROM public.cms_events WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: No se encontró el evento a restaurar.';
  END IF;

  IF p_scope_area IS NOT NULL AND p_scope_area <> '' AND p_scope_area <> 'ALL' AND v_row.area::text <> p_scope_area THEN
    RAISE EXCEPTION 'forbidden: Solo puedes restaurar eventos pertenecientes a tu área.';
  END IF;

  IF p_target_status IS NOT NULL AND p_target_status <> '' THEN
    IF p_target_status NOT IN ('draft', 'pending_review', 'published') THEN
      RAISE EXCEPTION 'configuration: Estado de restauración inválido.';
    END IF;
    v_next_status := p_target_status::cms_content_status_type;
  ELSE
    v_next_status := coalesce(nullif(v_row.previous_status, 'archived'::cms_content_status_type), 'published'::cms_content_status_type);
  END IF;

  PERFORM set_config('cms.bypass_transition_check', 'on', true);

  UPDATE public.cms_events
  SET
    status = v_next_status,
    previous_status = null,
    archived_at = null,
    archived_by = null,
    archive_reason = '',
    updated_at = now()
  WHERE id = p_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'event',
    jsonb_build_object(
      'id', v_row.id,
      'title', v_row.title,
      'description', v_row.description,
      'area', v_row.area,
      'status', v_row.status,
      'previousStatus', v_row.previous_status,
      'imageUrl', v_row.image_url,
      'eventDate', v_row.event_date,
      'location', v_row.location,
      'archivedAt', v_row.archived_at,
      'archivedBy', v_row.archived_by,
      'archiveReason', v_row.archive_reason,
      'createdAt', v_row.created_at,
      'updatedAt', v_row.updated_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.recruitment_config_history(integer, text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_events_list(text, text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_event_save(uuid, text, text, text, text, text, timestamptz, text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_event_archive(uuid, text, text, text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_event_restore(uuid, text, text, text) FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.recruitment_config_history(integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_events_list(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_event_save(uuid, text, text, text, text, text, timestamptz, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_event_archive(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_event_restore(uuid, text, text, text) TO service_role;
