-- Shippo labels: buy-on-approve states, the purchase ledger, the daily spend
-- cap, and parcel dimensions on the catalog. A label is bought only by an
-- explicit owner approval through the service role; the ledger row is the
-- receipt and the idempotency guard.
alter table public.shipping_plans drop constraint shipping_plans_state_check,
  add constraint shipping_plans_state_check check(state in ('pending','acknowledged','declined','buying','purchased','failed'));
alter table public.shipping_plans add column if not exists shippo jsonb;

alter table public.products add column if not exists length_in numeric(6,2),
  add column if not exists width_in numeric(6,2),
  add column if not exists height_in numeric(6,2);

create table public.shipping_settings (
  tenant_id uuid primary key references public.tenants on delete cascade,
  daily_label_cap numeric(10,2) check(daily_label_cap>=0),
  updated_at timestamptz not null default now()
);
create table public.label_purchases (
  tenant_id uuid not null references public.tenants on delete cascade,
  id uuid primary key default gen_random_uuid(),
  plan_id uuid references public.shipping_plans(id) on delete set null,
  marketplace_order_id text not null,
  transaction_id text not null unique,
  carrier text,
  amount numeric(10,2) not null check(amount>=0),
  tracking_number text,
  run_date date not null,
  purchased_at timestamptz not null default now()
);
alter table public.shipping_settings enable row level security;
alter table public.label_purchases enable row level security;
revoke all on public.shipping_settings,public.label_purchases from public,anon,authenticated;
grant select,insert,update on public.shipping_settings,public.label_purchases to service_role;

-- The old decide_shipping acknowledged a plan (review, no label). Approval now
-- claims the plan for purchase in the caller (`buying`) and the caller records
-- `purchased`/`failed`; the RPC keeps only the decline so stale callers stay
-- safe. Approving through this function still never buys a label.
create or replace function public.decide_shipping(t uuid, d date, plan_id uuid, approve boolean)
returns text language plpgsql set search_path=public as $$
declare result text := 'declined';
begin
 perform 1 from shipping_plans where tenant_id=t and run_date=d and id=plan_id and state='pending' for update;
 if not found then raise exception 'Review plan'; end if;
 update shipping_plans set state=result where tenant_id=t and id=plan_id;
 return result;
end $$;
