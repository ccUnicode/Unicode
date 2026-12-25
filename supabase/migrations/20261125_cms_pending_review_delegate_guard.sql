-- ============================================================================
-- CMS UNICODE — MIGRACIÓN INCREMENTAL (CMS-17: Guard `pending_review` para `delegate`)
-- Archivo: supabase/migrations/20261125_cms_pending_review_delegate_guard.sql
-- Motor: PostgreSQL 15+ / Supabase
--
-- Propósito:
--   Alinear la base de datos y las RPCs con la máquina de estados editorial
--   (`src/lib/cms/editorial-workflow.ts`) y la bandeja de revisión:
--   - Un `delegate` puede publicar, archivar y restaurar directamente dentro de
--     su propio `area_scope` desde `draft`, `published` o `archived`.
--   - Cuando un registro ya está en `pending_review`, solo `director`, `dcc` o
--     `admin` pueden cambiar su estado (aprobar, devolver a borrador o archivar).
--   - Las ediciones de metadatos sin cambio de estado siguen permitidas.
--
-- Nota: No modifica `public.applicants` ni ninguna tabla `public.recruitment_*`.
-- ============================================================================

-- 1. Trigger de transiciones en `cms_events` (protege escrituras directas REST)
CREATE OR REPLACE FUNCTION public.cms_events_enforce_status_transition()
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
            RAISE EXCEPTION 'forbidden: Solo Directores de Área, DCC o Admin pueden cambiar el estado de un evento en revisión (pending_review).'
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

DROP TRIGGER IF EXISTS trg_cms_events_enforce_status_transition ON public.cms_events;
CREATE TRIGGER trg_cms_events_enforce_status_transition
    BEFORE UPDATE ON public.cms_events
    FOR EACH ROW EXECUTE FUNCTION public.cms_events_enforce_status_transition();

-- 2. RPC atómica `cms_event_transition_status` alineada con la regla `pending_review`
CREATE OR REPLACE FUNCTION public.cms_event_transition_status(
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
    v_current         public.cms_events;
    v_updated         public.cms_events;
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
    FROM public.cms_events
    WHERE id = p_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found: No se encontró el evento para cambiar de estado.';
    END IF;

    IF v_actor.area_scope <> 'ALL' AND v_current.area_scope IS DISTINCT FROM v_actor.area_scope THEN
        RAISE EXCEPTION 'forbidden: Tu cuenta (%) no tiene permisos sobre eventos del área %.',
            v_actor.area_scope, v_current.area_scope;
    END IF;

    IF v_actor.role = 'delegate' AND v_current.status = 'pending_review' THEN
        RAISE EXCEPTION 'forbidden: Solo Directores de Área, DCC o Admin pueden aprobar, devolver o archivar eventos en revisión (pending_review).';
    END IF;

    IF v_current.status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'status_conflict: El estado del evento cambió concurrentemente.';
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

    UPDATE public.cms_events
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
        'cms_events',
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
            'review_comment', p_review_comment
        ))
    );

    RETURN to_jsonb(v_updated);
END;
$$;

REVOKE ALL ON FUNCTION
    public.cms_event_transition_status(uuid, public.cms_content_status, public.cms_content_status, text, uuid, text, text, text)
FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.cms_event_transition_status(uuid, public.cms_content_status, public.cms_content_status, text, uuid, text, text, text)
TO service_role;

-- 3. Guard homólogo para `cms_projects`, `cms_alliances` y `cms_board_members`
CREATE OR REPLACE FUNCTION public.cms_content_enforce_pending_review_delegate_guard()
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
            RAISE EXCEPTION 'forbidden: Solo Directores de Área, DCC o Admin pueden cambiar el estado de un registro en revisión (pending_review).'
                USING ERRCODE = 'insufficient_privilege';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cms_projects_pending_review_delegate_guard ON public.cms_projects;
CREATE TRIGGER trg_cms_projects_pending_review_delegate_guard
    BEFORE UPDATE ON public.cms_projects
    FOR EACH ROW EXECUTE FUNCTION public.cms_content_enforce_pending_review_delegate_guard();

DROP TRIGGER IF EXISTS trg_cms_alliances_pending_review_delegate_guard ON public.cms_alliances;
CREATE TRIGGER trg_cms_alliances_pending_review_delegate_guard
    BEFORE UPDATE ON public.cms_alliances
    FOR EACH ROW EXECUTE FUNCTION public.cms_content_enforce_pending_review_delegate_guard();

DROP TRIGGER IF EXISTS trg_cms_board_members_pending_review_delegate_guard ON public.cms_board_members;
CREATE TRIGGER trg_cms_board_members_pending_review_delegate_guard
    BEFORE UPDATE ON public.cms_board_members
    FOR EACH ROW EXECUTE FUNCTION public.cms_content_enforce_pending_review_delegate_guard();
