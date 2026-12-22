alter table public.marketplace_listings drop constraint marketplace_listings_status_check,
 add constraint marketplace_listings_status_check check(status in ('draft','ready_to_post','active','posted','sold','ended','expired','error'));

create table public.pricing_settings (
 tenant_id uuid primary key references public.tenants on delete cascade,
 margin_pct numeric(5,2) not null check(margin_pct>=0 and margin_pct<100)
);
create table public.pricing_proposals (
 tenant_id uuid not null references public.tenants on delete cascade,
 id uuid primary key default gen_random_uuid(), run_date date not null,
 listing_key text not null, proposal jsonb not null,
 state text not null default 'pending' check(state in ('pending','declined','draft','applied')),
 unique(tenant_id,run_date,listing_key)
);
alter table public.pricing_settings enable row level security;
alter table public.pricing_proposals enable row level security;
revoke all on public.pricing_settings,public.pricing_proposals from public,anon,authenticated;
grant select,insert,update on public.pricing_settings,public.pricing_proposals to service_role;

-- Lock both the owner's floor and the single-use proposal. External
-- marketplace approvals are drafts; only Outpost uses products.price.
create function public.decide_price(t uuid, d date, proposal_id uuid, approve boolean)
returns text language plpgsql set search_path=public as $$
declare q jsonb; result text := 'declined';
begin
 select proposal into strict q from pricing_proposals where tenant_id=t and run_date=d and id=proposal_id and state='pending' for update;
 if approve then
   perform 1 from pricing_settings where tenant_id=t and margin_pct=(q->>'marginPct')::numeric for share;
   if not found and not (q->>'kind'='relist' and q->>'to' is null) then raise exception 'Review margin'; end if;
   perform 1 from products where tenant_id=t and sku=q->>'sku' and updated_at=(q->>'updatedAt')::timestamptz
     and sync_version=(q->>'version')::bigint and quantity>coalesce(reserved_quantity,0) and status in ('active','ended') for update;
   if not found then raise exception 'Review stock'; end if;
   result := 'draft';
   if q->>'kind'='price' and q->>'platform'='store' and q->>'manual'='false' then
     update products set price=(q->>'to')::numeric,updated_at=now()
       where tenant_id=t and sku=q->>'sku' and status='active' and published and price=(q->>'from')::numeric;
     if not found then raise exception 'Review price'; end if;
     result := 'applied';
   end if;
 end if;
 update pricing_proposals set state=result where tenant_id=t and id=proposal_id;
 return result;
end $$;
revoke all on function public.decide_price(uuid,date,uuid,boolean) from public,anon,authenticated;
grant execute on function public.decide_price(uuid,date,uuid,boolean) to service_role;

-- Optional historical inputs. Fees and net seller postage are line totals.
alter table public.order_items add column if not exists unit_cost numeric(10,2),
 add column if not exists seller_fees numeric(10,2),
 add column if not exists seller_shipping_cost numeric(10,2);
