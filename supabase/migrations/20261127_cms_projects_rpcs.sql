-- ============================================================================
-- CMS UNICODE — RPCs Atómicas con Auditoría para `public.cms_projects` (CMS-21)
-- Archivo: supabase/migrations/20261127_cms_projects_rpcs.sql
-- Motor: PostgreSQL 15+ / Supabase
--
-- Alcance:
-- - Define las 4 RPCs atómicas `cms_project_create`, `cms_project_update`,
--   `cms_project_transition_status` y `cms_project_delete` con
--   `SET app.cms_audit_handled = 'true'` para evitar filas duplicadas de
--   `trg_cms_projects_audit_direct` bajo `service_role`.
-- - Valida `is_active`, coincidencia de `actor_email`, `area_scope`,
--   precondición anti-TOCTOU (`p_expected_status`), bloqueo de `delegate`
--   en `pending_review` y comentario obligatorio al devolver a borrador.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cms_project_create(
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
    v_actor   public.cms_user_permissions;
    v_area    varchar(20);
    v_status  public.cms_content_status;
    v_created public.cms_projects;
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

    v_area := p_payload->>'area_scope';
    v_status := COALESCE((p_payload->>'status')::public.cms_content_status, 'draft');

    IF v_actor.area_scope <> 'ALL' AND v_area IS DISTINCT FROM v_actor.area_scope THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (%) no tiene permisos para crear proyectos en el área %.',
            v_actor.area_scope, v_area;
    END IF;

    INSERT INTO public.cms_projects (
        slug,
        title,
        description,
        long_description,
        project_status,
        area_scope,
        faculty_badge,
        category,
        is_featured,
        thumbnail_url,
        image_position,
        screenshots,
        team,
        tech_stack,
        external_url,
        repo_url,
        display_order,
        status,
        created_by,
        reviewed_by,
        published_at
    )
    VALUES (
        p_payload->>'slug',
        p_payload->>'title',
        p_payload->>'description',
        NULLIF(p_payload->>'long_description', ''),
        COALESCE(NULLIF(p_payload->>'project_status', ''), 'Active'),
        v_area,
        COALESCE(NULLIF(p_payload->>'faculty_badge', ''), v_area),
        NULLIF(p_payload->>'category', ''),
        COALESCE((p_payload->>'is_featured')::boolean, false),
        p_payload->>'thumbnail_url',
        COALESCE(NULLIF(p_payload->>'image_position', ''), 'center'),
        ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_payload->'screenshots', '[]'::jsonb))),
        COALESCE(p_payload->'team', '[]'::jsonb),
        ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_payload->'tech_stack', '[]'::jsonb))),
        NULLIF(p_payload->>'external_url', ''),
        NULLIF(p_payload->>'repo_url', ''),
        COALESCE((p_payload->>'display_order')::integer, 0),
        v_status,
        p_actor_id,
        CASE WHEN v_status = 'published' THEN p_actor_id ELSE NULL END,
        CASE
            WHEN v_status = 'published' THEN COALESCE(NULLIF(p_payload->>'published_at', '')::timestamptz, now())
            ELSE NULL
        END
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
        'cms_projects',
        v_created.id,
        'create',
        NULL,
        v_created.status,
        p_actor_id,
        v_actor.email,
        v_created.area_scope,
        jsonb_build_object(
            'slug', v_created.slug,
            'title', v_created.title,
            'role', v_actor.role
        )
    );

    RETURN to_jsonb(v_created);
END;
$$;

CREATE OR REPLACE FUNCTION public.cms_project_update(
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
    v_current public.cms_projects;
    v_updated public.cms_projects;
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

    SELECT * INTO v_current
    FROM public.cms_projects
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: No se encontró el proyecto a actualizar.';
    END IF;

    IF v_actor.area_scope <> 'ALL' AND v_current.area_scope IS DISTINCT FROM v_actor.area_scope THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (%) no tiene permisos sobre proyectos del área %.',
            v_actor.area_scope, v_current.area_scope;
    END IF;

    IF p_patch ? 'area_scope'
       AND v_actor.area_scope <> 'ALL'
       AND (p_patch->>'area_scope') IS DISTINCT FROM v_actor.area_scope THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (%) no tiene permisos para mover proyectos al área %.',
            v_actor.area_scope, p_patch->>'area_scope';
    END IF;

    IF v_current.status = 'pending_review' AND v_actor.role = 'delegate' THEN
        RAISE EXCEPTION 'forbidden: No puedes editar un proyecto mientras está en revisión (pending_review).';
    END IF;

    IF v_current.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'status_conflict: El estado del proyecto cambió concurrentemente.';
    END IF;

    UPDATE public.cms_projects
    SET
        slug             = CASE WHEN p_patch ? 'slug' THEN p_patch->>'slug' ELSE slug END,
        title            = CASE WHEN p_patch ? 'title' THEN p_patch->>'title' ELSE title END,
        description      = CASE WHEN p_patch ? 'description' THEN p_patch->>'description' ELSE description END,
        long_description = CASE WHEN p_patch ? 'long_description' THEN NULLIF(p_patch->>'long_description', '') ELSE long_description END,
        project_status   = CASE WHEN p_patch ? 'project_status' THEN p_patch->>'project_status' ELSE project_status END,
        area_scope       = CASE WHEN p_patch ? 'area_scope' THEN p_patch->>'area_scope' ELSE area_scope END,
        faculty_badge    = CASE WHEN p_patch ? 'faculty_badge' THEN p_patch->>'faculty_badge' ELSE faculty_badge END,
        category         = CASE WHEN p_patch ? 'category' THEN NULLIF(p_patch->>'category', '') ELSE category END,
        is_featured      = CASE WHEN p_patch ? 'is_featured' THEN (p_patch->>'is_featured')::boolean ELSE is_featured END,
        thumbnail_url    = CASE WHEN p_patch ? 'thumbnail_url' THEN p_patch->>'thumbnail_url' ELSE thumbnail_url END,
        image_position   = CASE WHEN p_patch ? 'image_position' THEN p_patch->>'image_position' ELSE image_position END,
        screenshots      = CASE WHEN p_patch ? 'screenshots' THEN ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_patch->'screenshots', '[]'::jsonb))) ELSE screenshots END,
        team             = CASE WHEN p_patch ? 'team' THEN COALESCE(p_patch->'team', '[]'::jsonb) ELSE team END,
        tech_stack       = CASE WHEN p_patch ? 'tech_stack' THEN ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_patch->'tech_stack', '[]'::jsonb))) ELSE tech_stack END,
        external_url     = CASE WHEN p_patch ? 'external_url' THEN NULLIF(p_patch->>'external_url', '') ELSE external_url END,
        repo_url         = CASE WHEN p_patch ? 'repo_url' THEN NULLIF(p_patch->>'repo_url', '') ELSE repo_url END,
        display_order    = CASE WHEN p_patch ? 'display_order' THEN (p_patch->>'display_order')::integer ELSE display_order END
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
        'cms_projects',
        v_updated.id,
        'update',
        v_current.status,
        v_updated.status,
        p_actor_id,
        v_actor.email,
        v_updated.area_scope,
        jsonb_build_object(
            'slug', v_updated.slug,
            'title', v_updated.title,
            'changed_fields', to_jsonb(COALESCE(p_changed_fields, '{}'::text[]))
        )
    );

    RETURN to_jsonb(v_updated);
END;
$$;

CREATE OR REPLACE FUNCTION public.cms_project_transition_status(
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
    v_current         public.cms_projects;
    v_updated         public.cms_projects;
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

    SELECT * INTO v_current
    FROM public.cms_projects
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: No se encontró el proyecto para cambiar de estado.';
    END IF;

    IF v_actor.area_scope <> 'ALL' AND v_current.area_scope IS DISTINCT FROM v_actor.area_scope THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (%) no tiene permisos sobre proyectos del área %.',
            v_actor.area_scope, v_current.area_scope;
    END IF;

    IF v_current.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'status_conflict: El estado del proyecto cambió concurrentemente.';
    END IF;

    IF v_current.status = p_next_status THEN
        RAISE EXCEPTION 'invalid_transition: El proyecto ya se encuentra en estado ''%''.', p_next_status;
    END IF;

    IF v_current.status IN ('published', 'archived') AND p_next_status = 'pending_review' THEN
        RAISE EXCEPTION 'invalid_transition: Transición editorial no permitida de ''%'' a ''%''.',
            v_current.status, p_next_status;
    END IF;

    IF v_current.status = 'pending_review' AND v_actor.role = 'delegate' THEN
        RAISE EXCEPTION 'forbidden: Solo Directores de Área, DCC o Admin pueden aprobar, devolver o archivar proyectos en revisión (pending_review).';
    END IF;

    IF v_current.status = 'pending_review'
       AND p_next_status = 'draft'
       AND char_length(btrim(COALESCE(p_review_comment, ''))) < 5 THEN
        RAISE EXCEPTION 'validation_error: Debes ingresar un comentario de revisión de al menos 5 caracteres para devolver a borrador.';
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
        RAISE EXCEPTION 'invalid_transition: Acción ''%'' inconsistente para transición de ''%'' a ''%'' (esperada: ''%'').',
            p_action, v_current.status, p_next_status, v_expected_action;
    END IF;

    UPDATE public.cms_projects
    SET
        status       = p_next_status,
        reviewed_by  = CASE
                           WHEN p_next_status = 'published' OR v_current.status = 'pending_review'
                               THEN p_actor_id
                           ELSE reviewed_by
                       END,
        published_at = CASE
                           WHEN p_next_status = 'published' THEN COALESCE(published_at, now())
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
        'cms_projects',
        v_updated.id,
        v_expected_action,
        v_current.status,
        v_updated.status,
        p_actor_id,
        v_actor.email,
        v_updated.area_scope,
        jsonb_strip_nulls(jsonb_build_object(
            'slug', v_updated.slug,
            'title', v_updated.title,
            'role', v_actor.role,
            'review_comment', NULLIF(btrim(COALESCE(p_review_comment, '')), '')
        ))
    );

    RETURN to_jsonb(v_updated);
END;
$$;

CREATE OR REPLACE FUNCTION public.cms_project_delete(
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
    v_current public.cms_projects;
BEGIN
    SELECT * INTO v_actor
    FROM public.cms_user_permissions
    WHERE user_id = p_actor_id
    FOR SHARE;

    IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role <> 'admin' OR v_actor.area_scope <> 'ALL' THEN
        RAISE EXCEPTION 'forbidden: Solo un administrador global (admin) puede eliminar proyectos definitivamente.';
    END IF;

    IF p_actor_email IS NOT NULL AND lower(btrim(p_actor_email)) <> v_actor.email THEN
        RAISE EXCEPTION 'forbidden: El correo del actor no coincide con los permisos registrados.';
    END IF;

    SELECT * INTO v_current
    FROM public.cms_projects
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: No se encontró el proyecto a eliminar.';
    END IF;

    DELETE FROM public.cms_projects WHERE id = p_id;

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
        'cms_projects',
        v_current.id,
        'archive',
        v_current.status,
        NULL,
        p_actor_id,
        v_actor.email,
        v_current.area_scope,
        jsonb_build_object(
            'slug', v_current.slug,
            'title', v_current.title,
            'operation', 'hard_delete'
        )
    );

    RETURN jsonb_build_object('deleted', true, 'id', v_current.id);
END;
$$;

REVOKE ALL ON FUNCTION public.cms_project_create(jsonb, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_project_update(uuid, public.cms_content_status, jsonb, uuid, text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_project_transition_status(uuid, public.cms_content_status, public.cms_content_status, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_project_delete(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.cms_project_create(jsonb, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_project_update(uuid, public.cms_content_status, jsonb, uuid, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_project_transition_status(uuid, public.cms_content_status, public.cms_content_status, text, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_project_delete(uuid, uuid, text) TO service_role;
