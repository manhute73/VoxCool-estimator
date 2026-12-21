-- Apply once in the intended Supabase project, not in a public client.
begin;
create table if not exists public.estimator_calculations (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null,
  fingerprint text not null check (length(fingerprint)=64),
  snapshot jsonb not null,
  version text not null,
  created_at timestamptz not null default now(),
  unique(session_id, fingerprint)
);
create table if not exists public.estimator_reports (
  id uuid primary key default gen_random_uuid(),
  calculation_id uuid not null references public.estimator_calculations(id) on delete cascade,
  fingerprint text not null check (length(fingerprint)=64),
  contact jsonb not null,
  generator_version text not null,
  file_path text,
  file_sha256 text,
  created_at timestamptz not null default now(),
  unique(calculation_id, fingerprint)
);
create table if not exists public.estimator_report_events (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.estimator_reports(id) on delete cascade,
  request_id uuid not null,
  kind text not null check (kind in ('download','email')),
  status text not null check (status in ('pending','ready','accepted','accepted_without_confirmation','send_failed','unknown')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(request_id, kind)
);
create index if not exists estimator_calculations_created_idx on public.estimator_calculations(created_at desc,id desc);
create index if not exists estimator_events_report_idx on public.estimator_report_events(report_id,created_at desc);
create table if not exists public.estimator_history_limits (
  scope text not null,
  window_start timestamptz not null,
  count integer not null,
  primary key(scope,window_start)
);
alter table public.estimator_calculations enable row level security;
alter table public.estimator_reports enable row level security;
alter table public.estimator_report_events enable row level security;
alter table public.estimator_history_limits enable row level security;
revoke all on public.estimator_calculations, public.estimator_reports, public.estimator_report_events, public.estimator_history_limits from anon, authenticated, public;
grant select,insert,update,delete on public.estimator_calculations, public.estimator_reports, public.estimator_report_events, public.estimator_history_limits to service_role;

-- Durable rate limit across function instances. Scope is a server-side HMAC.
create or replace function public.estimator_history_reserve(p_scope text,p_max integer)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  if p_max < 1 or p_max > 1000 or length(p_scope)>128 then return false; end if;
  delete from public.estimator_history_limits where window_start < now() - interval '1 day';
  insert into public.estimator_history_limits(scope,window_start,count)
    values(p_scope,date_bin(interval '15 minutes',now(),timestamptz '2000-01-01'),1)
    on conflict(scope,window_start) do update set count=public.estimator_history_limits.count+1
    returning count into n;
  return n<=p_max;
end;
$$;
revoke all on function public.estimator_history_reserve(text,integer) from public,anon,authenticated;
grant execute on function public.estimator_history_reserve(text,integer) to service_role;
create or replace function public.estimator_history_search(p_search text,p_from timestamptz,p_to timestamptz)
returns setof public.estimator_calculations language sql stable security invoker set search_path='' as $$
  select c.* from public.estimator_calculations c
  where (p_from is null or c.created_at>=p_from) and (p_to is null or c.created_at<p_to)
    and (coalesce(p_search,'')='' or strpos(lower(c.id::text),lower(p_search))>0
      or strpos(lower(c.snapshot->'estimate'->>'pcm'),lower(p_search))>0
      or exists(select 1 from public.estimator_reports r where r.calculation_id=c.id
        and (strpos(lower(r.contact->>'company'),lower(p_search))>0 or strpos(lower(r.contact->>'email'),lower(p_search))>0
        or strpos(lower(r.contact->>'name'),lower(p_search))>0 or strpos(lower(r.contact->>'location'),lower(p_search))>0)));
$$;
revoke all on function public.estimator_history_search(text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.estimator_history_search(text,timestamptz,timestamptz) to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('estimator-private-reports','estimator-private-reports',false,10485760,array['application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
-- Restrictive policy also blocks access if another permissive storage policy exists.
drop policy if exists estimator_private_reports_deny_clients on storage.objects;
create policy estimator_private_reports_deny_clients on storage.objects as restrictive for all to anon,authenticated
using (bucket_id <> 'estimator-private-reports') with check (bucket_id <> 'estimator-private-reports');
commit;
