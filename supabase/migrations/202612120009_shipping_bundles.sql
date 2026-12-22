-- Shipping saver plans and eBay bundle offers. Approval state only: a shipping
-- plan never buys a label, and a bundle offer is only sent by an explicit owner
-- decision through the service role.
create table public.shipping_plans (
 tenant_id uuid not null references public.tenants on delete cascade,
 id uuid primary key default gen_random_uuid(), run_date date not null,
 marketplace_order_id text not null, plan jsonb not null,
 state text not null default 'pending' check(state in ('pending','acknowledged','declined')),
 unique(tenant_id,run_date,marketplace_order_id)
);
create table public.bundle_offers (
 tenant_id uuid not null references public.tenants on delete cascade,
 id uuid primary key default gen_random_uuid(), run_date date not null,
 listing_key text not null, offer jsonb not null,
 state text not null default 'pending' check(state in ('pending','approved','sent','failed','declined')),
 unique(tenant_id,run_date,listing_key)
);
alter table public.shipping_plans enable row level security;
alter table public.bundle_offers enable row level security;
revoke all on public.shipping_plans,public.bundle_offers from public,anon,authenticated;
grant select,insert,update on public.shipping_plans,public.bundle_offers to service_role;

-- Single-use decisions. acknowledge marks a label plan reviewed (no label is
-- bought here); approve only marks a bundle offer ready, the caller performs
-- the eBay send and records sent/failed afterwards.
create function public.decide_shipping(t uuid, d date, plan_id uuid, approve boolean)
returns text language plpgsql set search_path=public as $$
declare result text := 'declined';
begin
 perform 1 from shipping_plans where tenant_id=t and run_date=d and id=plan_id and state='pending' for update;
 if not found then raise exception 'Review plan'; end if;
 if approve then result := 'acknowledged'; end if;
 update shipping_plans set state=result where tenant_id=t and id=plan_id;
 return result;
end $$;
create function public.decide_bundle(t uuid, d date, offer_id uuid, approve boolean)
returns text language plpgsql set search_path=public as $$
declare result text := 'declined';
begin
 perform 1 from bundle_offers where tenant_id=t and run_date=d and id=offer_id and state='pending' for update;
 if not found then raise exception 'Review offer'; end if;
 if approve then result := 'approved'; end if;
 update bundle_offers set state=result where tenant_id=t and id=offer_id;
 return result;
end $$;
revoke all on function public.decide_shipping(uuid,date,uuid,boolean),public.decide_bundle(uuid,date,uuid,boolean) from public,anon,authenticated;
grant execute on function public.decide_shipping(uuid,date,uuid,boolean),public.decide_bundle(uuid,date,uuid,boolean) to service_role;
