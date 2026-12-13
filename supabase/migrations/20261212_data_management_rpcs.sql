-- ==============================================================================
-- SMASH PREMIER LEAGUE (SPL) — ADMIN DATA MANAGEMENT ATOMIC RPC MIGRATION
-- Safe, Additive, Idempotent PostgreSQL Stored Procedures
--
-- GUARANTEES:
-- 1. All destructive operations execute inside an atomic PostgreSQL transaction
--    (automatically rolled back if any step fails — zero partial deletions).
-- 2. Never drops tables, alters schema, or modifies `public.admin_users`.
-- 3. Strict foreign-key deletion order prevents orphaned records.
-- 4. Preserves `public.audit_logs` and writes a structured audit entry with
--    timestamp, admin identity, scope, and affected row counts.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. RESET CURRENT SPL SESSION (Preserves Players, Branding, Templates, Admins,
--    and all other SPL Editions)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.spl_reset_season_data(
  p_season_slug TEXT,
  p_admin_id TEXT DEFAULT NULL,
  p_admin_email TEXT DEFAULT NULL,
  p_admin_name TEXT DEFAULT 'Administrator'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_season RECORD;
  v_team_ids UUID[];
  v_match_ids UUID[];
  v_deleted_scores INT := 0;
  v_deleted_playoff_matches INT := 0;
  v_deleted_playoff_brackets INT := 0;
  v_deleted_matches INT := 0;
  v_deleted_standings INT := 0;
  v_deleted_team_players INT := 0;
  v_unlinked_players INT := 0;
  v_deleted_teams INT := 0;
  v_form_row RECORD;
  v_app_json JSONB;
  v_t_settings JSONB;
  v_season_settings JSONB;
  v_summary JSONB;
BEGIN
  IF p_season_slug IS NULL OR btrim(p_season_slug) = '' THEN
    RAISE EXCEPTION 'Season slug is required for session reset.';
  END IF;

  SELECT *
    INTO v_season
    FROM public.tournament_seasons
   WHERE season_slug = btrim(p_season_slug)
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Season "%" was not found.', p_season_slug;
  END IF;

  -- Identify all matches belonging exclusively to this season
  SELECT COALESCE(array_agg(DISTINCT m.id), ARRAY[]::UUID[])
    INTO v_match_ids
    FROM public.matches m
   WHERE m.season_id = v_season.id
      OR (m.season_id IS NULL AND m.tournament_season = v_season.season_slug);

  -- Identify all teams belonging exclusively to this season
  SELECT COALESCE(array_agg(DISTINCT t.id), ARRAY[]::UUID[])
    INTO v_team_ids
    FROM public.teams t
   WHERE t.season_id = v_season.id
      OR (
        t.season_id IS NULL
        AND (
          t.id IN (SELECT team_a_id FROM public.matches WHERE id = ANY(v_match_ids) AND team_a_id IS NOT NULL)
          OR t.id IN (SELECT team_b_id FROM public.matches WHERE id = ANY(v_match_ids) AND team_b_id IS NOT NULL)
          OR t.id IN (SELECT team_id FROM public.tournament_standings WHERE season_slug = v_season.season_slug AND team_id IS NOT NULL)
        )
      );

  -- 1. Delete match scores
  DELETE FROM public.match_scores
   WHERE match_id = ANY(v_match_ids)
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_scores = ROW_COUNT;

  -- 2. Delete playoff matches & brackets if tables exist
  IF to_regclass('public.playoff_matches') IS NOT NULL THEN
    EXECUTE
      'DELETE FROM public.playoff_matches WHERE season_slug = $1 OR season_id = $2'
      USING v_season.season_slug, v_season.id;
    GET DIAGNOSTICS v_deleted_playoff_matches = ROW_COUNT;
  END IF;

  IF to_regclass('public.playoff_brackets') IS NOT NULL THEN
    EXECUTE
      'DELETE FROM public.playoff_brackets WHERE season_slug = $1 OR season_id = $2'
      USING v_season.season_slug, v_season.id;
    GET DIAGNOSTICS v_deleted_playoff_brackets = ROW_COUNT;
  END IF;

  -- 3. Delete matches
  DELETE FROM public.matches
   WHERE id = ANY(v_match_ids);
  GET DIAGNOSTICS v_deleted_matches = ROW_COUNT;

  -- 4. Delete tournament standings
  DELETE FROM public.tournament_standings
   WHERE season_slug = v_season.season_slug
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_standings = ROW_COUNT;

  -- 5. Delete team_players assignments
  DELETE FROM public.team_players
   WHERE team_id = ANY(v_team_ids)
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_team_players = ROW_COUNT;

  -- 6. Unlink players from deleted teams (PRESERVE player master records & profiles)
  IF array_length(v_team_ids, 1) IS NOT NULL THEN
    UPDATE public.players
       SET current_team_id = NULL,
           updated_at = now()
     WHERE current_team_id = ANY(v_team_ids);
    GET DIAGNOSTICS v_unlinked_players = ROW_COUNT;
  END IF;

  -- 7. Delete teams for this season
  IF array_length(v_team_ids, 1) IS NOT NULL THEN
    DELETE FROM public.teams
     WHERE id = ANY(v_team_ids);
    GET DIAGNOSTICS v_deleted_teams = ROW_COUNT;
  END IF;

  -- 8. Clean session operational blobs in registration_form_config while preserving
  --    branding, hero themes, form fields, payment settings, and registered players
  FOR v_form_row IN
    SELECT id, appearance_json
      FROM public.registration_form_config
     WHERE season_slug = v_season.season_slug
        OR season_id = v_season.id
  LOOP
    v_app_json := COALESCE(v_form_row.appearance_json, '{}'::JSONB);
    v_app_json := v_app_json
      - 'playoffState'
      - 'teamFormation'
      - 'youtubeLive'
      - 'seasonTeamIds';

    IF v_app_json ? 'tournamentSettings' AND jsonb_typeof(v_app_json->'tournamentSettings') = 'object' THEN
      v_t_settings := (v_app_json->'tournamentSettings') - 'announcement';
      v_app_json := jsonb_set(v_app_json, '{tournamentSettings}', v_t_settings, true);
    END IF;

    UPDATE public.registration_form_config
       SET appearance_json = v_app_json,
           updated_at = now()
     WHERE id = v_form_row.id;
  END LOOP;

  -- 9. Reset season status back to fresh unstarted ('upcoming') & clear session announcement
  v_season_settings := COALESCE(v_season.settings_json, '{}'::JSONB)
    - 'announcement'
    - 'historicalSummary';

  UPDATE public.tournament_seasons
     SET status = 'upcoming',
         is_locked = false,
         settings_json = v_season_settings,
         updated_at = now()
   WHERE id = v_season.id;

  v_summary := jsonb_build_object(
    'operation', 'reset_session',
    'seasonSlug', v_season.season_slug,
    'seasonId', v_season.id,
    'seasonNumber', v_season.season_number,
    'editionName', v_season.edition_name,
    'deleted', jsonb_build_object(
      'matchScores', v_deleted_scores,
      'playoffMatches', v_deleted_playoff_matches,
      'playoffBrackets', v_deleted_playoff_brackets,
      'matches', v_deleted_matches,
      'standings', v_deleted_standings,
      'teamPlayers', v_deleted_team_players,
      'teams', v_deleted_teams
    ),
    'unlinkedPlayers', v_unlinked_players,
    'preserved', jsonb_build_array(
      'players_master_profiles',
      'registrations',
      'branding_and_templates',
      'admin_users',
      'other_spl_editions'
    ),
    'executedAt', now()
  );

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, user_id, user_email, details_json, season_id, created_at
  ) VALUES (
    'data_reset_session',
    'tournament_seasons',
    v_season.id::TEXT,
    NULLIF(btrim(COALESCE(p_admin_id, '')), ''),
    NULLIF(btrim(COALESCE(p_admin_email, '')), ''),
    v_summary || jsonb_build_object('adminName', COALESCE(p_admin_name, 'Administrator')),
    v_season.id,
    now()
  );

  RETURN v_summary;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. DELETE CURRENT SPL SESSION PERMANENTLY (Preserves Shared Players, Admins,
--    Audit Logs, and All Other SPL Editions)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.spl_delete_season_permanently(
  p_season_slug TEXT,
  p_admin_id TEXT DEFAULT NULL,
  p_admin_email TEXT DEFAULT NULL,
  p_admin_name TEXT DEFAULT 'Administrator'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_season RECORD;
  v_next_season RECORD;
  v_team_ids UUID[];
  v_match_ids UUID[];
  v_form_ids UUID[];
  v_deleted_scores INT := 0;
  v_deleted_playoff_matches INT := 0;
  v_deleted_playoff_brackets INT := 0;
  v_deleted_matches INT := 0;
  v_deleted_standings INT := 0;
  v_deleted_team_players INT := 0;
  v_unlinked_players INT := 0;
  v_deleted_teams INT := 0;
  v_deleted_registrations INT := 0;
  v_deleted_tokens INT := 0;
  v_deleted_form_versions INT := 0;
  v_deleted_forms INT := 0;
  v_next_active_slug TEXT := NULL;
  v_summary JSONB;
BEGIN
  IF p_season_slug IS NULL OR btrim(p_season_slug) = '' THEN
    RAISE EXCEPTION 'Season slug is required for session deletion.';
  END IF;

  SELECT *
    INTO v_season
    FROM public.tournament_seasons
   WHERE season_slug = btrim(p_season_slug)
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Season "%" was not found.', p_season_slug;
  END IF;

  SELECT COALESCE(array_agg(DISTINCT m.id), ARRAY[]::UUID[])
    INTO v_match_ids
    FROM public.matches m
   WHERE m.season_id = v_season.id
      OR (m.season_id IS NULL AND m.tournament_season = v_season.season_slug);

  SELECT COALESCE(array_agg(DISTINCT t.id), ARRAY[]::UUID[])
    INTO v_team_ids
    FROM public.teams t
   WHERE t.season_id = v_season.id
      OR (
        t.season_id IS NULL
        AND (
          t.id IN (SELECT team_a_id FROM public.matches WHERE id = ANY(v_match_ids) AND team_a_id IS NOT NULL)
          OR t.id IN (SELECT team_b_id FROM public.matches WHERE id = ANY(v_match_ids) AND team_b_id IS NOT NULL)
          OR t.id IN (SELECT team_id FROM public.tournament_standings WHERE season_slug = v_season.season_slug AND team_id IS NOT NULL)
        )
      );

  SELECT COALESCE(array_agg(DISTINCT f.id), ARRAY[]::UUID[])
    INTO v_form_ids
    FROM public.registration_form_config f
   WHERE f.season_slug = v_season.season_slug
      OR f.season_id = v_season.id;

  -- 1. Delete match scores
  DELETE FROM public.match_scores
   WHERE match_id = ANY(v_match_ids)
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_scores = ROW_COUNT;

  -- 2. Delete playoff matches & brackets
  IF to_regclass('public.playoff_matches') IS NOT NULL THEN
    EXECUTE
      'DELETE FROM public.playoff_matches WHERE season_slug = $1 OR season_id = $2'
      USING v_season.season_slug, v_season.id;
    GET DIAGNOSTICS v_deleted_playoff_matches = ROW_COUNT;
  END IF;

  IF to_regclass('public.playoff_brackets') IS NOT NULL THEN
    EXECUTE
      'DELETE FROM public.playoff_brackets WHERE season_slug = $1 OR season_id = $2'
      USING v_season.season_slug, v_season.id;
    GET DIAGNOSTICS v_deleted_playoff_brackets = ROW_COUNT;
  END IF;

  -- 3. Delete matches
  DELETE FROM public.matches
   WHERE id = ANY(v_match_ids);
  GET DIAGNOSTICS v_deleted_matches = ROW_COUNT;

  -- 4. Delete tournament standings
  DELETE FROM public.tournament_standings
   WHERE season_slug = v_season.season_slug
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_standings = ROW_COUNT;

  -- 5. Delete team_players
  DELETE FROM public.team_players
   WHERE team_id = ANY(v_team_ids)
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_team_players = ROW_COUNT;

  -- 6. Unlink shared player profiles without deleting them
  UPDATE public.players
     SET current_team_id = CASE WHEN current_team_id = ANY(v_team_ids) THEN NULL ELSE current_team_id END,
         season_id = CASE WHEN season_id = v_season.id THEN NULL ELSE season_id END,
         updated_at = now()
   WHERE current_team_id = ANY(v_team_ids)
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_unlinked_players = ROW_COUNT;

  -- 7. Delete teams
  IF array_length(v_team_ids, 1) IS NOT NULL THEN
    DELETE FROM public.teams
     WHERE id = ANY(v_team_ids);
    GET DIAGNOSTICS v_deleted_teams = ROW_COUNT;
  END IF;

  -- 8. Delete registrations & tokens exclusive to this season
  DELETE FROM public.registrations
   WHERE season_slug = v_season.season_slug
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_registrations = ROW_COUNT;

  DELETE FROM public.registration_tokens
   WHERE season_slug = v_season.season_slug
      OR season_id = v_season.id;
  GET DIAGNOSTICS v_deleted_tokens = ROW_COUNT;

  -- 9. Delete form versions & form configs exclusive to this season
  DELETE FROM public.registration_form_versions
   WHERE season_slug = v_season.season_slug
      OR season_id = v_season.id
      OR form_config_id = ANY(v_form_ids);
  GET DIAGNOSTICS v_deleted_form_versions = ROW_COUNT;

  DELETE FROM public.registration_form_config
   WHERE id = ANY(v_form_ids);
  GET DIAGNOSTICS v_deleted_forms = ROW_COUNT;

  -- 10. Delete the season record itself
  DELETE FROM public.tournament_seasons
   WHERE id = v_season.id;

  -- 11. If deleted season was active, activate the best remaining season safely
  IF v_season.is_active THEN
    SELECT *
      INTO v_next_season
      FROM public.tournament_seasons
     ORDER BY (status = 'archived') ASC, tournament_year DESC, created_at DESC
     LIMIT 1;

    IF FOUND THEN
      UPDATE public.tournament_seasons
         SET is_active = true,
             updated_at = now()
       WHERE id = v_next_season.id;
      v_next_active_slug := v_next_season.season_slug;
    END IF;
  ELSE
    SELECT season_slug
      INTO v_next_active_slug
      FROM public.tournament_seasons
     WHERE is_active = true
     LIMIT 1;
  END IF;

  v_summary := jsonb_build_object(
    'operation', 'delete_session',
    'seasonSlug', v_season.season_slug,
    'seasonId', v_season.id,
    'seasonNumber', v_season.season_number,
    'editionName', v_season.edition_name,
    'nextActiveSeasonSlug', v_next_active_slug,
    'deleted', jsonb_build_object(
      'matchScores', v_deleted_scores,
      'playoffMatches', v_deleted_playoff_matches,
      'playoffBrackets', v_deleted_playoff_brackets,
      'matches', v_deleted_matches,
      'standings', v_deleted_standings,
      'teamPlayers', v_deleted_team_players,
      'teams', v_deleted_teams,
      'registrations', v_deleted_registrations,
      'tokens', v_deleted_tokens,
      'formVersions', v_deleted_form_versions,
      'formConfigs', v_deleted_forms,
      'seasons', 1
    ),
    'unlinkedPlayers', v_unlinked_players,
    'preserved', jsonb_build_array(
      'shared_player_profiles',
      'admin_users',
      'other_spl_editions',
      'audit_logs'
    ),
    'executedAt', now()
  );

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, user_id, user_email, details_json, season_id, created_at
  ) VALUES (
    'data_delete_session',
    'tournament_seasons',
    v_season.season_slug,
    NULLIF(btrim(COALESCE(p_admin_id, '')), ''),
    NULLIF(btrim(COALESCE(p_admin_email, '')), ''),
    v_summary || jsonb_build_object('adminName', COALESCE(p_admin_name, 'Administrator')),
    NULL,
    now()
  );

  RETURN v_summary;
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. COMPLETE SPL DATA RESET (Wipes ALL Tournament Data Across ALL Editions;
--    Strictly Preserves admin_users, audit_logs, and Database Schema)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.spl_reset_all_tournament_data(
  p_admin_id TEXT DEFAULT NULL,
  p_admin_email TEXT DEFAULT NULL,
  p_admin_name TEXT DEFAULT 'Super Administrator'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted_scores INT := 0;
  v_deleted_playoff_matches INT := 0;
  v_deleted_playoff_brackets INT := 0;
  v_deleted_matches INT := 0;
  v_deleted_standings INT := 0;
  v_deleted_team_players INT := 0;
  v_deleted_teams INT := 0;
  v_deleted_registrations INT := 0;
  v_deleted_tokens INT := 0;
  v_deleted_form_versions INT := 0;
  v_deleted_forms INT := 0;
  v_deleted_players INT := 0;
  v_deleted_seasons INT := 0;
  v_summary JSONB;
BEGIN
  -- 1. Match scores
  DELETE FROM public.match_scores;
  GET DIAGNOSTICS v_deleted_scores = ROW_COUNT;

  -- 2. Playoff matches & brackets
  IF to_regclass('public.playoff_matches') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.playoff_matches';
    GET DIAGNOSTICS v_deleted_playoff_matches = ROW_COUNT;
  END IF;

  IF to_regclass('public.playoff_brackets') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.playoff_brackets';
    GET DIAGNOSTICS v_deleted_playoff_brackets = ROW_COUNT;
  END IF;

  -- 3. Matches
  DELETE FROM public.matches;
  GET DIAGNOSTICS v_deleted_matches = ROW_COUNT;

  -- 4. Tournament standings
  DELETE FROM public.tournament_standings;
  GET DIAGNOSTICS v_deleted_standings = ROW_COUNT;

  -- 5. Team players & unlink players FK before deleting teams
  DELETE FROM public.team_players;
  GET DIAGNOSTICS v_deleted_team_players = ROW_COUNT;

  UPDATE public.players
     SET current_team_id = NULL,
         season_id = NULL;

  -- 6. Teams
  DELETE FROM public.teams;
  GET DIAGNOSTICS v_deleted_teams = ROW_COUNT;

  -- 7. Registrations & tokens
  DELETE FROM public.registrations;
  GET DIAGNOSTICS v_deleted_registrations = ROW_COUNT;

  DELETE FROM public.registration_tokens;
  GET DIAGNOSTICS v_deleted_tokens = ROW_COUNT;

  -- 8. Registration form versions & configs
  DELETE FROM public.registration_form_versions;
  GET DIAGNOSTICS v_deleted_form_versions = ROW_COUNT;

  DELETE FROM public.registration_form_config;
  GET DIAGNOSTICS v_deleted_forms = ROW_COUNT;

  -- 9. Historical tournament players
  DELETE FROM public.players;
  GET DIAGNOSTICS v_deleted_players = ROW_COUNT;

  -- 10. Tournament seasons (never touch admin_users or audit_logs)
  DELETE FROM public.tournament_seasons;
  GET DIAGNOSTICS v_deleted_seasons = ROW_COUNT;

  v_summary := jsonb_build_object(
    'operation', 'complete_reset',
    'deleted', jsonb_build_object(
      'matchScores', v_deleted_scores,
      'playoffMatches', v_deleted_playoff_matches,
      'playoffBrackets', v_deleted_playoff_brackets,
      'matches', v_deleted_matches,
      'standings', v_deleted_standings,
      'teamPlayers', v_deleted_team_players,
      'teams', v_deleted_teams,
      'registrations', v_deleted_registrations,
      'tokens', v_deleted_tokens,
      'formVersions', v_deleted_form_versions,
      'formConfigs', v_deleted_forms,
      'players', v_deleted_players,
      'seasons', v_deleted_seasons
    ),
    'preserved', jsonb_build_array(
      'admin_users',
      'database_schema_and_tables',
      'supabase_configuration',
      'audit_logs'
    ),
    'executedAt', now()
  );

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, user_id, user_email, details_json, season_id, created_at
  ) VALUES (
    'data_complete_reset',
    'system',
    'all_spl_data',
    NULLIF(btrim(COALESCE(p_admin_id, '')), ''),
    NULLIF(btrim(COALESCE(p_admin_email, '')), ''),
    v_summary || jsonb_build_object('adminName', COALESCE(p_admin_name, 'Super Administrator')),
    NULL,
    now()
  );

  RETURN v_summary;
END;
$$;

-- Restrict RPC execution to authenticated / service roles (never public anonymous)
REVOKE ALL ON FUNCTION public.spl_reset_season_data(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.spl_delete_season_permanently(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.spl_reset_all_tournament_data(TEXT, TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.spl_reset_season_data(TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.spl_delete_season_permanently(TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.spl_reset_all_tournament_data(TEXT, TEXT, TEXT) TO authenticated, service_role;
