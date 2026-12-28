-- RPC transaccional para actualizar parámetros públicos de Convocatoria desde el CMS.
-- Garantiza en una sola transacción atómica:
-- 1. Bloqueo FOR UPDATE del singleton recruitment_config
-- 2. Comprobación estricta de concurrencia optimista (expectedRevision vs revision)
-- 3. Validación de reglas de apertura/fechas de recruitment
-- 4. Inserción de auditoría en recruitment_config_events (si falla el guardado, todo hace rollback)
-- 5. Incremento de revision y reactivación de borradores vencidos si aplica prórroga/apertura

CREATE OR REPLACE FUNCTION public.recruitment_cms_update_call_config(
  p_expected_revision integer,
  p_patch jsonb,
  p_actor text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c public.recruitment_config;
  v_next_settings jsonb;
  v_public_call jsonb;
  v_merged_public_call jsonb;
  v_opens_at text;
  v_closes_at text;
  v_extension_at text;
  v_enabled boolean;
  v_has_enabled_area boolean;
  v_next_revision integer;
  v_now timestamptz := now();
BEGIN
  IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'reason_required: Es obligatorio especificar el motivo del cambio.';
  END IF;

  SELECT * INTO c FROM public.recruitment_config WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found: No se encontró el registro de configuración de convocatoria (recruitment_config).';
  END IF;

  IF p_expected_revision IS DISTINCT FROM c.revision THEN
    RAISE EXCEPTION 'revision_conflict: Conflicto de concurrencia: la configuración fue modificada por otro usuario (revisión actual: %, esperada: %).', c.revision, p_expected_revision;
  END IF;

  v_next_settings := COALESCE(c.settings, '{}'::jsonb);

  IF p_patch ? 'enabled' THEN
    v_next_settings := jsonb_set(v_next_settings, '{enabled}', to_jsonb((p_patch->>'enabled')::boolean), true);
  END IF;
  IF p_patch ? 'title' THEN
    v_next_settings := jsonb_set(v_next_settings, '{title}', to_jsonb(trim(p_patch->>'title')), true);
  END IF;
  IF p_patch ? 'opensAt' THEN
    v_next_settings := jsonb_set(v_next_settings, '{opensAt}', COALESCE(p_patch->'opensAt', 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'closesAt' THEN
    v_next_settings := jsonb_set(v_next_settings, '{closesAt}', COALESCE(p_patch->'closesAt', 'null'::jsonb), true);
  END IF;
  IF p_patch ? 'extensionAt' THEN
    v_next_settings := jsonb_set(v_next_settings, '{extensionAt}', COALESCE(p_patch->'extensionAt', 'null'::jsonb), true);
  END IF;

  IF p_patch ? 'publicCall' AND jsonb_typeof(p_patch->'publicCall') = 'object' THEN
    v_public_call := COALESCE(v_next_settings->'publicCall', '{}'::jsonb);
    v_merged_public_call := v_public_call || (p_patch->'publicCall');
    v_next_settings := jsonb_set(v_next_settings, '{publicCall}', v_merged_public_call, true);
  END IF;

  -- Preservar previewKeyHash intacto si existiera
  IF c.settings ? 'previewKeyHash' THEN
    v_next_settings := v_next_settings || jsonb_build_object('previewKeyHash', c.settings->'previewKeyHash');
  ELSE
    v_next_settings := v_next_settings - 'previewKeyHash';
  END IF;

  -- Reglas de apertura y coherencia cronológica equivalentes a recruitment_update_config
  v_enabled := COALESCE((v_next_settings->>'enabled')::boolean, false);
  v_opens_at := v_next_settings->>'opensAt';
  v_closes_at := v_next_settings->>'closesAt';
  v_extension_at := v_next_settings->>'extensionAt';

  IF v_opens_at IS NOT NULL AND v_closes_at IS NOT NULL AND v_opens_at::timestamptz >= v_closes_at::timestamptz THEN
    RAISE EXCEPTION 'configuration: El cierre debe ser posterior a la apertura.';
  END IF;

  IF v_extension_at IS NOT NULL AND (v_closes_at IS NULL OR v_extension_at::timestamptz < v_closes_at::timestamptz) THEN
    RAISE EXCEPTION 'configuration: La prórroga debe ser igual o posterior al cierre.';
  END IF;

  -- Las áreas que cuentan para abrir son las de recruitment (settings.areas),
  -- que son las que valida el envío de postulaciones; publicCall.areaRequirements es informativo.
  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(COALESCE(v_next_settings->'areas', '[]'::jsonb)) item
    WHERE COALESCE((item->>'enabled')::boolean, false)
  ) INTO v_has_enabled_area;

  IF v_enabled AND (v_opens_at IS NULL OR v_closes_at IS NULL OR NOT v_has_enabled_area) THEN
    RAISE EXCEPTION 'configuration: Define fechas y al menos un área habilitada antes de abrir la convocatoria.';
  END IF;

  -- recruitment_assert_open exige minAvailabilityHours; 0 = sin mínimo (igual que validateConfig)
  IF v_enabled AND v_next_settings->>'minAvailabilityHours' IS NULL THEN
    v_next_settings := jsonb_set(v_next_settings, '{minAvailabilityHours}', '0'::jsonb, true);
  END IF;

  v_next_revision := c.revision + 1;

  INSERT INTO public.recruitment_config_events (actor, kind, before_value, after_value)
  VALUES (
    COALESCE(NULLIF(trim(p_actor), ''), 'administracion'),
    'cms_call_settings',
    c.settings - 'previewKeyHash',
    (v_next_settings - 'previewKeyHash') || jsonb_build_object('_auditReason', trim(p_reason))
  );

  UPDATE public.recruitment_config
  SET settings = v_next_settings,
      revision = v_next_revision,
      updated_at = v_now
  WHERE singleton;

  -- Reactivar automáticamente borradores que quedaron en 'expired' si la convocatoria queda abierta
  IF to_regprocedure('public.recruitment_reactivate_expired_drafts()') IS NOT NULL THEN
    PERFORM public.recruitment_reactivate_expired_drafts();
  END IF;

  RETURN jsonb_build_object(
    'revision', v_next_revision,
    'settings', v_next_settings - 'previewKeyHash',
    'updatedAt', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.recruitment_cms_update_call_config(integer, jsonb, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recruitment_cms_update_call_config(integer, jsonb, text, text) TO service_role;

-- recruitment_update_config (panel de Convocatoria) reemplaza todo `settings` y su validador no conoce
-- publicCall. El trigger lo conserva en cualquier escritura que no lo incluya.
CREATE OR REPLACE FUNCTION public.recruitment_keep_public_call()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.settings ? 'publicCall' AND NOT NEW.settings ? 'publicCall' THEN
    NEW.settings := NEW.settings || jsonb_build_object('publicCall', OLD.settings->'publicCall');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS recruitment_config_keep_public_call ON public.recruitment_config;
CREATE TRIGGER recruitment_config_keep_public_call
BEFORE UPDATE ON public.recruitment_config
FOR EACH ROW EXECUTE FUNCTION public.recruitment_keep_public_call();
