-- ============================================================================
-- United Services — marketplace schema (Phase 1)
--
-- Run ONCE in the Supabase SQL Editor, after schema.sql and admin-schema.sql.
-- Safe to re-run: everything is `if not exists` / `create or replace`.
--
-- THE THREE-TIER DISCLOSURE MODEL
-- --------------------------------
-- A driver's data is released to a carrier in three steps, and the money
-- lands at the END, once the carrier has already satisfied itself that the
-- driver is hireable:
--
--   Tier 1  FREE       experience, equipment, region, SAP status,
--                      endorsements, category, desired pay, last active.
--                      Non-identifying. Anyone verified can browse it.
--
--   Tier 2  CONSENT    CDL number, DOB, issue + expiry date. The carrier
--                      requests, the DRIVER approves, and only then can the
--                      carrier read it -- to run MVR and PSP themselves.
--                      No charge, but see the harvesting guard below.
--
--   Tier 3  PAID       full name, phone, email. Credits are spent here.
--                      This is also where exclusivity starts.
--
-- HARVESTING GUARD
-- ----------------
-- Tier 2 hands over identity-theft-grade data (CDL# + DOB) for free, so the
-- gate is not money but commitment: a carrier must be VERIFIED and hold a
-- credit balance of at least the driver's reveal price before it may even
-- ask. That means a real card and a real transaction behind every request.
-- Drivers additionally cap out at 3 live grants, and each grant self-expires.
--
-- SECURITY POSTURE
-- ----------------
-- anon reads nothing here. Every cross-party read goes through a
-- security-definer function that re-checks the tier and writes an audit row;
-- RLS on the base tables denies carriers direct access, so the function is
-- the only path in.
-- ============================================================================

-- Supabase already has this, in the "extensions" schema, which is why the
-- functions that encrypt or hash look there as well as in public.
create extension if not exists pgcrypto;

-- ============================================================================
-- Roles
-- ============================================================================

do $$ begin
  create type user_role as enum ('driver', 'carrier', 'admin');
exception when duplicate_object then null; end $$;

create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  role        user_role not null,
  created_at  timestamptz not null default now(),
  last_active_at timestamptz not null default now()
);
create index if not exists profiles_role_idx on public.profiles (role);

-- Helpers used throughout the policies below. SECURITY DEFINER so a policy can
-- consult profiles without the caller needing to be able to read it.
create or replace function public.my_role() returns user_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'admin', false);
$$;

-- ============================================================================
-- Pricing — rows, not constants, so prices change without a deploy
-- ============================================================================

create table if not exists public.price_table (
  category    text primary key,
  label       text not null,
  credits     int  not null check (credits > 0),
  sort        int  not null default 0
);

insert into public.price_table (category, label, credits, sort) values
  ('sap',            'SAP',                                30, 1),
  ('no_experience',  'No experience',                      30, 2),
  ('local',          'Local',                              30, 3),
  ('company_driver', 'Company driver, 2yr+, clean MVR',    60, 4),
  ('lease',          'Lease purchase',                     75, 5),
  ('owner_operator', 'Owner operator',                    100, 6)
on conflict (category) do update set sort = excluded.sort;   -- never the price

create table if not exists public.credit_packs (
  id          text primary key,
  credits     int  not null check (credits > 0),
  price_cents int  not null check (price_cents > 0),
  is_starter  boolean not null default false,
  is_active   boolean not null default true,
  sort        int  not null default 0
);

-- 1 credit = $1. Discount grows with size and tops out at 10%.
-- The starter pack is the one-time entry ticket: 60 credits for $30.
insert into public.credit_packs (id, credits, price_cents, is_starter, sort) values
  ('starter_60', 60,  3000, true,  0),
  ('pack_50',    50,  4900, false, 1),
  ('pack_100',  100,  9600, false, 2),
  ('pack_200',  200, 18800, false, 3),
  ('pack_300',  300, 27600, false, 4),
  ('pack_500',  500, 45000, false, 5)
on conflict (id) do nothing;

-- ============================================================================
-- FMCSA census — USDOT -> registered contact. Synced monthly from the public
-- Motor Carrier Census file. SAFER's web snapshot and the QCMobile API do NOT
-- expose email; only this bulk file has EMAIL_ADDRESS, and only for ~65% of
-- carriers, which is why manual verification below is a first-class path.
-- ============================================================================

create table if not exists public.fmcsa_census (
  usdot        bigint primary key,
  legal_name   text,
  dba_name     text,
  email        text,
  phone        text,
  city         text,
  state        text,
  status       text,
  mcs150_date  date,
  synced_at    timestamptz not null default now()
);
create index if not exists fmcsa_census_name_idx on public.fmcsa_census using gin (to_tsvector('simple', coalesce(legal_name,'')));

-- ============================================================================
-- Carriers
-- ============================================================================

do $$ begin
  create type verify_status as enum ('unverified', 'pending', 'verified', 'rejected');
exception when duplicate_object then null; end $$;

create table if not exists public.carriers (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz not null default now(),
  usdot           bigint not null,                 -- one open account per USDOT, below
  mc_number       text,
  legal_name      text not null,
  dba_name        text,
  contact_name    text,
  contact_email   text,
  contact_phone   text,
  city            text,
  state           text,

  status          verify_status not null default 'unverified',
  verified_at     timestamptz,
  verified_method text,                            -- 'fmcsa_email' | 'manual_phone'
  verified_by     uuid references auth.users(id),
  review_notes    text,

  credits         int not null default 0 check (credits >= 0),
  is_blocked      boolean not null default false
);
create index if not exists carriers_status_idx on public.carriers (status, created_at desc);
-- Which version of /terms the company agreed to, and when, by our clock. Asked
-- at the USDOT step, never at sign-up.
alter table public.carriers add column if not exists terms_version     text;
alter table public.carriers add column if not exists terms_accepted_at timestamptz;
-- Set when the account is deleted but its payments have to stay on record. The
-- USDOT number is then free for the company to register again.
alter table public.carriers add column if not exists closed_at timestamptz;
alter table public.carriers drop constraint if exists carriers_usdot_key;
create unique index if not exists carriers_usdot_open_idx on public.carriers (usdot) where closed_at is null;

-- Several recruiters can share one carrier account.
create table if not exists public.carrier_users (
  carrier_id  uuid not null references public.carriers(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  is_owner    boolean not null default false,
  created_at  timestamptz not null default now(),
  primary key (carrier_id, user_id)
);
create index if not exists carrier_users_user_idx on public.carrier_users (user_id);

create or replace function public.my_carrier_id() returns uuid
language sql stable security definer set search_path = public as $$
  select carrier_id from public.carrier_users where user_id = auth.uid() limit 1;
$$;

-- Email verification codes. The code is stored hashed; a leaked table row
-- cannot be replayed.
create table if not exists public.carrier_verifications (
  id            uuid primary key default gen_random_uuid(),
  carrier_id    uuid not null references public.carriers(id) on delete cascade,
  code_hash     text not null,
  sent_to_masked text not null,                    -- "s•••@p•••.com" for the UI
  attempts      int not null default 0,
  expires_at    timestamptz not null,
  consumed_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists carrier_verifications_carrier_idx on public.carrier_verifications (carrier_id, created_at desc);

-- The starter pack is once per USDOT, and this table is never purged, so
-- deleting an account cannot re-earn it. Related MCs get up to 3 (a growing
-- group legitimately holds several DOT numbers).
create table if not exists public.intro_claims (
  usdot       bigint primary key,
  claimed_at  timestamptz not null default now(),
  carrier_id  uuid references public.carriers(id) on delete set null
);

-- ============================================================================
-- Drivers
-- ============================================================================

create table if not exists public.driver_profiles (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid unique references auth.users(id) on delete cascade,   -- null: deleted, emptied, kept for the payment
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  last_active_at timestamptz not null default now(),

  -- TIER 2 — name travels with the licence data, because PSP requires
  -- last name, first name, DOB, licence number and licence state together.
  -- A carrier cannot run the check without it.
  first_name     text,
  last_name      text,

  -- TIER 3 — released only after a paid unlock
  full_name      text,
  phone          text,
  email          text,

  -- TIER 1 — free to browse
  city           text,
  state          text,
  years_exp      numeric(4,1),
  cdl_class      text,
  equipment      text[]  not null default '{}',
  routes         text[]  not null default '{}',
  endorsements   text[]  not null default '{}',
  category       text references public.price_table(category),
  sap_status     boolean not null default false,
  desired_pay    text,                 -- free text: "$0.65/mi" or "28%"
  available_from date,

  is_published   boolean not null default false,
  is_paused      boolean not null default false
);
create index if not exists driver_profiles_browse_idx
  on public.driver_profiles (is_published, is_paused, last_active_at desc);
create index if not exists driver_profiles_category_idx on public.driver_profiles (category);

-- Additive, for a database where the earlier version of this file already ran.
alter table public.driver_profiles add column if not exists first_name text;
alter table public.driver_profiles add column if not exists last_name  text;
alter table public.driver_profiles alter column user_id drop not null;

-- A driver can be in several categories. `category` stays, as the one that sets
-- the price; the trigger below picks it, so a driver cannot.
alter table public.driver_profiles add column if not exists categories text[] not null default '{}';
-- Experience to the month. years_exp follows it and is what carriers filter on.
alter table public.driver_profiles add column if not exists exp_months int
  check (exp_months between 0 and 720);
-- Which version of /terms the driver ticked, and when, by our clock.
alter table public.driver_profiles add column if not exists terms_version     text;
alter table public.driver_profiles add column if not exists terms_accepted_at timestamptz;
-- now | soon (on available_from) | looking. Null: saved before we asked.
alter table public.driver_profiles add column if not exists availability text
  check (availability in ('now', 'soon', 'looking'));
alter table public.driver_profiles add column if not exists published_at timestamptz;

-- Is there a way to reach someone in this text? Contact details are what a
-- company pays for, so neither side may write them where the other reads for
-- free. The page has the same rule (A.contact in ui.js) to say so while typing;
-- tests/contact-cases.json holds both to the same answers.
create or replace function public.has_contact(p text) returns boolean
language plpgsql immutable set search_path = public as $$
declare w text := lower(coalesce(p, '')); t text; m text; d text; i int;
begin
  if w ~ '[a-z0-9._%+-]+\s*(@|[(\[]\s*at\s*[)\]])\s*[a-z0-9-]+\s*(\.|[(\[]\s*dot\s*[)\]]|\sdot\s)\s*[a-z]'
     or w ~ '(https?:|www\.|\m(t|wa)\.me\M|\mdot\s*com\M|[a-z0-9-]{2,}\.(com|net|org|info|biz|io)\M)'
     or w ~ '(^|[^a-z0-9])@[a-z][a-z0-9._]{2,}'
     or w ~ '\m(gmail|yahoo|hotmail|icloud|whats\s?app|telegram|viber|wechat|facebook|instagram|snapchat|tiktok)\M'
     or w ~ '\m(call|text|dial|phone|ring|message|email)\s+(us|me)\M' then return true; end if;

  -- Numbers written as words, or with the letter O for a zero.
  t := translate(w, '０１２３４５６７８９_', '0123456789 ');
  for i in 0..9 loop
    t := replace(t, (array['zero','one','two','three','four','five','six','seven','eight','nine'])[i + 1], i::text);
  end loop;
  t := regexp_replace(t, '\moh?(?=[\s.-]*\d)', '0', 'g');
  for i in 1..3 loop t := regexp_replace(t, '(\d)o', '\10', 'g'); end loop;
  t := regexp_replace(t, '\d{1,3}(,\d{3})*,\d00\M', 'n', 'g');                       -- 150,000 miles
  t := regexp_replace(t, '\m\d{1,4}[05]0\s*-\s*\$?\d{1,4}[05]0\M', 'n', 'g');        -- 2500-3000 a week

  if t ~ '\d{3}[^a-z0-9$/%]{0,4}\d{3}[^a-z0-9$/%]{0,4}\d{4}'                         -- 555 123 4567
     or t ~ '(\d[^a-z0-9$/%]{1,3}){6}\d(?!\d)'                                       -- 5 5 5 1 2 3 4
     or t ~ '\m(\d\d[\s.-]{1,3}){4}\d\d\M' then return true; end if;                 -- 55 51 23 45 67

  -- Split anywhere else: ten digits in a row, or eleven that start with 1.
  t := regexp_replace(t, '\m20[0-3]\d\M|\d?\.\d{1,3}\M', 'n', 'g');                  -- years, 0.65
  for m in select x[1] from regexp_matches(t, '\d(?:[\s.()+*~|-]{0,3}\d){9,}', 'g') x loop
    d := regexp_replace(m, '\D', '', 'g');
    if length(d) = 10 or d ~ '^1\d{10}$' then return true; end if;
  end loop;
  return false;
end $$;
revoke execute on function public.has_contact(text) from public, anon, authenticated;

create or replace function public.driver_profile_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.cdl_class := 'A';                      -- the only class we place

  -- What companies read for free says nothing about how to reach the driver.
  if (new.first_name, new.last_name) is distinct from (old.first_name, old.last_name)
     and (concat_ws(' ', new.first_name, new.last_name) ~ '[0-9@:/]' or public.has_contact(concat_ws(' ', new.first_name, new.last_name))
          or greatest(length(new.first_name), length(new.last_name)) > 40) then
    raise exception 'Write your name with letters only, as it is on your CDL.';
  end if;
  if new.city is distinct from old.city and (new.city ~ '[0-9@:/]' or public.has_contact(new.city) or length(new.city) > 60) then
    raise exception 'Write only the name of the city.';
  end if;
  if new.state is distinct from old.state and new.state !~ '^[A-Za-z]{2}$' then
    raise exception 'Write the state as two letters, like OH.';
  end if;
  if (new.desired_pay, new.equipment, new.routes, new.endorsements) is distinct from (old.desired_pay, old.equipment, old.routes, old.endorsements)
     and (length(new.desired_pay) > 40 or public.has_contact(new.desired_pay)
          or public.has_contact(array_to_string(new.equipment || new.routes || new.endorsements, ' '))) then
    raise exception 'Leave out phone numbers, emails and links. Companies get your number only after you say yes to them.';
  end if;

  -- Rounded down: 1 year 11 months is not yet "2+ years".
  if new.exp_months is distinct from old.exp_months then
    new.years_exp := trunc(new.exp_months / 12.0, 1);
  elsif new.years_exp is distinct from old.years_exp then
    new.exp_months := round(new.years_exp * 12);
  end if;

  if new.categories is not distinct from coalesce(old.categories, '{}')
     and new.category is distinct from old.category then
    new.categories := case when new.category is null then '{}' else array[new.category] end;
  end if;
  -- Said twice on the page, kept as one fact here.
  if new.sap_status then new.categories := new.categories || 'sap'::text; end if;
  new.sap_status := 'sap' = any(new.categories);

  -- Known ones only, once each. The dearest sets the price: otherwise an owner
  -- operator who also takes local work would be sold at the local price.
  select coalesce(array_agg(p.category order by p.sort), '{}'),
         (array_agg(p.category order by p.credits desc, p.sort desc))[1]
    into new.categories, new.category
    from public.price_table p where p.category = any(new.categories);

  if new.availability in ('now', 'looking') then new.available_from := null;
  elsif new.availability = 'soon' then new.available_from := coalesce(new.available_from, current_date + 14); end if;

  -- When they last joined the board, for "new since you looked". Going off and
  -- on again within a week is not joining.
  if new.is_published and not new.is_paused
     and not (coalesce(old.is_published, false) and not coalesce(old.is_paused, false))
     and coalesce(new.published_at < now() - interval '7 days', true) then
    new.published_at := now();
  end if;

  new.terms_accepted_at := case
    when new.terms_version is null then null
    when new.terms_version is distinct from old.terms_version then now()
    else old.terms_accepted_at end;
  return new;
end $$;

drop trigger if exists driver_profile_rules on public.driver_profiles;
create trigger driver_profile_rules before insert or update on public.driver_profiles
  for each row execute function public.driver_profile_rules();

-- Profiles saved before all that. Touches nothing the second time.
update public.driver_profiles
   set categories = array[case when category <> 'sap_local' then category
                               when sap_status then 'sap' else 'local' end]
 where categories = '{}' and category is not null;
update public.driver_profiles set exp_months = round(years_exp * 12)
 where exp_months is null and years_exp is not null;
update public.driver_profiles
   set cdl_class    = 'A',
       equipment    = array_remove(array_remove(equipment, 'Conestoga'), 'Hotshot'),
       endorsements = case when 'Hazmat' = any(endorsements) then array['Hazmat'] else '{}' end
 where cdl_class is distinct from 'A' or equipment && array['Conestoga', 'Hotshot']
    or not endorsements <@ array['Hazmat'];
delete from public.price_table where category = 'sap_local';

-- TIER 2 — licence data, encrypted at rest and in its own table so no
-- accidental `select *` elsewhere can leak it.
create table if not exists public.driver_cdl (
  driver_id    uuid primary key references public.driver_profiles(id) on delete cascade,
  cdl_number_e bytea,
  dob_e        bytea,
  issue_date   date,
  expiry_date  date,
  issue_state  text,
  updated_at   timestamptz not null default now()
);

-- ============================================================================
-- Tier 2: CDL consent
-- ============================================================================

do $$ begin
  create type cdl_request_status as enum ('pending', 'approved', 'declined', 'expired', 'revoked');
exception when duplicate_object then null; end $$;

create table if not exists public.cdl_requests (
  id           uuid primary key default gen_random_uuid(),
  carrier_id   uuid not null references public.carriers(id) on delete cascade,
  driver_id    uuid not null references public.driver_profiles(id) on delete cascade,
  status       cdl_request_status not null default 'pending',
  requested_at timestamptz not null default now(),
  decided_at   timestamptz,
  expires_at   timestamptz,                        -- set on approval: +30 days
  consent_text text,                               -- exactly what the driver agreed to
  consent_ip   text,
  revoked_at   timestamptz
);
alter table public.cdl_requests add column if not exists offer_id uuid;   -- which job it is about, if one
create unique index if not exists cdl_requests_live_idx
  on public.cdl_requests (carrier_id, driver_id)
  where status in ('pending', 'approved');
create index if not exists cdl_requests_driver_idx on public.cdl_requests (driver_id, status);

-- ============================================================================
-- Tier 3: paid contact unlock + exclusivity
-- ============================================================================

do $$ begin
  create type unlock_status as enum ('active', 'confirmed', 'released');
exception when duplicate_object then null; end $$;

create table if not exists public.contact_unlocks (
  id                   uuid primary key default gen_random_uuid(),
  carrier_id           uuid not null references public.carriers(id) on delete cascade,
  driver_id            uuid not null references public.driver_profiles(id) on delete cascade,
  credits_spent        int  not null,
  category             text,
  unlocked_at          timestamptz not null default now(),

  -- Exclusivity. The carrier must answer "did you contact this driver?".
  -- Silence for 48h auto-releases the driver; the carrier keeps the details.
  prompt_due_at        timestamptz not null default (now() + interval '48 hours'),
  contact_confirmed_at timestamptz,
  lock_expires_at      timestamptz,                -- confirm -> +5 days
  released_at          timestamptz,
  driver_disputed_at   timestamptz,                -- driver says "they never called"
  status               unlock_status not null default 'active'
);
alter table public.contact_unlocks add column if not exists outcome text check (outcome in ('hired', 'passed'));
alter table public.contact_unlocks add column if not exists hired_at timestamptz;
alter table public.contact_unlocks add column if not exists chat_closed_at timestamptz;
create index if not exists contact_unlocks_driver_idx on public.contact_unlocks (driver_id, status);
create index if not exists contact_unlocks_carrier_idx on public.contact_unlocks (carrier_id, unlocked_at desc);
create index if not exists contact_unlocks_sweep_idx on public.contact_unlocks (status, prompt_due_at);

-- A driver is locked while an unlock is live: either the 48h answer window is
-- still open, or the carrier confirmed and the 5-day window hasn't elapsed.
create or replace function public.driver_is_locked(p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.contact_unlocks u
    where u.driver_id = p_driver
      and u.released_at is null
      and (
        (u.contact_confirmed_at is null and u.prompt_due_at   > now()) or
        (u.contact_confirmed_at is not null and coalesce(u.lock_expires_at, now()) > now())
      )
  );
$$;

-- ============================================================================
-- Credits, disputes, support, audit
-- ============================================================================

create table if not exists public.credit_ledger (
  id               uuid primary key default gen_random_uuid(),
  carrier_id       uuid not null references public.carriers(id) on delete cascade,
  delta            int  not null,                  -- + purchase/refund, - spend
  balance_after    int  not null,
  reason           text not null,                  -- 'pack_purchase'|'unlock'|'refund'|'admin_adjust'
  pack_id          text references public.credit_packs(id),
  unlock_id        uuid references public.contact_unlocks(id) on delete set null,
  stripe_payment_id text,
  created_at       timestamptz not null default now()
);
create index if not exists credit_ledger_carrier_idx on public.credit_ledger (carrier_id, created_at desc);
create unique index if not exists credit_ledger_stripe_idx
  on public.credit_ledger (stripe_payment_id) where stripe_payment_id is not null;

create table if not exists public.disputes (
  id          uuid primary key default gen_random_uuid(),
  unlock_id   uuid not null references public.contact_unlocks(id) on delete cascade,
  raised_by   uuid references auth.users(id),
  reason      text not null,
  detail      text,
  status      text not null default 'open',        -- open | resolved | rejected
  resolution  text,
  credits_refunded int not null default 0,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists disputes_status_idx on public.disputes (status, created_at desc);

-- Duplicate-USDOT signups and lost-FMCSA-email cases land here so they reach
-- you rather than dead-ending the carrier.
create table if not exists public.support_tickets (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null,            -- 'duplicate_usdot'|'verify_help'|'other'
  usdot       bigint,
  email       text,
  name        text,
  phone       text,
  message     text,
  status      text not null default 'open',
  created_at  timestamptz not null default now(),
  handled_at  timestamptz,
  handled_by  uuid references auth.users(id)
);
create index if not exists support_tickets_status_idx on public.support_tickets (status, created_at desc);

create table if not exists public.audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor       uuid,
  actor_role  text,
  action      text not null,
  target_type text,
  target_id   uuid,
  detail      jsonb
);
create index if not exists audit_log_at_idx on public.audit_log (at desc);
create index if not exists audit_log_target_idx on public.audit_log (target_type, target_id);

-- ============================================================================
-- Secret storage for CDL encryption
--
-- No RLS policies are defined on this table, and RLS is enabled, so the anon
-- and authenticated roles can never read it. Only service_role and the
-- SECURITY DEFINER functions below (owned by the superuser that runs this
-- file) can. Set the key once:
--
--   insert into app_secrets (key, value) values ('cdl_key', '<64 random chars>');
-- ============================================================================

create table if not exists public.app_secrets (
  key   text primary key,
  value text not null
);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

create or replace function public.cdl_key() returns text
language sql stable security definer set search_path = public as $$
  select value from public.app_secrets where key = 'cdl_key';
$$;

create or replace function public.audit(
  p_action text, p_target_type text, p_target_id uuid, p_detail jsonb default '{}'::jsonb
) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_log (actor, actor_role, action, target_type, target_id, detail)
  values (auth.uid(), public.my_role()::text, p_action, p_target_type, p_target_id, p_detail);
$$;

-- ============================================================================
-- TIER 1 — the browsable driver pool
--
-- A view, not a policy on driver_profiles, so the identifying columns are not
-- merely filtered but absent. No phone, email or licence here. The first name and
-- the first letter of the last are ('John D.', never the rest: a full name can be
-- looked up and called without paying), for
-- a company that has confirmed its USDOT, and only when the driver ticked the
-- terms that say so ('2026-12-28.2' is the first version that does).
-- ============================================================================

-- security_invoker is deliberately OFF. The view runs with its owner's
-- rights, so carriers can read this projection without ever holding SELECT on
-- driver_profiles itself -- the identifying columns are unreachable, not just
-- unselected. The role test keeps drivers from browsing each other.
create or replace view public.driver_search
with (security_invoker = false) as
select
  d.id,
  d.city,
  d.state,
  d.years_exp,
  d.cdl_class,
  d.equipment,
  d.routes,
  d.endorsements,
  d.category,
  d.sap_status,
  d.desired_pay,
  d.available_from,
  d.last_active_at,
  public.driver_is_locked(d.id) as in_contact,
  d.categories,
  d.exp_months,
  case when n.shown and d.terms_version collate "C" >= '2026-12-28.2' then d.first_name end as first_name,
  case when n.shown and d.terms_version collate "C" >= '2026-12-28.2' then upper(left(nullif(btrim(d.last_name), ''), 1)) || '.' end as last_name,
  d.availability,
  case d.availability when 'now' then current_date when 'looking' then null else d.available_from end as ready_on,
  d.published_at
from public.driver_profiles d
cross join (select exists (select 1 from public.carriers c
                            where c.id = public.my_carrier_id() and c.status = 'verified') as shown) n
where d.is_published
  and not d.is_paused
  and d.last_active_at > now() - interval '60 days'    -- stale profiles drop out
  and coalesce(public.my_role() in ('carrier', 'admin'), false);

-- ============================================================================
-- TIER 2 — CDL request, consent, and the consent-checked read
-- ============================================================================

-- The exact sentence the driver ticks. Generated from the carrier's legal
-- name rather than typed by the carrier, so the consent can never name one
-- company while the data goes to another. Stored verbatim on approval.
create or replace function public.consent_sentence(p_carrier_name text)
returns text language sql immutable as $$
  select 'I consent that ' || coalesce(p_carrier_name, 'this carrier') ||
         ' can use my CDL to check my Background and MVR history.';
$$;

-- Carrier asks. Guarded: verified, unblocked, holds enough credits to actually
-- act on the answer, driver not already saturated with live grants.
drop function if exists public.request_cdl(uuid);
create or replace function public.request_cdl(p_driver uuid, p_offer uuid default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_carrier  uuid := public.my_carrier_id();
  v_credits  int;
  v_needed   int;
  v_live     int;
  v_today    int;
  v_verified boolean;
  v_terms    text;
  v_id       uuid;
begin
  if v_carrier is null then raise exception 'not a carrier'; end if;

  -- Unverified carriers CAN ask. Whether to hand a stranger your licence is
  -- the driver's call, and the request screen shows them the verification
  -- state plainly. Blocked carriers cannot ask at all.
  select c.credits, (c.status = 'verified'), c.terms_version into v_credits, v_verified, v_terms
    from public.carriers c
   where c.id = v_carrier and not c.is_blocked;
  if not found then raise exception 'carrier not found or blocked'; end if;
  if v_terms is null then raise exception 'agree to the Terms of use first'; end if;

  -- Volume ceiling. Consent already makes bulk collection impractical -- each
  -- licence needs its own human to say yes -- but a job-hungry driver is a
  -- softer gate than it looks, so cap the funnel too. Unverified carriers get
  -- a much smaller allowance until they verify.
  select count(*) into v_today
    from public.cdl_requests r
   where r.carrier_id = v_carrier and r.requested_at > now() - interval '24 hours';
  if v_today >= (case when v_verified then 25 else 5 end) then
    raise exception 'daily CDL request limit reached (% today)', v_today;
  end if;

  select p.credits into v_needed
    from public.driver_profiles d
    join public.price_table p on p.category = d.category
   where d.id = p_driver and d.is_published and not d.is_paused;
  if not found then raise exception 'driver unavailable'; end if;

  -- Commitment gate: you may not ask for a licence number you could not
  -- afford to act on. Keeps bulk harvesting off a free endpoint.
  if v_credits < v_needed then
    raise exception 'insufficient credits: need % to request this driver', v_needed;
  end if;

  select count(*) into v_live
    from public.cdl_requests r
   where r.driver_id = p_driver and r.status = 'approved'
     and coalesce(r.expires_at, now() + interval '1 day') > now();
  if v_live >= 3 then raise exception 'driver has reached the limit of live CDL grants'; end if;

  if p_offer is not null and not exists (select 1 from public.carrier_offers o
       where o.id = p_offer and o.carrier_id = v_carrier) then raise exception 'offer not found'; end if;

  insert into public.cdl_requests (carrier_id, driver_id, offer_id)
  values (v_carrier, p_driver, p_offer)
  returning id into v_id;

  perform public.audit('cdl_request', 'driver', p_driver,
    jsonb_build_object('carrier_id', v_carrier, 'request_id', v_id,
                       'carrier_verified', v_verified));
  return v_id;
end $$;

-- What the driver sees when deciding. The carrier's legal name and its
-- verification state are the whole basis of the choice, so they travel with
-- the request -- a definer view, since drivers hold no read on `carriers`.
create or replace view public.my_cdl_requests
with (security_invoker = false) as
select
  r.id,
  r.status,
  r.requested_at,
  r.expires_at,
  c.legal_name      as carrier_name,
  c.dba_name        as carrier_dba,
  c.usdot           as carrier_usdot,
  c.city            as carrier_city,
  c.state           as carrier_state,
  (c.status = 'verified') as carrier_verified,
  public.consent_sentence(c.legal_name) as consent_text,
  r.carrier_id,
  r.offer_id
from public.cdl_requests r
join public.carriers c on c.id = r.carrier_id
join public.driver_profiles d on d.id = r.driver_id
where d.user_id = auth.uid();

grant select on public.my_cdl_requests to authenticated;

-- Driver answers. Approval records the exact wording and expires in 30 days.
create or replace function public.respond_cdl_request(
  p_request uuid, p_approve boolean, p_ip text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare v_driver uuid;
begin
  select d.id into v_driver
    from public.cdl_requests r
    join public.driver_profiles d on d.id = r.driver_id
   where r.id = p_request and d.user_id = auth.uid() and r.status = 'pending';
  if not found then raise exception 'request not found'; end if;

  -- The wording is rebuilt here from the carrier on the row. A client could
  -- otherwise post back a sentence naming a different company than the one
  -- actually receiving the licence.
  update public.cdl_requests r
     set status       = case when p_approve then 'approved' else 'declined' end::cdl_request_status,
         decided_at   = now(),
         expires_at   = case when p_approve then now() + interval '30 days' end,
         consent_text = case when p_approve then
                          public.consent_sentence((select legal_name from public.carriers where id = r.carrier_id))
                        end,
         consent_ip   = case when p_approve then p_ip end
   where r.id = p_request;

  perform public.audit(
    case when p_approve then 'cdl_consent_granted' else 'cdl_consent_declined' end,
    'driver', v_driver, jsonb_build_object('request_id', p_request));
end $$;

-- Driver can withdraw at any time.
create or replace function public.revoke_cdl_consent(p_request uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_driver uuid;
begin
  select d.id into v_driver
    from public.cdl_requests r
    join public.driver_profiles d on d.id = r.driver_id
   where r.id = p_request and d.user_id = auth.uid() and r.status = 'approved';
  if not found then raise exception 'grant not found'; end if;

  update public.cdl_requests set status = 'revoked', revoked_at = now() where id = p_request;
  perform public.audit('cdl_consent_revoked', 'driver', v_driver,
    jsonb_build_object('request_id', p_request));
end $$;

-- Driver writes their own licence data; it is encrypted on the way in.
create or replace function public.set_my_cdl(
  p_number text, p_dob date, p_issue date, p_expiry date, p_state text
) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_driver uuid; v_phone text; v_key text := public.cdl_key();
begin
  select id, phone into v_driver, v_phone from public.driver_profiles where user_id = auth.uid();
  if v_driver is null then raise exception 'no driver profile'; end if;
  -- Companies read the licence before they pay, so it cannot carry a phone number.
  if p_number !~* '^[a-z0-9 *-]{1,25}$' then raise exception 'Write the CDL number as it is on your licence.'; end if;
  if length(regexp_replace(p_number, '\D', '', 'g')) >= 10
     and right(regexp_replace(p_number, '\D', '', 'g'), 10) = right(regexp_replace(v_phone, '\D', '', 'g'), 10) then
    raise exception 'That is your phone number. Write your CDL number.';
  end if;
  if v_key is null then raise exception 'cdl_key is not configured'; end if;

  insert into public.driver_cdl (driver_id, cdl_number_e, dob_e, issue_date, expiry_date, issue_state, updated_at)
  values (v_driver,
          pgp_sym_encrypt(p_number, v_key),
          pgp_sym_encrypt(p_dob::text, v_key),
          p_issue, p_expiry, p_state, now())
  on conflict (driver_id) do update set
    cdl_number_e = excluded.cdl_number_e,
    dob_e        = excluded.dob_e,
    issue_date   = excluded.issue_date,
    expiry_date  = excluded.expiry_date,
    issue_state  = excluded.issue_state,
    updated_at   = now();
end $$;

-- The ONLY way a carrier reads licence data. Re-checks consent on every call
-- and writes an audit row each time, so access is always reconstructable.
create or replace function public.get_driver_cdl(p_driver uuid)
returns table (first_name text, last_name text, cdl_number text, dob date,
               issue_date date, expiry_date date, issue_state text)
language plpgsql security definer set search_path = public, extensions as $$
declare v_carrier uuid := public.my_carrier_id(); v_key text := public.cdl_key();
begin
  if not public.is_admin() then
    if v_carrier is null then raise exception 'not a carrier'; end if;
    if not exists (
      select 1 from public.cdl_requests r
       where r.carrier_id = v_carrier and r.driver_id = p_driver
         and r.status = 'approved' and r.expires_at > now()
    ) then
      raise exception 'no active consent from this driver';
    end if;
  end if;

  perform public.audit('cdl_viewed', 'driver', p_driver,
    jsonb_build_object('carrier_id', v_carrier));

  return query
  select d.first_name, d.last_name,
         pgp_sym_decrypt(c.cdl_number_e, v_key)::text,
         pgp_sym_decrypt(c.dob_e, v_key)::date,
         c.issue_date, c.expiry_date, c.issue_state
    from public.driver_cdl c
    join public.driver_profiles d on d.id = c.driver_id
   where c.driver_id = p_driver;
end $$;

-- ============================================================================
-- TIER 3 — paid contact unlock
-- ============================================================================

create or replace function public.unlock_contact(p_driver uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_carrier uuid := public.my_carrier_id();
  v_price   int;
  v_cat     text;
  v_bal     int;
  v_id      uuid;
begin
  if v_carrier is null then raise exception 'not a carrier'; end if;

  -- Lock the carrier row so two tabs can't spend the same credits twice.
  select c.credits into v_bal from public.carriers c
   where c.id = v_carrier and c.status = 'verified' and not c.is_blocked
   for update;
  if not found then raise exception 'carrier not verified'; end if;

  select d.category, p.credits into v_cat, v_price
    from public.driver_profiles d
    join public.price_table p on p.category = d.category
   where d.id = p_driver and d.is_published and not d.is_paused;
  if not found then raise exception 'driver unavailable'; end if;

  -- Already unlocked? Hand back the existing row rather than charging twice.
  select id into v_id from public.contact_unlocks
   where carrier_id = v_carrier and driver_id = p_driver
   order by unlocked_at desc limit 1;
  if found then return v_id; end if;

  if public.driver_is_locked(p_driver) then
    raise exception 'driver is already in contact with another carrier';
  end if;
  if v_bal < v_price then
    raise exception 'insufficient credits: need %, have %', v_price, v_bal;
  end if;

  insert into public.contact_unlocks (carrier_id, driver_id, credits_spent, category)
  values (v_carrier, p_driver, v_price, v_cat)
  returning id into v_id;

  update public.carriers set credits = credits - v_price where id = v_carrier;

  insert into public.credit_ledger (carrier_id, delta, balance_after, reason, unlock_id)
  values (v_carrier, -v_price, v_bal - v_price, 'unlock', v_id);

  perform public.audit('contact_unlocked', 'driver', p_driver,
    jsonb_build_object('carrier_id', v_carrier, 'credits', v_price));
  return v_id;
end $$;

-- Contact details, readable only by a carrier that has paid.
create or replace function public.get_driver_contact(p_driver uuid)
returns table (full_name text, phone text, email text, city text, state text)
language plpgsql security definer set search_path = public as $$
declare v_carrier uuid := public.my_carrier_id();
begin
  if not public.is_admin() then
    if v_carrier is null then raise exception 'not a carrier'; end if;
    if not exists (
      select 1 from public.contact_unlocks u
       where u.carrier_id = v_carrier and u.driver_id = p_driver
    ) then
      raise exception 'contact not unlocked';
    end if;
  end if;

  return query
  select d.full_name, d.phone, d.email, d.city, d.state
    from public.driver_profiles d where d.id = p_driver;
end $$;

-- "Did you contact this driver?" -> yes. Extends the hold by five days.
create or replace function public.confirm_contact(p_unlock uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_carrier uuid := public.my_carrier_id();
begin
  update public.contact_unlocks
     set contact_confirmed_at = now(),
         lock_expires_at      = now() + interval '5 days',
         status               = 'confirmed'
   where id = p_unlock and carrier_id = v_carrier and released_at is null;
  if not found then raise exception 'unlock not found'; end if;
  perform public.audit('contact_confirmed', 'unlock', p_unlock, '{}'::jsonb);
end $$;

-- The 48-hour sweep. Silence releases the driver back into the pool; the
-- carrier keeps the contact details, so nothing they paid for is taken away.
-- marketplace-schedule.sql runs this every five minutes.
create or replace function public.sweep_expired_locks() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with released as (
    update public.contact_unlocks
       set released_at = now(), status = 'released'
     where released_at is null
       and (
         (contact_confirmed_at is null     and prompt_due_at   <= now()) or
         (contact_confirmed_at is not null and lock_expires_at <= now())
       )
    returning id
  )
  select count(*) into n from released;
  return n;
end $$;

-- Driver's side of the honesty check: "nobody called me". Recorded and shown to
-- the operator, never the trigger for release -- otherwise a driver could free
-- themselves by lying. Once per company, and only after a fair day to call.
create or replace function public.dispute_contact(p_unlock uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_u public.contact_unlocks;
begin
  select u.* into v_u
    from public.contact_unlocks u
    join public.driver_profiles d on d.id = u.driver_id
   where u.id = p_unlock and d.user_id = auth.uid()
     for update of u;
  if not found then raise exception 'unlock not found'; end if;
  if v_u.driver_disputed_at is not null then raise exception 'you have already told us about this company'; end if;
  if v_u.released_at is not null then raise exception 'you are already back on the board'; end if;
  if v_u.unlocked_at > now() - interval '24 hours' then raise exception 'give them 24 hours to call first'; end if;

  update public.contact_unlocks set driver_disputed_at = now() where id = p_unlock;
  insert into public.disputes (unlock_id, raised_by, reason, detail)
  values (p_unlock, auth.uid(), 'nobody_called', nullif(left(btrim(p_reason), 500), ''));
  perform public.audit('contact_disputed', 'unlock', p_unlock, '{}'::jsonb);
end $$;

-- ============================================================================
-- Carrier onboarding helpers
-- ============================================================================

-- USDOT lookup for the signup screen. Returns what the carrier may see --
-- never the registered email itself, only whether one exists and a masked
-- form, so typing DOT numbers can't be used to harvest carrier contacts.
create or replace function public.lookup_usdot(p_usdot bigint)
returns table (
  usdot bigint, legal_name text, dba_name text, city text, state text,
  status text, has_email boolean, masked_email text, already_registered boolean
)
language sql stable security definer set search_path = public as $$
  select
    f.usdot, f.legal_name, f.dba_name, f.city, f.state, f.status,
    (f.email is not null and f.email <> '') as has_email,
    case when f.email is null or f.email = '' then null
         else left(f.email, 1) || '•••@' ||
              left(split_part(f.email, '@', 2), 1) || '•••.' ||
              reverse(split_part(reverse(split_part(f.email, '@', 2)), '.', 1))
    end as masked_email,
    exists (select 1 from public.carriers c where c.usdot = p_usdot) as already_registered
  from public.fmcsa_census f
  where f.usdot = p_usdot;
$$;

-- A driver reading back their own licence data (to confirm what's on file).
create or replace function public.get_my_cdl()
returns table (cdl_number text, dob date, issue_date date, expiry_date date, issue_state text)
language plpgsql security definer set search_path = public, extensions as $$
declare v_driver uuid; v_key text := public.cdl_key();
begin
  select id into v_driver from public.driver_profiles where user_id = auth.uid();
  if v_driver is null then raise exception 'no driver profile'; end if;
  return query
  select pgp_sym_decrypt(c.cdl_number_e, v_key)::text,
         pgp_sym_decrypt(c.dob_e, v_key)::date,
         c.issue_date, c.expiry_date, c.issue_state
    from public.driver_cdl c where c.driver_id = v_driver;
end $$;

create or replace function public.touch_last_active() returns void
language sql security definer set search_path = public as $$
  update public.driver_profiles set last_active_at = now() where user_id = auth.uid();
$$;

-- ============================================================================
-- Row Level Security
--
-- Default: enabled everywhere, with no policy unless one is needed. A table
-- with RLS on and no matching policy is unreadable to anon/authenticated --
-- that is the intended state for driver_cdl, carrier_verifications,
-- intro_claims, fmcsa_census and app_secrets, all of which are reachable only
-- through the SECURITY DEFINER functions above.
-- ============================================================================

alter table public.profiles              enable row level security;
alter table public.price_table           enable row level security;
alter table public.credit_packs          enable row level security;
alter table public.fmcsa_census          enable row level security;
alter table public.carriers              enable row level security;
alter table public.carrier_users         enable row level security;
alter table public.carrier_verifications enable row level security;
alter table public.intro_claims          enable row level security;
alter table public.driver_profiles       enable row level security;
alter table public.driver_cdl            enable row level security;
alter table public.cdl_requests          enable row level security;
alter table public.contact_unlocks       enable row level security;
alter table public.credit_ledger         enable row level security;
alter table public.disputes              enable row level security;
alter table public.support_tickets       enable row level security;
alter table public.audit_log             enable row level security;

-- ---- profiles -------------------------------------------------------------
drop policy if exists profiles_self_read   on public.profiles;
create policy profiles_self_read   on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
drop policy if exists profiles_self_insert on public.profiles;
create policy profiles_self_insert on public.profiles for insert to authenticated
  with check (id = auth.uid() and role in ('driver', 'carrier'));   -- nobody self-grants admin
drop policy if exists profiles_self_update on public.profiles;
create policy profiles_self_update on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (public.is_admin()
              or (id = auth.uid() and role = public.my_role()));    -- or self-promotes later

-- ---- price lists (public reference data) ----------------------------------
drop policy if exists price_read on public.price_table;
create policy price_read on public.price_table for select to anon, authenticated using (true);
drop policy if exists price_admin on public.price_table;
create policy price_admin on public.price_table for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists packs_read on public.credit_packs;
create policy packs_read on public.credit_packs for select to anon, authenticated using (is_active);
drop policy if exists packs_admin on public.credit_packs;
create policy packs_admin on public.credit_packs for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---- carriers -------------------------------------------------------------
drop policy if exists carriers_own_read on public.carriers;
create policy carriers_own_read on public.carriers for select to authenticated
  using (id = public.my_carrier_id() or public.is_admin());
drop policy if exists carriers_own_update on public.carriers;
-- No update policy for carriers, on purpose. The row holds their credits, their
-- verified state and whether they are blocked; an own-row rule let a carrier
-- write all three from the browser. Every change goes through a function.
drop policy if exists carriers_admin_all on public.carriers;
create policy carriers_admin_all on public.carriers for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists carrier_users_own on public.carrier_users;
create policy carrier_users_own on public.carrier_users for select to authenticated
  using (user_id = auth.uid() or carrier_id = public.my_carrier_id() or public.is_admin());

-- ---- drivers --------------------------------------------------------------
-- Carriers get NO policy here. They reach drivers through driver_search and
-- the tier-gated functions, never this table.
drop policy if exists driver_own_read on public.driver_profiles;
create policy driver_own_read on public.driver_profiles for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists driver_own_write on public.driver_profiles;
create policy driver_own_write on public.driver_profiles for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists driver_own_update on public.driver_profiles;
create policy driver_own_update on public.driver_profiles for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

-- ---- CDL requests ---------------------------------------------------------
drop policy if exists cdl_req_visible on public.cdl_requests;
create policy cdl_req_visible on public.cdl_requests for select to authenticated
  using (
    carrier_id = public.my_carrier_id()
    or driver_id in (select id from public.driver_profiles where user_id = auth.uid())
    or public.is_admin()
  );

-- ---- unlocks --------------------------------------------------------------
drop policy if exists unlocks_visible on public.contact_unlocks;
create policy unlocks_visible on public.contact_unlocks for select to authenticated
  using (
    carrier_id = public.my_carrier_id()
    or driver_id in (select id from public.driver_profiles where user_id = auth.uid())
    or public.is_admin()
  );

-- ---- money ----------------------------------------------------------------
drop policy if exists ledger_own on public.credit_ledger;
create policy ledger_own on public.credit_ledger for select to authenticated
  using (carrier_id = public.my_carrier_id() or public.is_admin());

drop policy if exists disputes_visible on public.disputes;
create policy disputes_visible on public.disputes for select to authenticated
  using (raised_by = auth.uid() or public.is_admin());
drop policy if exists disputes_admin on public.disputes;
create policy disputes_admin on public.disputes for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---- support --------------------------------------------------------------
-- A carrier blocked at signup by a duplicate USDOT is not logged in yet, so
-- anon must be able to raise a ticket. They cannot read any back.
-- Tickets are opened by functions only; an open insert is a spam box.
drop policy if exists tickets_anon_insert on public.support_tickets;
drop policy if exists tickets_admin on public.support_tickets;
create policy tickets_admin on public.support_tickets for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---- audit ----------------------------------------------------------------
drop policy if exists audit_admin_read on public.audit_log;
create policy audit_admin_read on public.audit_log for select to authenticated
  using (public.is_admin());

-- ============================================================================
-- Grants
-- ============================================================================

revoke all on public.driver_cdl, public.app_secrets, public.carrier_verifications,
              public.intro_claims, public.fmcsa_census from anon, authenticated;

grant select on public.price_table, public.credit_packs to anon, authenticated;
grant select on public.driver_search to authenticated;
grant select, insert, update on public.driver_profiles to authenticated;
grant select on public.carriers, public.carrier_users, public.cdl_requests,
                public.contact_unlocks, public.credit_ledger, public.disputes to authenticated;
grant select on public.audit_log to authenticated;

-- Postgres grants EXECUTE on every new function to PUBLIC, and PUBLIC is not
-- a role you can leave out -- `anon` and `authenticated` inherit it. Revoking
-- from those two names therefore removes nothing, which left cdl_key() (the
-- key that decrypts every licence number and date of birth) callable by
-- anyone holding the public anon key. Start from nothing and grant back only
-- what the browser is meant to reach.
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function
  public.lookup_usdot(bigint),
  public.consent_sentence(text),
  public.request_cdl(uuid, uuid),
  public.respond_cdl_request(uuid, boolean, text),
  public.revoke_cdl_consent(uuid),
  public.set_my_cdl(text, date, date, date, text),
  public.get_my_cdl(),
  public.get_driver_cdl(uuid),
  public.unlock_contact(uuid),
  public.get_driver_contact(uuid),
  public.confirm_contact(uuid),
  public.dispute_contact(uuid, text),
  public.touch_last_active(),
  public.driver_is_locked(uuid),
  public.my_role(),
  public.my_carrier_id(),
  public.is_admin()
to authenticated;

-- Belt and braces: these three are the ones that would hurt most, so revoke
-- them by name as well, from PUBLIC too. cdl_key() in the wrong hands turns
-- every stored CDL number and DOB into plaintext.
revoke execute on function public.cdl_key()
  from public, anon, authenticated;
revoke execute on function public.sweep_expired_locks()
  from public, anon, authenticated;
revoke execute on function public.audit(text, text, uuid, jsonb)
  from public, anon, authenticated;
