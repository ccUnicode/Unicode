-- ============================================================================
-- CMS UNICODE — MIGRACIÓN INCREMENTAL (CMS-23: RPCs atómicas y transiciones para `cms_alliances`)
-- Archivo: supabase/migrations/20261126_cms_alliances_rpc.sql
-- Motor: PostgreSQL 15+ / Supabase
--
-- Propósito:
--   Dotar a `public.cms_alliances` del mismo endurecimiento transaccional que
--   `public.cms_events`:
--   1. Trigger de validación de la matriz de estados editoriales y guard `pending_review`.
--   2. RPCs atómicas (`cms_alliance_create`, `cms_alliance_update`,
--      `cms_alliance_transition_status`, `cms_alliance_delete`) que verifican
--      permisos (`admin`, `dcc` global, `director` y `delegate` del área `RRPP`),
--      controlan concurrencia por `expected_status` (anti-TOCTOU) y escriben
--      trazabilidad exacta en `public.cms_audit_logs` en una sola transacción.
--
-- Nota: No modifica `public.applicants` ni ninguna tabla `public.recruitment_*`.
-- ============================================================================

-- 1. Trigger de matriz de transiciones editoriales en `cms_alliances`
CREATE OR REPLACE FUNCTION public.cms_alliances_enforce_status_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
        RETURN NEW;
    END IF;

    IF OLD.status = 'pending_review' AND auth.uid() IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM public.cms_current_permission() cp
            WHERE cp.role = 'delegate'
        ) THEN
            RAISE EXCEPTION 'forbidden: Solo Directores de RRPP, DCC o Admin pueden cambiar el estado de una alianza en revisión (pending_review).'
                USING ERRCODE = 'insufficient_privilege';
        END IF;
    END IF;

    IF (OLD.status = 'draft' AND NEW.status IN ('pending_review', 'published', 'archived'))
       OR (OLD.status = 'pending_review' AND NEW.status IN ('draft', 'published', 'archived'))
       OR (OLD.status = 'published' AND NEW.status IN ('draft', 'archived'))
       OR (OLD.status = 'archived' AND NEW.status IN ('draft', 'published')) THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'invalid_transition: Transición editorial no permitida de % a %.', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_cms_alliances_enforce_status_transition ON public.cms_alliances;
CREATE TRIGGER trg_cms_alliances_enforce_status_transition
    BEFORE UPDATE ON public.cms_alliances
    FOR EACH ROW EXECUTE FUNCTION public.cms_alliances_enforce_status_transition();

-- 2. RPC atómica `cms_alliance_create`
CREATE OR REPLACE FUNCTION public.cms_alliance_create(
    p_payload     jsonb,
    p_actor_id    uuid,
    p_actor_email text,
    p_actor_role  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET app.cms_audit_handled = 'true'
AS $$
DECLARE
    v_actor         public.cms_user_permissions;
    v_created       public.cms_alliances;
    v_target_status public.cms_content_status := COALESCE((p_payload->>'status')::public.cms_content_status, 'draft');
BEGIN
    SELECT * INTO v_actor
    FROM public.cms_user_permissions
    WHERE user_id = p_actor_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_actor.is_active THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta no tiene acceso activo al CMS.';
    END IF;

    IF p_actor_email IS NOT NULL AND lower(btrim(p_actor_email)) <> v_actor.email THEN
        RAISE EXCEPTION 'forbidden: El correo del actor no coincide con los permisos registrados.';
    END IF;

    IF NOT (
        (v_actor.role IN ('admin', 'dcc') AND v_actor.area_scope = 'ALL')
        OR (v_actor.role IN ('director', 'delegate') AND v_actor.area_scope = 'RRPP')
    ) THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (% / %) no tiene permisos sobre el módulo de Alianzas (RRPP).',
            v_actor.role, v_actor.area_scope;
    END IF;

    INSERT INTO public.cms_alliances (
        slug,
        name,
        logo_url,
        website_url,
        logo_scale,
        logo_brightness,
        display_order,
        is_active,
        status,
        created_by,
        reviewed_by,
        published_at
    )
    VALUES (
        p_payload->>'slug',
        p_payload->>'name',
        p_payload->>'logo_url',
        NULLIF(p_payload->>'website_url', ''),
        COALESCE((p_payload->>'logo_scale')::numeric(4,2), 1.00),
        COALESCE((p_payload->>'logo_brightness')::integer, 200),
        COALESCE((p_payload->>'display_order')::integer, 0),
        COALESCE((p_payload->>'is_active')::boolean, true),
        v_target_status,
        p_actor_id,
        NULLIF(p_payload->>'reviewed_by', '')::uuid,
        NULLIF(p_payload->>'published_at', '')::timestamptz
    )
    RETURNING * INTO v_created;

    INSERT INTO public.cms_audit_logs (
        entity_type,
        entity_id,
        action,
        from_status,
        to_status,
        actor_id,
        actor_email,
        area_scope,
        metadata
    )
    VALUES (
        'cms_alliances',
        v_created.id,
        'create',
        NULL,
        v_created.status,
        p_actor_id,
        v_actor.email,
        'RRPP',
        jsonb_build_object(
            'slug', v_created.slug,
            'title', v_created.name,
            'role', v_actor.role
        )
    );

    RETURN to_jsonb(v_created);
END;
$$;

-- 3. RPC atómica `cms_alliance_update`
CREATE OR REPLACE FUNCTION public.cms_alliance_update(
    p_id              uuid,
    p_expected_status public.cms_content_status,
    p_patch           jsonb,
    p_actor_id        uuid,
    p_actor_email     text,
    p_changed_fields  text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET app.cms_audit_handled = 'true'
AS $$
DECLARE
    v_actor   public.cms_user_permissions;
    v_current public.cms_alliances;
    v_updated public.cms_alliances;
BEGIN
    SELECT * INTO v_actor
    FROM public.cms_user_permissions
    WHERE user_id = p_actor_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_actor.is_active THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta no tiene acceso activo al CMS.';
    END IF;

    IF p_actor_email IS NOT NULL AND lower(btrim(p_actor_email)) <> v_actor.email THEN
        RAISE EXCEPTION 'forbidden: El correo del actor no coincide con los permisos registrados.';
    END IF;

    IF NOT (
        (v_actor.role IN ('admin', 'dcc') AND v_actor.area_scope = 'ALL')
        OR (v_actor.role IN ('director', 'delegate') AND v_actor.area_scope = 'RRPP')
    ) THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (% / %) no tiene permisos sobre el módulo de Alianzas (RRPP).',
            v_actor.role, v_actor.area_scope;
    END IF;

    SELECT * INTO v_current
    FROM public.cms_alliances
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: No se encontró la alianza a actualizar.';
    END IF;

    IF v_current.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'status_conflict: El estado de la alianza cambió concurrentemente.';
    END IF;

    UPDATE public.cms_alliances
    SET
        slug            = CASE WHEN p_patch ? 'slug' THEN p_patch->>'slug' ELSE slug END,
        name            = CASE WHEN p_patch ? 'name' THEN p_patch->>'name' ELSE name END,
        logo_url        = CASE WHEN p_patch ? 'logo_url' THEN p_patch->>'logo_url' ELSE logo_url END,
        website_url     = CASE WHEN p_patch ? 'website_url' THEN NULLIF(p_patch->>'website_url', '') ELSE website_url END,
        logo_scale      = CASE WHEN p_patch ? 'logo_scale' THEN (p_patch->>'logo_scale')::numeric(4,2) ELSE logo_scale END,
        logo_brightness = CASE WHEN p_patch ? 'logo_brightness' THEN (p_patch->>'logo_brightness')::integer ELSE logo_brightness END,
        display_order   = CASE WHEN p_patch ? 'display_order' THEN (p_patch->>'display_order')::integer ELSE display_order END,
        is_active       = CASE WHEN p_patch ? 'is_active' THEN (p_patch->>'is_active')::boolean ELSE is_active END
    WHERE id = p_id
    RETURNING * INTO v_updated;

    INSERT INTO public.cms_audit_logs (
        entity_type,
        entity_id,
        action,
        from_status,
        to_status,
        actor_id,
        actor_email,
        area_scope,
        metadata
    )
    VALUES (
        'cms_alliances',
        v_updated.id,
        'update',
        v_current.status,
        v_updated.status,
        p_actor_id,
        v_actor.email,
        'RRPP',
        jsonb_build_object(
            'slug', v_updated.slug,
            'title', v_updated.name,
            'changed_fields', to_jsonb(COALESCE(p_changed_fields, '{}'::text[]))
        )
    );

    RETURN to_jsonb(v_updated);
END;
$$;

-- 4. RPC atómica `cms_alliance_transition_status`
CREATE OR REPLACE FUNCTION public.cms_alliance_transition_status(
    p_id              uuid,
    p_expected_status public.cms_content_status,
    p_next_status     public.cms_content_status,
    p_action          text,
    p_actor_id        uuid,
    p_actor_email     text,
    p_actor_role      text,
    p_review_comment  text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET app.cms_audit_handled = 'true'
AS $$
DECLARE
    v_actor           public.cms_user_permissions;
    v_current         public.cms_alliances;
    v_updated         public.cms_alliances;
    v_expected_action text;
BEGIN
    SELECT * INTO v_actor
    FROM public.cms_user_permissions
    WHERE user_id = p_actor_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_actor.is_active THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta no tiene acceso activo al CMS.';
    END IF;

    IF p_actor_email IS NOT NULL AND lower(btrim(p_actor_email)) <> v_actor.email THEN
        RAISE EXCEPTION 'forbidden: El correo del actor no coincide con los permisos registrados.';
    END IF;

    IF NOT (
        (v_actor.role IN ('admin', 'dcc') AND v_actor.area_scope = 'ALL')
        OR (v_actor.role IN ('director', 'delegate') AND v_actor.area_scope = 'RRPP')
    ) THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (% / %) no tiene permisos sobre el módulo de Alianzas (RRPP).',
            v_actor.role, v_actor.area_scope;
    END IF;

    SELECT * INTO v_current
    FROM public.cms_alliances
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: No se encontró la alianza para cambiar de estado.';
    END IF;

    IF v_actor.role = 'delegate' AND v_current.status = 'pending_review' THEN
        RAISE EXCEPTION 'forbidden: Solo Directores de RRPP, DCC o Admin pueden aprobar, devolver o archivar alianzas en revisión (pending_review).';
    END IF;

    IF v_current.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'status_conflict: El estado de la alianza cambió concurrentemente.';
    END IF;

    IF p_next_status = 'pending_review' THEN
        v_expected_action := 'submit_review';
    ELSIF p_next_status = 'published' THEN
        v_expected_action := 'approve_publish';
    ELSIF p_next_status = 'archived' THEN
        v_expected_action := 'archive';
    ELSIF v_current.status = 'archived' AND p_next_status = 'draft' THEN
        v_expected_action := 'restore';
    ELSE
        v_expected_action := 'reject_to_draft';
    END IF;

    IF p_action IS DISTINCT FROM v_expected_action THEN
        RAISE EXCEPTION 'invalid_transition: La acción de auditoría % no corresponde a la transición % -> %.',
            p_action, v_current.status, p_next_status
            USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.cms_alliances
    SET
        status = p_next_status,
        reviewed_by = CASE
            WHEN p_next_status = 'published' THEN p_actor_id
            WHEN v_current.status = 'pending_review' AND p_next_status = 'draft' THEN p_actor_id
            ELSE reviewed_by
        END,
        published_at = CASE
            WHEN p_next_status = 'published' AND published_at IS NULL THEN now()
            ELSE published_at
        END
    WHERE id = p_id
    RETURNING * INTO v_updated;

    INSERT INTO public.cms_audit_logs (
        entity_type,
        entity_id,
        action,
        from_status,
        to_status,
        actor_id,
        actor_email,
        area_scope,
        metadata
    )
    VALUES (
        'cms_alliances',
        v_updated.id,
        v_expected_action,
        v_current.status,
        v_updated.status,
        p_actor_id,
        v_actor.email,
        'RRPP',
        jsonb_strip_nulls(jsonb_build_object(
            'slug', v_updated.slug,
            'title', v_updated.name,
            'role', v_actor.role,
            'review_comment', p_review_comment
        ))
    );

    RETURN to_jsonb(v_updated);
END;
$$;

-- 5. RPC atómica `cms_alliance_delete` (exclusivo Admin global)
CREATE OR REPLACE FUNCTION public.cms_alliance_delete(
    p_id          uuid,
    p_actor_id    uuid,
    p_actor_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET app.cms_audit_handled = 'true'
AS $$
DECLARE
    v_actor   public.cms_user_permissions;
    v_current public.cms_alliances;
BEGIN
    SELECT * INTO v_actor
    FROM public.cms_user_permissions
    WHERE user_id = p_actor_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role <> 'admin' OR v_actor.area_scope <> 'ALL' THEN
        RAISE EXCEPTION 'forbidden: Solo un administrador global activo (admin) puede eliminar alianzas definitivamente.';
    END IF;

    IF p_actor_email IS NOT NULL AND lower(btrim(p_actor_email)) <> v_actor.email THEN
        RAISE EXCEPTION 'forbidden: El correo del actor no coincide con los permisos registrados.';
    END IF;

    SELECT * INTO v_current
    FROM public.cms_alliances
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: La alianza ya fue eliminada o no existe.';
    END IF;

    DELETE FROM public.cms_alliances WHERE id = p_id;

    INSERT INTO public.cms_audit_logs (
        entity_type,
        entity_id,
        action,
        from_status,
        to_status,
        actor_id,
        actor_email,
        area_scope,
        metadata
    )
    VALUES (
        'cms_alliances',
        v_current.id,
        'archive',
        v_current.status,
        NULL,
        p_actor_id,
        v_actor.email,
        'RRPP',
        jsonb_build_object(
            'slug', v_current.slug,
            'title', v_current.name,
            'operation', 'hard_delete'
        )
    );

    RETURN jsonb_build_object('deleted', true, 'id', v_current.id);
END;
$$;

REVOKE ALL ON FUNCTION public.cms_alliance_create(jsonb, uuid, text, text) FROM public;
REVOKE ALL ON FUNCTION public.cms_alliance_update(uuid, public.cms_content_status, jsonb, uuid, text, text[]) FROM public;
REVOKE ALL ON FUNCTION public.cms_alliance_transition_status(uuid, public.cms_content_status, public.cms_content_status, text, uuid, text, text, text) FROM public;
REVOKE ALL ON FUNCTION public.cms_alliance_delete(uuid, uuid, text) FROM public;

GRANT EXECUTE ON FUNCTION public.cms_alliance_create(jsonb, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_alliance_update(uuid, public.cms_content_status, jsonb, uuid, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_alliance_transition_status(uuid, public.cms_content_status, public.cms_content_status, text, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_alliance_delete(uuid, uuid, text) TO service_role;
