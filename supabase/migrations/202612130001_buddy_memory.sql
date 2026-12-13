-- Additive Buddy memory store. Lessons/rules remain in the existing Buddy
-- lesson ledger; this table adds tenant-scoped facts and episodic outcomes.
create table if not exists public.buddy_memory (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('fact','rule','task','result','sale','price','proposal')),
  content text not null check (length(content) between 1 and 2000),
  embedding double precision[],
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists buddy_memory_tenant_created_idx
  on public.buddy_memory (tenant_id, created_at desc);
create unique index if not exists buddy_memory_sale_order_unique
  on public.buddy_memory (tenant_id, (metadata->>'order_id'))
  where kind = 'sale' and metadata ? 'order_id';
alter table public.buddy_memory enable row level security;
revoke all on public.buddy_memory from public, anon, authenticated;
grant select, insert, update, delete on public.buddy_memory to service_role;

-- Every order entering a paid state leaves a privacy-minimized sale lesson.
-- The trigger is idempotent across retries and excludes buyer/address fields.
create or replace function public.buddy_record_paid_order_memory()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.order_status = 'paid' and (tg_op = 'INSERT' or old.order_status is distinct from 'paid') then
    insert into public.buddy_memory (tenant_id, kind, content, metadata)
    values (
      new.tenant_id,
      'sale',
      left(coalesce(new.marketplace, 'marketplace') || ' sale: order ' || new.marketplace_order_id ||
        ', total ' || coalesce(new.currency, 'USD') || ' ' || coalesce(new.total_price::text, 'unknown') ||
        ', paid ' || coalesce(new.created_at::date::text, current_date::text), 1900),
      jsonb_build_object('source','order-paid','marketplace',new.marketplace,'order_id',new.marketplace_order_id,'total',new.total_price,'currency',new.currency,'status',new.order_status)
    ) on conflict do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists buddy_paid_order_memory on public.orders;
create trigger buddy_paid_order_memory after insert or update of order_status on public.orders
for each row execute function public.buddy_record_paid_order_memory();
revoke all on function public.buddy_record_paid_order_memory() from public, anon, authenticated;
