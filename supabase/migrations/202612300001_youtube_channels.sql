-- 202612300001_youtube_channels.sql
-- MANY YOUTUBE CHANNELS (phase 1): per-channel YouTube credentials.
--
-- social_media_credentials is currently keyed by (user_id, platform): one
-- row per platform. YouTube needs one row per channel (Cards channel,
-- Diecast channel, ...), each with its own refresh token, name, thumbnail
-- and subscriber count. Everything here is additive and idempotent; existing
-- single-row logins keep working (channel_id = null).
--
-- channel_id, channel_thumbnail_url and channel_subscriber_count are public
-- channel metadata, not secrets. The tokens stay encrypted in
-- encrypted_credentials (AES-256-GCM, keyed by SECRET_KEY) exactly as today.

alter table public.social_media_credentials
  add column if not exists channel_id text,
  add column if not exists channel_thumbnail_url text,
  add column if not exists channel_subscriber_count text;

-- Re-key uniqueness on (user_id, platform, channel_id) so several YouTube
-- channels can coexist for one user. Non-YouTube rows keep channel_id =
-- null; Postgres treats NULL as distinct, so one row per platform still
-- holds and nothing already saved is disturbed.
alter table public.social_media_credentials
  drop constraint if exists social_media_credentials_user_id_platform_key;
alter table public.social_media_credentials
  add constraint social_media_credentials_user_id_platform_channel_key
    unique (user_id, platform, channel_id);

create index if not exists social_media_credentials_user_id_idx
  on public.social_media_credentials (user_id);
create index if not exists social_media_credentials_channel_id_idx
  on public.social_media_credentials (channel_id);

grant select, insert, update, delete on public.social_media_credentials to service_role;
