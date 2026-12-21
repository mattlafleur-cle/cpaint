-- Forest City CPA work board: database schema
-- Run once in the Supabase SQL editor (Dashboard > SQL Editor > New query > paste > Run).
-- Safe to re-run: objects are created only if missing, and policies and triggers are replaced.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Staff logins. One row per person who signs in. New accounts start inactive
-- and see nothing until an admin approves them in the app (Team tab).
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  email       text not null,
  full_name   text,
  is_active   boolean not null default false,
  is_admin    boolean not null default false,
  created_at  timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Helpers used by the access rules. security definer so they can read
-- profiles without tripping profiles' own rules.
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and is_active)
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and is_active and is_admin)
$$;

-- ---------------------------------------------------------------------------
-- Firm data
-- ---------------------------------------------------------------------------
create table if not exists public.bookkeepers (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  email       text,
  role        text not null default 'Bookkeeper',
  capacity    integer check (capacity is null or capacity >= 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.clients (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  type           text not null default 'Business',
  status         text not null default 'Active'
                 check (status in ('Active','Onboarding','Paused','Offboarded')),
  services       text not null default '',
  frequency      text not null default 'Monthly',
  software       text not null default 'QuickBooks Online',
  bookkeeper_id  uuid references public.bookkeepers on delete set null,
  reviewer_id    uuid references public.bookkeepers on delete set null,
  notes          text not null default '',
  assigned_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users on delete set null
);
create index if not exists clients_bookkeeper_idx on public.clients (bookkeeper_id);

-- Client groups. Every client is in one of two top-level groups, Main or
-- Tax Work Only, and optionally in a subgroup inside it. Admins manage the
-- subgroup list on the Team tab.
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
  -- A client's subgroup must belong to the client's group. Deleting a subgroup
  -- leaves its clients in the group with no subgroup.
  if not exists (select 1 from pg_constraint where conname = 'clients_subgroup_fk') then
    alter table public.clients add constraint clients_subgroup_fk foreign key (subgroup_id, client_group)
      references public.subgroups (id, client_group) on delete set null (subgroup_id);
  end if;
end $$;
create index if not exists clients_group_idx on public.clients (client_group, subgroup_id);

create table if not exists public.tasks (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients on delete cascade,
  title         text not null,
  assignee_id   uuid references public.bookkeepers on delete set null, -- null = follows the client's bookkeeper
  due           date,
  repeat        text check (repeat in ('Monthly','Quarterly','Annual')),
  status        text not null default 'Not started'
                check (status in ('Not started','In progress','Waiting on client','Ready for review','Done')),
  notes         text not null default '',
  completed_at  timestamptz,
  spawned_next  boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  updated_by    uuid references auth.users on delete set null
);
create index if not exists tasks_client_idx on public.tasks (client_id);
create index if not exists tasks_open_due_idx on public.tasks (due) where status <> 'Done';

-- Every change of a client's bookkeeper, with who made it and when.
create table if not exists public.assignment_log (
  id               bigint generated always as identity primary key,
  client_id        uuid not null references public.clients on delete cascade,
  from_bookkeeper  uuid,            -- no foreign key: history must survive removing a person
  from_name        text,
  to_bookkeeper    uuid,
  to_name          text,
  changed_by       uuid,
  changed_by_email text,
  changed_at       timestamptz not null default now()
);
create index if not exists assignment_log_client_idx on public.assignment_log (client_id, changed_at desc);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
create or replace function public.touch() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if tg_table_name in ('clients','tasks') then new.updated_by := auth.uid(); end if;
  return new;
end $$;

drop trigger if exists touch_bookkeepers on public.bookkeepers;
create trigger touch_bookkeepers before update on public.bookkeepers for each row execute function public.touch();
drop trigger if exists touch_clients on public.clients;
create trigger touch_clients before insert or update on public.clients for each row execute function public.touch();
drop trigger if exists touch_tasks on public.tasks;
create trigger touch_tasks before insert or update on public.tasks for each row execute function public.touch();

-- Log bookkeeper changes and stamp assigned_at.
create or replace function public.log_assignment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.bookkeeper_id is not null then
      new.assigned_at := now();
    end if;
  elsif new.bookkeeper_id is distinct from old.bookkeeper_id then
    new.assigned_at := now();
  end if;
  return new;
end $$;

create or replace function public.log_assignment_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (tg_op = 'INSERT' and new.bookkeeper_id is not null)
     or (tg_op = 'UPDATE' and new.bookkeeper_id is distinct from old.bookkeeper_id) then
    insert into assignment_log (client_id, from_bookkeeper, from_name, to_bookkeeper, to_name, changed_by, changed_by_email)
    values (new.id,
            case when tg_op = 'UPDATE' then old.bookkeeper_id end,
            case when tg_op = 'UPDATE' then coalesce((select name from bookkeepers where id = old.bookkeeper_id),
                                                     case when old.bookkeeper_id is not null then 'Removed team member' end) end,
            new.bookkeeper_id,
            (select name from bookkeepers where id = new.bookkeeper_id),
            auth.uid(),
            (select email from profiles where id = auth.uid()));
  end if;
  return null;
end $$;

drop trigger if exists clients_assign_stamp on public.clients;
create trigger clients_assign_stamp before insert or update of bookkeeper_id on public.clients
  for each row execute function public.log_assignment();
drop trigger if exists clients_assign_log on public.clients;
create trigger clients_assign_log after insert or update of bookkeeper_id on public.clients
  for each row execute function public.log_assignment_after();

-- When a repeating task is marked Done, schedule the next one (once).
-- Done in the database so two people completing it at once can't create duplicates.
create or replace function public.task_done() returns trigger
language plpgsql security definer set search_path = public as $$
declare step interval;
begin
  if new.status = 'Done' and old.status is distinct from 'Done' then
    new.completed_at := now();
    if new.repeat is not null and not new.spawned_next then
      step := case new.repeat when 'Monthly' then interval '1 month'
                              when 'Quarterly' then interval '3 months'
                              when 'Annual' then interval '1 year' end;
      insert into tasks (client_id, title, assignee_id, due, repeat, notes)
      values (new.client_id, new.title, new.assignee_id,
              (coalesce(new.due, current_date) + step)::date, new.repeat, new.notes);
      new.spawned_next := true;
    end if;
  elsif new.status <> 'Done' then
    new.completed_at := null;
  end if;
  return new;
end $$;

drop trigger if exists tasks_done on public.tasks;
create trigger tasks_done before update of status on public.tasks
  for each row execute function public.task_done();

-- Admins can't remove their own admin rights or deactivate themselves
-- (prevents locking everyone out).
create or replace function public.guard_profile() returns trigger language plpgsql as $$
begin
  if old.id = auth.uid() and (not new.is_admin or not new.is_active) and old.is_admin then
    raise exception 'You cannot remove your own admin access.';
  end if;
  new.id := old.id; new.email := old.email; new.created_at := old.created_at;
  return new;
end $$;

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.guard_profile();

-- ---------------------------------------------------------------------------
-- Access rules (row level security). Nothing is readable without an approved login.
-- ---------------------------------------------------------------------------
alter table public.profiles       enable row level security;
alter table public.bookkeepers    enable row level security;
alter table public.clients        enable row level security;
alter table public.tasks          enable row level security;
alter table public.assignment_log enable row level security;
alter table public.subgroups      enable row level security;

-- profiles: you see your own row; approved staff see everyone; only admins change them.
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_staff());
drop policy if exists profiles_admin_update on public.profiles;
create policy profiles_admin_update on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists profiles_admin_delete on public.profiles;
create policy profiles_admin_delete on public.profiles for delete to authenticated
  using (public.is_admin() and id <> auth.uid());

-- bookkeepers: staff read; admins add, edit, remove.
drop policy if exists bk_read on public.bookkeepers;
create policy bk_read on public.bookkeepers for select to authenticated using (public.is_staff());
drop policy if exists bk_write on public.bookkeepers;
create policy bk_write on public.bookkeepers for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- subgroups: staff read; admins add, rename, remove.
drop policy if exists sub_read on public.subgroups;
create policy sub_read on public.subgroups for select to authenticated using (public.is_staff());
drop policy if exists sub_write on public.subgroups;
create policy sub_write on public.subgroups for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- clients: staff read, add, edit (including reassigning); only admins delete.
drop policy if exists clients_read on public.clients;
create policy clients_read on public.clients for select to authenticated using (public.is_staff());
drop policy if exists clients_insert on public.clients;
create policy clients_insert on public.clients for insert to authenticated with check (public.is_staff());
drop policy if exists clients_update on public.clients;
create policy clients_update on public.clients for update to authenticated
  using (public.is_staff()) with check (public.is_staff());
drop policy if exists clients_delete on public.clients;
create policy clients_delete on public.clients for delete to authenticated using (public.is_admin());

-- tasks: staff do everything.
drop policy if exists tasks_all on public.tasks;
create policy tasks_all on public.tasks for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- assignment log: staff read; rows are written only by the trigger.
drop policy if exists log_read on public.assignment_log;
create policy log_read on public.assignment_log for select to authenticated using (public.is_staff());

-- Table permissions. Newer Supabase projects don't grant these automatically.
-- Signed-in users get table access here; the rules above still decide which rows.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.bookkeepers, public.clients, public.tasks, public.subgroups to authenticated;
grant select, update, delete on public.profiles to authenticated;
grant select on public.assignment_log to authenticated;
grant execute on function public.is_staff(), public.is_admin() to authenticated;

-- Nothing for anonymous visitors.
revoke all on public.profiles, public.bookkeepers, public.clients, public.tasks, public.assignment_log, public.subgroups from anon;

-- ---------------------------------------------------------------------------
-- Live updates: everyone's screen refreshes when someone else makes a change.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['bookkeepers','clients','tasks','profiles','subgroups'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
