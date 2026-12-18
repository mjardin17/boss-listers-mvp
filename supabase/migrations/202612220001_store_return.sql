-- Store return: buyer offers, attributed redemptions, consented email, loyalty,
-- Drop of the Day, reminders, owner settings, printable cards and handoffs.
-- Apply manually after reviewing. No credentials or seed/fake buyer rows here.
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS category text;

create table if not exists public.store_return_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  next_purchase_discount_pct numeric(5,2) not null default 10 check (next_purchase_discount_pct between 0 and 90),
  repeat_discount_step_pct numeric(5,2) not null default 2 check (repeat_discount_step_pct between 0 and 25),
  max_discount_pct numeric(5,2) not null default 25 check (max_discount_pct between 1 and 90),
  code_valid_days integer not null default 60 check (code_valid_days between 1 and 365),
  loyalty_points_per_currency numeric(8,2) not null default 1 check (loyalty_points_per_currency between 0 and 1000),
  loyalty_reward_threshold integer not null default 100 check (loyalty_reward_threshold between 1 and 1000000),
  loyalty_reward_amount numeric(10,2) not null default 10 check (loyalty_reward_amount between 0 and 100000),
  referral_give_amount numeric(10,2) not null default 10 check (referral_give_amount between 0 and 100000),
  referral_get_amount numeric(10,2) not null default 10 check (referral_get_amount between 0 and 100000),
  free_gift_enabled boolean not null default false,
  free_gift_sku text,
  free_gift_min_orders integer not null default 5 check (free_gift_min_orders between 1 and 10000),
  email_daily_limit integer not null default 100 check (email_daily_limit between 1 and 100000),
  drop_minimum_match_score integer not null default 0 check (drop_minimum_match_score between 0 and 100),
  updated_at timestamptz not null default now()
);

create table if not exists public.store_return_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source_site text not null,
  source_order_id text not null,
  buyer_hash text not null,
  buyer_email text,
  currency text not null default 'USD',
  total numeric(12,2) not null default 0,
  category text,
  item_sku text,
  item_title text,
  item_data jsonb not null default '{}'::jsonb,
  source_event_id text,
  status text not null default 'paid' check (status in ('paid','refunded','cancelled')),
  points_earned integer not null default 0,
  loyalty_rewards_due integer not null default 0,
  free_gift_due boolean not null default false,
  repeat_number integer not null default 1,
  paid_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (tenant_id, source_site, source_order_id)
);
create index if not exists store_return_orders_buyer_idx on public.store_return_orders(tenant_id,buyer_hash,paid_at desc);

create table if not exists public.store_return_codes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code_hash text not null unique,
  code_last4 text not null,
  encrypted_code text not null,
  buyer_hash text not null,
  source_site text not null,
  purpose text not null default 'next_purchase' check (purpose in ('next_purchase','referral_give','referral_get','loyalty','free_gift','same_site_repeat')),
  discount_type text not null default 'percent' check (discount_type in ('percent','fixed','gift')),
  discount_value numeric(10,2) not null default 10 check (discount_value >= 0),
  gift_sku text,
  site_coupon_state text not null default 'not_required' check (site_coupon_state in ('not_required','pending','active','failed')),
  external_coupon_id text,
  source_order_id uuid references public.store_return_orders(id) on delete set null,
  repeat_number integer not null default 1,
  max_uses integer not null default 1 check (max_uses between 1 and 100),
  use_count integer not null default 0,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists store_return_codes_buyer_idx on public.store_return_codes(tenant_id,buyer_hash,created_at desc);
create unique index if not exists store_return_referral_reward_once_idx on public.store_return_codes(tenant_id,buyer_hash,source_order_id) where purpose='referral_get';

create table if not exists public.store_return_cards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_id uuid not null unique references public.store_return_orders(id) on delete cascade,
  source_site text not null,
  encrypted_code text,
  qr_signup_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.store_return_redemptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code_id uuid not null references public.store_return_codes(id) on delete restrict,
  source_site text not null,
  buyer_hash text not null,
  checkout_ref text not null,
  stripe_session_id text,
  stripe_payment_intent_id text,
  store_order_id text,
  discount_value numeric(10,2) not null,
  currency text not null default 'USD',
  state text not null default 'reserved' check (state in ('reserved','redeemed','expired','cancelled')),
  reserved_at timestamptz not null default now(),
  redeemed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, checkout_ref),
  unique (stripe_session_id)
);
create index if not exists store_return_redemptions_code_idx on public.store_return_redemptions(code_id,state);

create table if not exists public.store_return_loyalty (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  buyer_hash text not null,
  points integer not null default 0 check (points >= 0),
  lifetime_points integer not null default 0 check (lifetime_points >= 0),
  paid_orders integer not null default 0 check (paid_orders >= 0),
  rewards_issued integer not null default 0 check (rewards_issued >= 0),
  free_gift_issued boolean not null default false,
  favorite_categories text[] not null default '{}',
  referral_code_id uuid references public.store_return_codes(id) on delete set null,
  last_order_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,buyer_hash)
);

create table if not exists public.store_return_referrals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  referral_code_id uuid not null references public.store_return_codes(id) on delete restrict,
  referrer_hash text not null,
  referred_hash text,
  state text not null default 'open' check (state in ('open','qualified','rewarded','revoked')),
  referred_order_id uuid references public.store_return_orders(id) on delete set null,
  reward_code_id uuid references public.store_return_codes(id) on delete set null,
  created_at timestamptz not null default now(),
  qualified_at timestamptz,
  unique (tenant_id,referred_hash)
);

create table if not exists public.store_return_signups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  email text not null,
  email_hash text not null,
  state text not null default 'pending' check (state in ('pending','confirmed','unsubscribed')),
  consent_text text not null,
  consented_at timestamptz not null default now(),
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  confirm_token_hash text,
  unsubscribe_token_hash text not null,
  source_site text,
  source_card text,
  source_code text,
  source_social text,
  favorite_categories text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id,email_hash)
);
create index if not exists store_return_signups_status_idx on public.store_return_signups(tenant_id,state,created_at desc);

create table if not exists public.store_return_emails (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  signup_id uuid references public.store_return_signups(id) on delete set null,
  recipient_hash text not null,
  email_type text not null,
  idempotency_key text not null,
  state text not null default 'reserved' check (state in ('reserved','sent','failed')),
  subject text not null,
  sent_at timestamptz not null default now(),
  error_code text,
  unique (tenant_id,idempotency_key)
);
create index if not exists store_return_emails_daily_idx on public.store_return_emails(tenant_id,sent_at);

create table if not exists public.store_return_drops (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  drop_date date not null,
  subject text not null,
  body text not null,
  item_skus text[] not null default '{}',
  payload jsonb not null default '{}'::jsonb,
  state text not null default 'draft' check (state in ('draft','approved','sent','failed')),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id,drop_date)
);

create table if not exists public.store_return_audience_handoffs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  item_sku text not null,
  handoff_type text not null check (handoff_type in ('intake','sold')),
  payload_hash text not null,
  state text not null default 'pending' check (state in ('pending','sent','failed','skipped')),
  remote_id text,
  result_data jsonb not null default '{}'::jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id,item_sku,handoff_type,payload_hash)
);

create table if not exists public.store_return_inbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null,
  title text not null,
  detail text,
  related_id text,
  state text not null default 'open' check (state in ('open','done','dismissed')),
  created_at timestamptz not null default now()
);

-- Service-role-only access. Buyer/email data is never exposed to anonymous clients.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['store_return_settings','store_return_orders','store_return_codes','store_return_cards','store_return_redemptions','store_return_loyalty','store_return_referrals','store_return_signups','store_return_emails','store_return_drops','store_return_audience_handoffs','store_return_inbox'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_service_role_only', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL USING (auth.role() = ''service_role'') WITH CHECK (auth.role() = ''service_role'')', t || '_service_role_only', t);
  END LOOP;
END $$;

-- Atomic reservation prevents two concurrent checkouts consuming the same
-- one-use buyer code. Stripe webhook later confirms the reservation.
CREATE OR REPLACE FUNCTION public.store_return_reserve_code(
  p_tenant_id uuid, p_code_hash text, p_buyer_hash text, p_checkout_ref text,
  p_currency text DEFAULT 'USD'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c store_return_codes%ROWTYPE; r store_return_redemptions%ROWTYPE;
BEGIN
  IF p_checkout_ref IS NULL OR length(p_checkout_ref) < 8 OR length(p_checkout_ref) > 160 THEN
    RETURN jsonb_build_object('ok',false,'reason','invalid_checkout_ref');
  END IF;
  UPDATE store_return_redemptions SET state='expired' WHERE state='reserved' AND code_id IN (SELECT id FROM store_return_codes WHERE tenant_id=p_tenant_id AND code_hash=p_code_hash) AND reserved_at < now()-interval '24 hours';
  SELECT * INTO c FROM store_return_codes
    WHERE tenant_id=p_tenant_id AND code_hash=p_code_hash AND (buyer_hash=p_buyer_hash OR purpose='referral_give')
      AND purpose <> 'same_site_repeat' AND revoked_at IS NULL AND expires_at > now()
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','invalid_or_expired'); END IF;
  IF c.purpose='referral_give' AND c.buyer_hash=p_buyer_hash THEN RETURN jsonb_build_object('ok',false,'reason','self_referral'); END IF;
  IF c.purpose='referral_give' AND EXISTS (SELECT 1 FROM store_return_orders o WHERE o.tenant_id=p_tenant_id AND o.source_site='jardins-outpost' AND o.buyer_hash=p_buyer_hash AND o.status='paid') THEN RETURN jsonb_build_object('ok',false,'reason','referral_not_eligible'); END IF;
  SELECT * INTO r FROM store_return_redemptions WHERE tenant_id=p_tenant_id AND checkout_ref=p_checkout_ref;
  IF FOUND THEN
    IF r.code_id=c.id AND r.buyer_hash=p_buyer_hash AND r.state IN ('reserved','redeemed') THEN
      RETURN jsonb_build_object('ok',true,'already_reserved',true,'redemption_id',r.id,'code_id',c.id,'discount_type',c.discount_type,'discount_value',c.discount_value,'gift_sku',c.gift_sku,'purpose',c.purpose,'source_site',c.source_site,'referrer_hash',c.buyer_hash);
    END IF;
    RETURN jsonb_build_object('ok',false,'reason','checkout_ref_conflict');
  END IF;
  IF c.use_count >= c.max_uses OR EXISTS (SELECT 1 FROM store_return_redemptions x WHERE x.code_id=c.id AND x.state IN ('reserved','redeemed')) THEN
    RETURN jsonb_build_object('ok',false,'reason','already_used');
  END IF;
  INSERT INTO store_return_redemptions(tenant_id,code_id,source_site,buyer_hash,checkout_ref,discount_value,currency,state)
    VALUES(p_tenant_id,c.id,c.source_site,p_buyer_hash,p_checkout_ref,c.discount_value,upper(p_currency),'reserved') RETURNING * INTO r;
  RETURN jsonb_build_object('ok',true,'redemption_id',r.id,'code_id',c.id,'discount_type',c.discount_type,'discount_value',c.discount_value,'gift_sku',c.gift_sku,'expires_at',c.expires_at,'purpose',c.purpose,'source_site',c.source_site,'referrer_hash',c.buyer_hash);
END; $$;
REVOKE ALL ON FUNCTION public.store_return_reserve_code(uuid,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_return_reserve_code(uuid,text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.store_return_release_redemption(p_tenant_id uuid,p_checkout_ref text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE affected integer;
BEGIN
  UPDATE store_return_redemptions SET state='cancelled' WHERE tenant_id=p_tenant_id AND checkout_ref=p_checkout_ref AND state='reserved';
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected > 0;
END; $$;
REVOKE ALL ON FUNCTION public.store_return_release_redemption(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_return_release_redemption(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.store_return_confirm_redemption(
  p_tenant_id uuid, p_checkout_ref text, p_stripe_session_id text, p_payment_intent_id text, p_store_order_id text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r store_return_redemptions%ROWTYPE; c store_return_codes%ROWTYPE;
BEGIN
  SELECT * INTO r FROM store_return_redemptions WHERE tenant_id=p_tenant_id AND checkout_ref=p_checkout_ref FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','reservation_not_found'); END IF;
  IF r.state='redeemed' THEN
    SELECT * INTO c FROM store_return_codes WHERE id=r.code_id;
    RETURN jsonb_build_object('ok',true,'already_redeemed',true,'redemption_id',r.id,'code_id',r.code_id,'buyer_hash',r.buyer_hash,'purpose',c.purpose,'source_site',c.source_site,'referrer_hash',c.buyer_hash);
  END IF;
  IF r.state <> 'reserved' THEN RETURN jsonb_build_object('ok',false,'reason','reservation_not_active'); END IF;
  UPDATE store_return_redemptions SET state='redeemed',stripe_session_id=p_stripe_session_id,
    stripe_payment_intent_id=p_payment_intent_id,store_order_id=p_store_order_id,redeemed_at=now() WHERE id=r.id;
  UPDATE store_return_codes SET use_count=use_count+1 WHERE id=r.code_id;
  SELECT * INTO c FROM store_return_codes WHERE id=r.code_id;
  RETURN jsonb_build_object('ok',true,'redemption_id',r.id,'code_id',r.code_id,'buyer_hash',r.buyer_hash,'discount_value',r.discount_value,'purpose',c.purpose,'source_site',c.source_site,'referrer_hash',c.buyer_hash);
END; $$;
REVOKE ALL ON FUNCTION public.store_return_confirm_redemption(uuid,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_return_confirm_redemption(uuid,text,text,text,text) TO service_role;

-- Issue the referrer's reward exactly once per referred paid order, including
-- concurrent/retried Stripe deliveries. The partial unique index is a second guard.
CREATE OR REPLACE FUNCTION public.store_return_issue_referral_reward(
  p_tenant_id uuid,p_referral_id uuid,p_source_order_id uuid,p_buyer_hash text,
  p_code_hash text,p_code_last4 text,p_encrypted_code text,p_discount_value numeric,p_expires_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE referral store_return_referrals%ROWTYPE; reward store_return_codes%ROWTYPE; did_issue boolean := false;
BEGIN
  SELECT * INTO referral FROM store_return_referrals WHERE tenant_id=p_tenant_id AND id=p_referral_id FOR UPDATE;
  IF NOT FOUND OR referral.referrer_hash <> p_buyer_hash OR referral.state NOT IN ('qualified','rewarded') THEN
    RETURN jsonb_build_object('ok',false,'reason','referral_not_qualified');
  END IF;
  IF referral.reward_code_id IS NOT NULL THEN
    SELECT * INTO reward FROM store_return_codes WHERE id=referral.reward_code_id;
    RETURN jsonb_build_object('ok',true,'issued',false,'id',reward.id,'encrypted_code',reward.encrypted_code,'discount_value',reward.discount_value,'expires_at',reward.expires_at);
  END IF;
  INSERT INTO store_return_codes(tenant_id,code_hash,code_last4,encrypted_code,buyer_hash,source_site,purpose,discount_type,discount_value,source_order_id,expires_at)
    VALUES(p_tenant_id,p_code_hash,p_code_last4,p_encrypted_code,p_buyer_hash,'jardins-outpost','referral_get','fixed',greatest(p_discount_value,0),p_source_order_id,p_expires_at)
    ON CONFLICT (tenant_id,buyer_hash,source_order_id) WHERE purpose='referral_get' DO NOTHING
    RETURNING * INTO reward;
  IF NOT FOUND THEN
    SELECT * INTO reward FROM store_return_codes WHERE tenant_id=p_tenant_id AND buyer_hash=p_buyer_hash AND source_order_id=p_source_order_id AND purpose='referral_get';
  ELSE
    did_issue := true;
  END IF;
  IF reward.id IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','reward_insert_failed'); END IF;
  UPDATE store_return_referrals SET state='rewarded',reward_code_id=reward.id WHERE id=referral.id;
  RETURN jsonb_build_object('ok',true,'issued',did_issue,'id',reward.id,'encrypted_code',reward.encrypted_code,'discount_value',reward.discount_value,'expires_at',reward.expires_at);
END; $$;
REVOKE ALL ON FUNCTION public.store_return_issue_referral_reward(uuid,uuid,uuid,text,text,text,text,numeric,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_return_issue_referral_reward(uuid,uuid,uuid,text,text,text,text,numeric,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.store_return_mark_order_paid(p_tenant_id uuid,p_source_site text,p_source_order_id text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
 UPDATE store_return_orders SET status='paid' WHERE tenant_id=p_tenant_id AND source_site=p_source_site AND source_order_id=p_source_order_id;
END; $$;
REVOKE ALL ON FUNCTION public.store_return_mark_order_paid(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_return_mark_order_paid(uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.store_return_claim_email(p_tenant_id uuid,p_signup_id uuid,p_recipient_hash text,p_email_type text,p_idempotency_key text,p_subject text,p_daily_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE claimed store_return_emails%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_tenant_id::text),hashtext(current_date::text));
  SELECT * INTO claimed FROM store_return_emails WHERE tenant_id=p_tenant_id AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF claimed.state='failed' OR (claimed.state='reserved' AND claimed.sent_at < now()-interval '30 minutes') THEN
      UPDATE store_return_emails SET state='reserved',sent_at=now(),error_code=NULL WHERE id=claimed.id;
      RETURN jsonb_build_object('ok',true,'claimed',true,'email_id',claimed.id);
    END IF;
    RETURN jsonb_build_object('ok',true,'claimed',false,'state',claimed.state);
  END IF;
  IF (SELECT count(*) FROM store_return_emails WHERE tenant_id=p_tenant_id AND sent_at::date=current_date AND state IN ('reserved','sent')) >= greatest(p_daily_limit,1) THEN
    RETURN jsonb_build_object('ok',false,'reason','daily_limit');
  END IF;
  INSERT INTO store_return_emails(tenant_id,signup_id,recipient_hash,email_type,idempotency_key,subject,state)
    VALUES(p_tenant_id,p_signup_id,p_recipient_hash,p_email_type,p_idempotency_key,p_subject,'reserved')
    ON CONFLICT(tenant_id,idempotency_key) DO NOTHING RETURNING * INTO claimed;
  RETURN jsonb_build_object('ok',true,'claimed',claimed.id IS NOT NULL,'email_id',claimed.id);
END; $$;
REVOKE ALL ON FUNCTION public.store_return_claim_email(uuid,uuid,text,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_return_claim_email(uuid,uuid,text,text,text,text,integer) TO service_role;

-- One RPC is the idempotency boundary for all commerce sources. It adds loyalty
-- once per real order and records a sanitized item snapshot for Drop matching.
CREATE OR REPLACE FUNCTION public.store_return_apply_order(
  p_tenant_id uuid,p_source_site text,p_source_order_id text,p_buyer_hash text,
  p_buyer_email text,p_currency text,p_total numeric,p_item_sku text,
  p_item_title text,p_category text,p_item_data jsonb,p_source_event_id text,
  p_paid_at timestamptz DEFAULT now()
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE created_order store_return_orders%ROWTYPE; cfg store_return_settings%ROWTYPE; pts integer; rewards integer; current_points integer; issued integer; paid_count integer; gift_issued boolean; gift_due boolean;
BEGIN
  IF p_source_site IS NULL OR p_source_order_id IS NULL OR p_buyer_hash IS NULL THEN
    RETURN jsonb_build_object('ok',false,'reason','missing_order_identity');
  END IF;
  INSERT INTO store_return_settings(tenant_id) VALUES(p_tenant_id) ON CONFLICT(tenant_id) DO NOTHING;
  SELECT * INTO cfg FROM store_return_settings WHERE tenant_id=p_tenant_id;
  INSERT INTO store_return_orders(tenant_id,source_site,source_order_id,buyer_hash,buyer_email,currency,total,category,item_sku,item_title,item_data,source_event_id,paid_at)
    VALUES(p_tenant_id,lower(p_source_site),p_source_order_id,p_buyer_hash,lower(p_buyer_email),upper(coalesce(p_currency,'USD')),greatest(coalesce(p_total,0),0),p_category,p_item_sku,p_item_title,coalesce(p_item_data,'{}'::jsonb),p_source_event_id,coalesce(p_paid_at,now()))
    ON CONFLICT(tenant_id,source_site,source_order_id) DO NOTHING RETURNING * INTO created_order;
  IF NOT FOUND THEN
    SELECT * INTO created_order FROM store_return_orders WHERE tenant_id=p_tenant_id AND source_site=lower(p_source_site) AND source_order_id=p_source_order_id;
    RETURN jsonb_build_object('ok',true,'inserted',false,'order_id',created_order.id,'buyer_hash',created_order.buyer_hash,'points_earned',created_order.points_earned,'rewards_due',created_order.loyalty_rewards_due,'gift_due',created_order.free_gift_due,'paid_orders',created_order.repeat_number);
  END IF;
  pts := floor(created_order.total * cfg.loyalty_points_per_currency)::integer;
  INSERT INTO store_return_loyalty(tenant_id,buyer_hash,points,lifetime_points,paid_orders,favorite_categories,last_order_at)
    VALUES(p_tenant_id,p_buyer_hash,pts,pts,1,CASE WHEN p_category IS NULL THEN '{}'::text[] ELSE ARRAY[p_category] END,p_paid_at)
    ON CONFLICT(tenant_id,buyer_hash) DO UPDATE SET
      points=store_return_loyalty.points+EXCLUDED.points,
      lifetime_points=store_return_loyalty.lifetime_points+EXCLUDED.lifetime_points,
      paid_orders=store_return_loyalty.paid_orders+1,
      favorite_categories=CASE WHEN p_category IS NULL OR p_category=ANY(store_return_loyalty.favorite_categories) THEN store_return_loyalty.favorite_categories ELSE array_append(store_return_loyalty.favorite_categories,p_category) END,
      last_order_at=greatest(store_return_loyalty.last_order_at,EXCLUDED.last_order_at),updated_at=now();
  SELECT points,rewards_issued,paid_orders,free_gift_issued INTO current_points,issued,paid_count,gift_issued FROM store_return_loyalty WHERE tenant_id=p_tenant_id AND buyer_hash=p_buyer_hash FOR UPDATE;
  rewards := greatest(0,floor(current_points / greatest(cfg.loyalty_reward_threshold,1))::integer-issued);
  UPDATE store_return_loyalty SET rewards_issued=rewards_issued+rewards WHERE tenant_id=p_tenant_id AND buyer_hash=p_buyer_hash;
  gift_due := cfg.free_gift_enabled AND cfg.free_gift_sku IS NOT NULL AND paid_count >= cfg.free_gift_min_orders AND NOT gift_issued;
  IF gift_due THEN UPDATE store_return_loyalty SET free_gift_issued=true WHERE tenant_id=p_tenant_id AND buyer_hash=p_buyer_hash; END IF;
  UPDATE store_return_orders SET points_earned=pts,loyalty_rewards_due=rewards,free_gift_due=gift_due,repeat_number=paid_count WHERE id=created_order.id;
  RETURN jsonb_build_object('ok',true,'inserted',true,'order_id',created_order.id,'buyer_hash',p_buyer_hash,'points_earned',pts,'points',current_points,'rewards_due',rewards,'gift_due',gift_due,'paid_orders',paid_count);
END; $$;
REVOKE ALL ON FUNCTION public.store_return_apply_order(uuid,text,text,text,text,text,numeric,text,text,text,jsonb,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_return_apply_order(uuid,text,text,text,text,text,numeric,text,text,text,jsonb,text,timestamptz) TO service_role;
