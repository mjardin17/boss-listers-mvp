-- Public product data only. Supplement products with published external offers
-- (e.g. KDP and licensed customizer copies), never private drafts.
create table public.ads_offers (
 tenant_id uuid references public.tenants on delete cascade,
 sku text, kind text not null check(kind in ('book','digital','copy','outpost','item')),
 title text not null, category text, url text not null, image_url text not null,
 price numeric not null check(price>0), cost numeric not null check(cost>=0),
 fees numeric not null check(fees>=0), quantity integer not null default 1,
 primary key(tenant_id,sku)
);
create table public.ads_campaigns (
 tenant_id uuid not null references public.tenants on delete cascade,
 id uuid primary key default gen_random_uuid(), day date not null, slot text not null,
 status text not null default 'pending', plan jsonb not null,
 refs text[] not null default '{}', remote_id text, remote_ads jsonb, reason text not null, lesson text, created_at timestamptz default now(),
 unique(tenant_id,day,slot), unique(tenant_id,id)
);
create index ads_refs on public.ads_campaigns using gin(refs);
create table public.ads_events (
 tenant_id uuid, campaign_id uuid not null, event_key text, ref text not null,
 spend numeric not null default 0 check(spend>=0), clicks integer not null default 0 check(clicks>=0),
 impressions integer not null default 0 check(impressions>=0), sales integer not null default 0 check(sales>=0),
 relayed boolean not null default false, margin numeric not null default 0, created_at timestamptz default now(),
 primary key(tenant_id,event_key), foreign key(tenant_id,campaign_id) references public.ads_campaigns(tenant_id,id) on delete cascade
);
create index ads_events_campaign on public.ads_events(tenant_id,campaign_id,created_at);
create table public.ads_history (
 tenant_id uuid not null, campaign_id uuid not null, status text not null, reason text not null,
 created_at timestamptz default now(), foreign key(tenant_id,campaign_id) references public.ads_campaigns(tenant_id,id) on delete cascade
);
create function public.ads_log() returns trigger language plpgsql set search_path=public as $$
begin
 insert into ads_history(tenant_id,campaign_id,status,reason) values(new.tenant_id,new.id,new.status,new.reason);
 return new;
end $$;
create trigger ads_change after insert or update of status,reason on public.ads_campaigns for each row execute function public.ads_log();

-- Serialize the cap check with the claim. Never release ambiguous launches or
-- recycle paused budgets: delayed spend reports could otherwise oversubscribe.
create function public.ads_claim(owner_id uuid, proposal uuid, cap numeric) returns boolean language plpgsql set search_path=public as $$
declare c ads_campaigns; reserved numeric; budget numeric;
begin
 perform pg_advisory_xact_lock(hashtextextended(owner_id::text,0));
 select * into c from ads_campaigns where tenant_id=owner_id and id=proposal and status='pending' and day=(now() at time zone 'UTC')::date for update;
 if not found then return false; end if;
 select coalesce(sum((plan->>'budget')::numeric),0) into reserved from ads_campaigns where tenant_id=owner_id and day=c.day and status not in ('pending','declined');
 budget:=(c.plan->>'budget')::numeric;
 if budget is null or budget<=0 or cap is null or reserved+budget>cap then return false; end if;
 update ads_campaigns set status='launching', reason=format('Approved $%s; $%s already reserved of $%s UTC cap.',budget,reserved,cap) where id=c.id;
 return true;
end $$;
revoke all on function public.ads_claim(uuid,uuid,numeric) from public,anon,authenticated;
grant execute on function public.ads_claim(uuid,uuid,numeric) to service_role;
alter table public.ads_offers enable row level security;
alter table public.ads_campaigns enable row level security;
alter table public.ads_events enable row level security;
alter table public.ads_history enable row level security;
-- Deny browser roles, including other tenant members. Owner routes only.
revoke all on public.ads_offers,public.ads_campaigns,public.ads_events,public.ads_history from anon,authenticated;
grant select,insert,update on public.ads_offers,public.ads_campaigns,public.ads_events to service_role;
grant select,insert on public.ads_history to service_role;
