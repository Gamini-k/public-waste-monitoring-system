-- Run in the Supabase SQL Editor. Roles are assigned by the trusted backend;
-- public registration only accepts user and worker accounts.
create type public.app_role as enum ('user', 'worker', 'admin');
create type public.complaint_status as enum (
  'pending', 'assigned', 'in_progress', 'awaiting_review', 'completed', 'rejected'
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null,
  role public.app_role not null default 'user',
  created_at timestamptz not null default now()
);

create table public.workers (
  id uuid primary key references public.profiles(id) on delete cascade,
  phone text,
  availability text not null default 'available' check (availability in ('available', 'busy', 'inactive')),
  created_at timestamptz not null default now()
);

create table public.complaints (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  description text not null check (length(trim(description)) between 5 and 2000),
  photo_path text not null,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  status public.complaint_status not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.assignments (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  worker_id uuid not null references public.workers(id) on delete restrict,
  assigned_by uuid not null references public.profiles(id) on delete restrict,
  status text not null default 'assigned' check (status in ('assigned', 'in_progress', 'awaiting_review', 'completed', 'rejected', 'reassigned')),
  assigned_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index assignments_worker_id_idx on public.assignments(worker_id);
create index assignments_complaint_id_idx on public.assignments(complaint_id);

create table public.completion_photos (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  worker_id uuid not null references public.workers(id) on delete restrict,
  photo_path text not null,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  created_at timestamptz not null default now()
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete restrict,
  decision text not null check (decision in ('accepted', 'rejected')),
  reason text,
  created_at timestamptz not null default now(),
  check ((decision = 'accepted') or (reason is not null and length(trim(reason)) >= 3))
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  complaint_id uuid references public.complaints(id) on delete cascade,
  type text not null,
  message text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_created_idx on public.notifications(user_id, created_at desc);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare requested_role text := new.raw_user_meta_data ->> 'role';
begin
  if requested_role is null or requested_role not in ('user', 'worker') then requested_role := 'user'; end if;
  insert into public.profiles (id, email, full_name, role)
  values (new.id, new.email, coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), 'New account'), requested_role::public.app_role);
  if requested_role = 'worker' then
    insert into public.workers (id) values (new.id);
  end if;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end;
$$;
create trigger complaints_updated_at before update on public.complaints
for each row execute procedure public.set_updated_at();

create or replace function public.is_complaint_owner(target_complaint uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.complaints c where c.id = target_complaint and c.user_id = auth.uid());
$$;
create or replace function public.is_active_assigned_worker(target_complaint uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.assignments a where a.complaint_id = target_complaint
    and a.worker_id = auth.uid() and a.status in ('assigned', 'in_progress', 'awaiting_review', 'completed', 'rejected'));
$$;
revoke all on function public.is_complaint_owner(uuid) from public, anon;
revoke all on function public.is_active_assigned_worker(uuid) from public, anon;
grant execute on function public.is_complaint_owner(uuid) to authenticated;
grant execute on function public.is_active_assigned_worker(uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.workers enable row level security;
alter table public.complaints enable row level security;
alter table public.assignments enable row level security;
alter table public.completion_photos enable row level security;
alter table public.reviews enable row level security;
alter table public.notifications enable row level security;

-- Role claims are created only by the auth trigger. Management mutations run
-- through the authenticated, role-checked backend using its service key.
create policy "Profiles visible to owner and admins" on public.profiles for select to authenticated
using (id = auth.uid() or (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
create policy "Workers visible to admins and self" on public.workers for select to authenticated
using (id = auth.uid() or (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
create policy "Complaint owner read" on public.complaints for select to authenticated
using (user_id = auth.uid() or (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
create policy "Assigned workers read complaints" on public.complaints for select to authenticated
using (public.is_active_assigned_worker(id));
create policy "Assignment parties read" on public.assignments for select to authenticated
using ((worker_id = auth.uid() and status in ('assigned', 'in_progress', 'awaiting_review', 'completed', 'rejected'))
  or public.is_complaint_owner(complaint_id) or (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
create policy "Completion parties read" on public.completion_photos for select to authenticated
using (worker_id = auth.uid() or public.is_complaint_owner(complaint_id) or (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
create policy "Review parties read" on public.reviews for select to authenticated
using (user_id = auth.uid() or (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
create policy "Notification owner read and update" on public.notifications for select to authenticated
using (user_id = auth.uid());
create policy "Notification owner mark read" on public.notifications for update to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke update on public.notifications from authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Private buckets: the backend authorizes every upload and creates signed reads.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('complaint-photos', 'complaint-photos', false, 10485760, array['image/jpeg','image/png','image/webp']),
       ('completion-photos', 'completion-photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
