-- Offer auto-responder rules and their action log, plus the post-order
-- issue tracker (returns, cases, negative feedback seen once). All service
-- role only; rules start disabled and are turned on per item by the owner.
create table public.offer_rules (
 tenant_id uuid not null references public.tenants on delete cascade,
 sku text not null,
 accept_price numeric(10,2) not null check(accept_price>0),
 enabled boolean not null default false,
 updated_at timestamptz not null default now(),
 primary key (tenant_id, sku)
);
create table public.offer_actions (
 tenant_id uuid not null references public.tenants on delete cascade,
 id uuid primary key default gen_random_uuid(),
 offer_id text not null,
 listing_id text,
 sku text,
 action text not null,
 buyer_price numeric(10,2),
 counter_price numeric(10,2),
 reason text not null,
 outcome text not null default 'done',
 created_at timestamptz not null default now()
);
create table public.postorder_issues (
 tenant_id uuid not null references public.tenants on delete cascade,
 kind text not null check(kind in ('return','case','feedback')),
 external_id text not null,
 first_seen date not null,
 payload jsonb not null,
 primary key (tenant_id, kind, external_id)
);
alter table public.offer_rules enable row level security;
alter table public.offer_actions enable row level security;
alter table public.postorder_issues enable row level security;
revoke all on public.offer_rules,public.offer_actions,public.postorder_issues from public,anon,authenticated;
grant select,insert,update,delete on public.offer_rules,public.offer_actions,public.postorder_issues to service_role;
