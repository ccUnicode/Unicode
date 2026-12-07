-- ============================================================================
-- Migración: CMS-16 - Gestión de Etapas, Enlaces, Perfiles por Área e Historial
-- Fecha: 2026-12-03
-- ============================================================================

-- 1. Historial de revisiones de configuración y requisitos por área
create or replace function public.recruitment_config_history(p_limit integer default 30)
returns jsonb
language sql
set search_path = public
as $$
  select jsonb_build_object(
    'events',
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', e.id,
            'actor', e.actor,
            'kind', e.kind,
            'beforeValue', e.before_value,
            'afterValue', e.after_value,
            'createdAt', e.created_at
          )
          order by e.created_at desc
        )
        from (
          select id, actor, kind, before_value, after_value, created_at
          from recruitment_config_events
          where kind in ('configuration', 'area_profile', 'area_profile_proposal', 'area_evaluation')
          order by created_at desc
          limit least(greatest(coalesce(p_limit, 30), 1), 100)
        ) e
      ),
      '[]'::jsonb
    )
  );
$$;

-- 2. Guardar, proponer, aprobar o rechazar requisitos y perfil buscado por área
create or replace function public.recruitment_save_area_profile(
  p_area text,
  p_profile jsonb,
  p_mode text,
  p_actor text,
  p_expected_revision integer default null
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  c recruitment_config;
  all_profiles jsonb;
  existing_profile jsonb;
  next_profile jsonb;
  proposal_obj jsonb;
  actor_name text;
  event_kind text;
begin
  if p_area not in ('ID', 'RRPP', 'GTH', 'ACD', 'DCC', 'LGE', 'FIN') then
    raise exception 'invalid_area: Área no válida para requisitos.';
  end if;

  if p_mode not in ('publish', 'propose', 'approve', 'reject') then
    raise exception 'configuration: Modo de guardado de perfil inválido.';
  end if;

  select * into c from recruitment_config where singleton for update;
  if not found then
    raise exception 'not_found: No existe configuración de convocatoria.';
  end if;

  if p_expected_revision is not null and p_expected_revision <> c.revision then
    raise exception 'revision_conflict: Otra sesión modificó la configuración. Recarga antes de guardar.';
  end if;

  actor_name := coalesce(nullif(trim(p_actor), ''), 'administracion-compartida');
  all_profiles := coalesce(c.settings->'areaProfiles', '{}'::jsonb);
  existing_profile := all_profiles->p_area;

  if p_mode = 'publish' then
    next_profile := jsonb_build_object(
      'areaId', p_area,
      'summary', coalesce(p_profile->>'summary', ''),
      'whatWeLookFor', coalesce(p_profile->'whatWeLookFor', '[]'::jsonb),
      'weValue', coalesce(p_profile->'weValue', '[]'::jsonb),
      'whatYouWin', coalesce(p_profile->'whatYouWin', '[]'::jsonb),
      'status', 'published',
      'updatedBy', actor_name,
      'updatedAt', now(),
      'proposal', null
    );
    event_kind := 'area_profile';

  elsif p_mode = 'propose' then
    if existing_profile is null then
      existing_profile := coalesce(
        p_profile->'baseProfile',
        jsonb_build_object(
          'areaId', p_area,
          'summary', '',
          'whatWeLookFor', '[]'::jsonb,
          'weValue', '[]'::jsonb,
          'whatYouWin', '[]'::jsonb
        )
      );
    end if;

    proposal_obj := jsonb_build_object(
      'summary', coalesce(p_profile->>'summary', ''),
      'whatWeLookFor', coalesce(p_profile->'whatWeLookFor', '[]'::jsonb),
      'weValue', coalesce(p_profile->'weValue', '[]'::jsonb),
      'whatYouWin', coalesce(p_profile->'whatYouWin', '[]'::jsonb),
      'proposedBy', actor_name,
      'proposedAt', now(),
      'note', coalesce(p_profile->>'note', '')
    );

    next_profile := existing_profile || jsonb_build_object(
      'areaId', p_area,
      'status', 'pending_review',
      'proposal', proposal_obj
    );
    event_kind := 'area_profile_proposal';

  elsif p_mode = 'approve' then
    if existing_profile is null or existing_profile->'proposal' is null or existing_profile->>'proposal' = 'null' then
      raise exception 'not_found: No hay una propuesta pendiente para aprobar en esta área.';
    end if;

    proposal_obj := existing_profile->'proposal';
    next_profile := jsonb_build_object(
      'areaId', p_area,
      'summary', coalesce(nullif(p_profile->>'summary', ''), proposal_obj->>'summary', ''),
      'whatWeLookFor', coalesce(p_profile->'whatWeLookFor', proposal_obj->'whatWeLookFor', '[]'::jsonb),
      'weValue', coalesce(p_profile->'weValue', proposal_obj->'weValue', '[]'::jsonb),
      'whatYouWin', coalesce(p_profile->'whatYouWin', proposal_obj->'whatYouWin', '[]'::jsonb),
      'status', 'published',
      'updatedBy', actor_name,
      'updatedAt', now(),
      'proposal', null
    );
    event_kind := 'area_profile';

  elsif p_mode = 'reject' then
    if existing_profile is null or existing_profile->'proposal' is null or existing_profile->>'proposal' = 'null' then
      raise exception 'not_found: No hay una propuesta pendiente para rechazar en esta área.';
    end if;

    next_profile := existing_profile || jsonb_build_object(
      'status', 'published',
      'updatedBy', actor_name,
      'updatedAt', now(),
      'proposal', null
    );
    event_kind := 'area_profile_proposal';
  end if;

  insert into recruitment_config_events(actor, kind, before_value, after_value)
  values (
    actor_name,
    event_kind,
    jsonb_build_object('area', p_area, 'profile', existing_profile),
    jsonb_build_object('area', p_area, 'mode', p_mode, 'note', coalesce(p_profile->>'note', ''), 'profile', next_profile)
  );

  update recruitment_config
  set
    settings = c.settings || jsonb_build_object('areaProfiles', all_profiles || jsonb_build_object(p_area, next_profile)),
    revision = revision + 1,
    updated_at = now()
  where singleton;

  return jsonb_build_object(
    'config',
    (select (settings - 'previewKeyHash') || jsonb_build_object('revision', revision) from recruitment_config)
  );
end;
$$;

revoke all on function public.recruitment_config_history(integer) from public, anon, authenticated;
revoke all on function public.recruitment_save_area_profile(text, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.recruitment_config_history(integer) to service_role;
grant execute on function public.recruitment_save_area_profile(text, jsonb, text, text, integer) to service_role;
