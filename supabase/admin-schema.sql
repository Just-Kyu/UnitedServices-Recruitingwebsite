-- United Services — admin-managed marketplace tables
-- Run this ONCE in the Supabase SQL Editor (after schema.sql).
--
-- Two tables the admin curates from the /admin portal, and that the public
-- boards read from:
--   * offers  — carrier job offers shown to drivers (offers.html + homepage)
--   * drivers — available-driver cards shown to carriers (for-companies.html)
--
-- Security model:
--   * anon (the public site) can SELECT only rows where is_published = true.
--   * authenticated (the logged-in admin) can do EVERYTHING (add/edit/delete/
--     unpublish). So a random visitor with the public key can read the live
--     board but cannot create or tamper with listings.
--   * To log in, create one Supabase Auth user (see supabase/ADMIN-SETUP.md):
--       email: admin@unitedservices.app   password: <set in Supabase; keep it in the password manager>

-- ============================ offers ============================
create table if not exists public.offers (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  company       text not null,
  location      text,                 -- "Columbus, OH"
  route         text,                 -- OTR | Regional | Local | Dedicated
  equipment     text,                 -- Dry Van | Reefer | Flatbed | ...
  pay           text,                 -- "$0.62/mi" | "$1,500/wk" | "$26/hr"
  tags          text[],               -- ["CDL-A","2+ yrs","No-touch"]
  badge         text default 'Hiring now',
  notes         text,
  is_published  boolean not null default true
);
create index if not exists offers_pub_idx on public.offers (is_published, created_at desc);

-- ============================ drivers ============================
create table if not exists public.drivers (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  handle        text,                 -- shown as "Driver #1042" or an alias
  location      text,                 -- "Dallas, TX"
  cdl_class     text default 'CDL-A',
  years         text,                 -- "3 yrs" | "New"
  exp_level     text,                 -- no | mid | sr  (drives the board filter)
  equipment     text,                 -- Dry Van | Reefer | ...
  route         text,                 -- OTR | Regional | Local | Dedicated
  clearance     text default 'Clean record',  -- "SAP-cleared" | "Clean record"
  notes         text,
  is_published  boolean not null default true
);
create index if not exists drivers_pub_idx on public.drivers (is_published, created_at desc);

-- ============================ RLS ============================
alter table public.offers  enable row level security;
alter table public.drivers enable row level security;

drop policy if exists offers_public_read  on public.offers;
create policy offers_public_read  on public.offers  for select to anon           using (is_published = true);
drop policy if exists offers_admin_all     on public.offers;
create policy offers_admin_all     on public.offers  for all    to authenticated  using (true) with check (true);

drop policy if exists drivers_public_read on public.drivers;
create policy drivers_public_read on public.drivers for select to anon           using (is_published = true);
drop policy if exists drivers_admin_all    on public.drivers;
create policy drivers_admin_all    on public.drivers for all    to authenticated  using (true) with check (true);

grant select on public.offers,  public.drivers to anon;
grant all    on public.offers,  public.drivers to authenticated;

-- Let the admin also read/manage the inbound lead tables from the portal.
drop policy if exists driver_leads_admin_all  on public.driver_leads;
create policy driver_leads_admin_all  on public.driver_leads  for all to authenticated using (true) with check (true);
drop policy if exists company_leads_admin_all on public.company_leads;
create policy company_leads_admin_all on public.company_leads for all to authenticated using (true) with check (true);
grant select, update, delete on public.driver_leads, public.company_leads to authenticated;

-- ============================ seed ============================
-- Intentionally none. This file used to seed ten invented carriers
-- ("Cardinal Freightways", "Polar Line Logistics", ...) and six invented
-- drivers so the boards would not look empty. They shipped to production and
-- were visible on the live site. A platform selling verified carriers cannot
-- advertise fictional ones, so the boards now start empty and fill with real
-- rows from the admin portal.
