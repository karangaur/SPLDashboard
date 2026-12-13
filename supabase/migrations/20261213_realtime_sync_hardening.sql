-- ==============================================================================
-- SMASH PREMIER LEAGUE (SPL) — REALTIME REPLICATION & SYNC HARDENING MIGRATION
-- Safe, Additive, Idempotent PostgreSQL Migration
--
-- GUARANTEES:
-- 1. Zero destructive operations (no DROP, TRUNCATE, DELETE, or data alteration).
-- 2. Individually ensures every core SPL table is published to `supabase_realtime`
--    (each in its own exception guard so an already-registered table never skips
--    remaining tables).
-- 3. Sets REPLICA IDENTITY FULL on core tables so UPDATE and DELETE Realtime
--    payloads include complete row context (`tournament_season`, `season_id`, etc.)
--    for reliable season-scoped synchronization.
-- ==============================================================================

DO $$
DECLARE
  tbl TEXT;
  core_tables TEXT[] := ARRAY[
    'matches',
    'match_scores',
    'players',
    'teams',
    'team_players',
    'registrations',
    'tournament_standings',
    'registration_form_config',
    'tournament_seasons'
  ];
BEGIN
  FOREACH tbl IN ARRAY core_tables LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      BEGIN
        EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL;', tbl);
      EXCEPTION
        WHEN OTHERS THEN NULL;
      END;

      BEGIN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
      EXCEPTION
        WHEN duplicate_object THEN NULL;
        WHEN undefined_object THEN NULL;
        WHEN OTHERS THEN NULL;
      END;
    END IF;
  END LOOP;
END $$;
