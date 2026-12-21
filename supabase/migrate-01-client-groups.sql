-- Adds client groups (Main / Tax Work Only) and admin-managed subgroups.
-- For a database set up before December 21, 2026. Safe to run more than once.
-- (schema.sql already includes all of this for new setups.)

create table if not exists public.subgroups (
  id            uuid primary key default gen_random_uuid(),
  client_group  text not null check (client_group in ('Main','Tax Work Only')),
  name          text not null check (length(trim(name)) > 0),
  created_at    timestamptz not null default now(),
  unique (id, client_group)
);
create unique index if not exists subgroups_name_idx on public.subgroups (client_group, lower(name));

alter table public.clients add column if not exists client_group text not null default 'Main';
alter table public.clients add column if not exists subgroup_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_group_check') then
    alter table public.clients add constraint clients_group_check check (client_group in ('Main','Tax Work Only'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'clients_subgroup_fk') then
    alter table public.clients add constraint clients_subgroup_fk foreign key (subgroup_id, client_group)
      references public.subgroups (id, client_group) on delete set null (subgroup_id);
  end if;
end $$;
create index if not exists clients_group_idx on public.clients (client_group, subgroup_id);

alter table public.subgroups enable row level security;
drop policy if exists sub_read on public.subgroups;
create policy sub_read on public.subgroups for select to authenticated using (public.is_staff());
drop policy if exists sub_write on public.subgroups;
create policy sub_write on public.subgroups for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.subgroups to authenticated;
revoke all on public.subgroups from anon;

do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'subgroups') then
    alter publication supabase_realtime add table public.subgroups;
  end if;
end $$;
