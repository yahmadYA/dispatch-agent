-- Field Service Dispatch: Supabase schema.
-- Run once in Supabase > SQL Editor > New query > paste > Run. Safe to run again.
--
-- Security model: browsers NEVER read or write these tables. Row Level Security is switched on and no
-- policy is created, so the public (publishable) key is denied everything. Only the Cloudflare Worker, which
-- holds the secret key, touches them, and it checks who is asking and what role they have first.

create table if not exists public.profiles (
    id            uuid primary key references auth.users (id) on delete cascade,
    email         text,
    display_name  text,
    provider      text,
    role          text not null default 'customer' check (role in ('customer', 'rep', 'admin')),
    created_at    timestamptz not null default now(),
    last_seen_at  timestamptz not null default now()
);

-- One shared dispatch queue: the whole app state (requests, technicians, stock, logs) as one JSON document.
-- "version" lets the Worker detect that someone else saved first (optimistic concurrency).
create table if not exists public.app_state (
    id          integer primary key check (id = 1),
    version     bigint not null default 0,
    data        jsonb not null default '{}'::jsonb,
    updated_at  timestamptz not null default now()
);

alter table public.profiles  enable row level security;
alter table public.app_state enable row level security;

revoke all on public.profiles  from anon, authenticated;
revoke all on public.app_state from anon, authenticated;

-- An empty document: the Worker fills it with the demo technicians, locations and stock on first use.
insert into public.app_state (id, version, data) values (1, 0, '{}'::jsonb)
on conflict (id) do nothing;

-- Optional: make someone an admin by hand (use this if the BOOTSTRAP_ADMIN_EMAILS setting did not apply).
-- The person must have signed in once first.
--   update public.profiles set role = 'admin' where email = 'you@example.com';
