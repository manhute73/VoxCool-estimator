begin;
create table public.voxcool_settings (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.voxcool_settings enable row level security;
revoke all on public.voxcool_settings from public, anon, authenticated;
grant select, insert, update, delete on public.voxcool_settings to service_role;
commit;
