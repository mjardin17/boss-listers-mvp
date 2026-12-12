-- One durable, tenant-scoped daily Morning Run summary. The service role writes
-- scheduled results; signed-in tenant members may only read their own report.
create table if not exists public.morning_run_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  run_date date not null,
  status text not null check (status in ('running', 'completed', 'completed_with_failures', 'failed')),
  report jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (tenant_id, run_date)
);

alter table public.morning_run_reports enable row level security;
revoke all on public.morning_run_reports from anon, authenticated;
grant select on public.morning_run_reports to authenticated;
grant select, insert, update on public.morning_run_reports to service_role;

drop policy if exists "morning_run_member_read" on public.morning_run_reports;
create policy "morning_run_member_read"
  on public.morning_run_reports for select
  using (tenant_id in (select tenant_id from public.tenant_members where user_id = auth.uid()));
