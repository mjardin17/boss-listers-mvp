-- Allow a Threads connection in social_media_credentials.
-- Fresh installs already include 'threads' in migrations/social_media_oauth_schema.sql.
-- Run this on a database created before Threads was added.

DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'social_media_credentials'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%platform%'
  LOOP
    EXECUTE format('ALTER TABLE public.social_media_credentials DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.social_media_credentials
  ADD CONSTRAINT social_media_credentials_platform_check
  CHECK (platform IN (
    'instagram', 'tiktok', 'youtube', 'facebook', 'twitter',
    'linkedin', 'snapchat', 'pinterest', 'threads'
  ));
