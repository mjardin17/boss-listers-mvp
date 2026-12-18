-- Pinterest OAuth state is one-time, CSRF checked, and bound to a specific
-- authenticated tenant member. Legacy OAuth state rows may have null bindings.
ALTER TABLE public.oauth_states
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS redirect_uri text,
  ADD COLUMN IF NOT EXISTS api_environment text;

CREATE TABLE IF NOT EXISTS public.pinterest_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  connected_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  encrypted_credentials text NOT NULL,
  account_identifier text,
  scopes text NOT NULL DEFAULT '',
  expires_at timestamptz,
  api_environment text NOT NULL CHECK (api_environment IN ('trial','standard')),
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pinterest_connections_tenant_idx ON public.pinterest_connections(tenant_id);
ALTER TABLE public.pinterest_connections ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pinterest_connections TO service_role;
DROP POLICY IF EXISTS pinterest_connections_service_only ON public.pinterest_connections;
CREATE POLICY pinterest_connections_service_only ON public.pinterest_connections
  FOR ALL USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

CREATE OR REPLACE FUNCTION public.set_pinterest_connections_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pinterest_connections_updated_at ON public.pinterest_connections;
CREATE TRIGGER pinterest_connections_updated_at
  BEFORE UPDATE ON public.pinterest_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_pinterest_connections_updated_at();
