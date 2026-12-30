-- United Services — company profile, offers, match score, hiring board, chat,
-- saved searches, profile views and phone notifications
--
-- Run AFTER marketplace-refunds.sql. Safe to re-run.
--
-- Nothing here moves the paywall. A company's own words may not carry a phone
-- number, an email or a link, and chat opens only on a contact that was paid
-- for, so neither can be used to reach a driver without unlocking them.

-- ===========================================================================
-- What a company may write
-- ===========================================================================

create or replace function public.check_company_text(variadic p text[]) returns void
language plpgsql immutable set search_path = public as $$
declare t text;
begin
  foreach t in array p loop
    if t is null then continue; end if;
    if public.has_contact(t) then
      raise exception 'Leave out phone numbers, emails, links and "call us". Drivers answer you here on the site.';
    end if;
    -- Title VII and the ADEA: a job ad may not screen on sex or age.
    if t ~* '\m(no|only)\s+(men|women|males?|females?)\M' or t ~* '\m(men|women|males?|females?)\s+only\M'
       or t ~* '\mage[sd]?\s*:?\s*\d' or t ~* '\m(under|over)\s+\d\d\s+(years|yrs)\s+old' then
      raise exception 'A job offer cannot choose by sex or age. Describe the job instead: experience, equipment, endorsements.';
    end if;
  end loop;
end $$;

-- ===========================================================================
-- Company profile
-- ===========================================================================

create table if not exists public.carrier_profiles (
  carrier_id    uuid primary key references public.carriers(id) on delete cascade,
  about         text check (length(about) <= 1200),
  categories    text[] not null default '{}',
  equipment     text[] not null default '{}',
  routes        text[] not null default '{}',
  hiring_states text[] not null default '{}',              -- empty: anywhere
  truck         text check (length(truck) <= 60),
  truck_year    int  check (truck_year between 1990 and 2040),
  fleet_size    int  check (fleet_size between 1 and 100000),
  pay           text check (length(pay) <= 60),
  home_time     text check (length(home_time) <= 80),
  benefits      text[] not null default '{}',
  updated_at    timestamptz not null default now()
);

create or replace function public.carrier_profile_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_company_text(new.about, new.truck, new.pay, new.home_time,
    array_to_string(new.benefits || new.equipment || new.routes || new.categories || new.hiring_states, ' '));
  if coalesce(array_length(new.benefits, 1), 0) > 12 then raise exception 'twelve benefits at most'; end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists carrier_profile_rules on public.carrier_profiles;
create trigger carrier_profile_rules before insert or update on public.carrier_profiles
  for each row execute function public.carrier_profile_rules();

alter table public.carrier_profiles enable row level security;
drop policy if exists carrier_profile_own on public.carrier_profiles;
create policy carrier_profile_own on public.carrier_profiles for all to authenticated
  using (carrier_id = public.my_carrier_id() or public.is_admin())
  with check (carrier_id = public.my_carrier_id());

-- ===========================================================================
-- Offers
-- ===========================================================================

create table if not exists public.carrier_offers (
  id             uuid primary key default gen_random_uuid(),
  carrier_id     uuid not null references public.carriers(id) on delete cascade,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  title          text not null check (length(btrim(title)) between 3 and 80),
  category       text not null references public.price_table(category),
  equipment      text not null,
  route          text not null,
  min_exp_months int  not null default 0 check (min_exp_months between 0 and 240),
  accepts_sap    boolean not null default false,
  hazmat         boolean not null default false,
  states         text[] not null default '{}',             -- empty: anywhere
  pay            text check (length(pay) <= 60),
  home_time      text check (length(home_time) <= 80),
  truck          text check (length(truck) <= 60),
  truck_year     int  check (truck_year between 1990 and 2040),
  details        text check (length(details) <= 1500),
  is_open        boolean not null default true
);
create index if not exists carrier_offers_open_idx on public.carrier_offers (is_open, created_at desc);
create index if not exists carrier_offers_carrier_idx on public.carrier_offers (carrier_id, created_at desc);

create or replace function public.carrier_offer_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_company_text(new.title, new.pay, new.home_time, new.truck, new.details,
    concat_ws(' ', new.equipment, new.route, array_to_string(new.states, ' ')));
  -- An SAP driver is asked for with accepts_sap, so the two cannot disagree.
  if new.category = 'sap' then raise exception 'choose the kind of job, and tick the SAP box'; end if;
  if new.is_open and exists (select 1 from public.carriers where id = new.carrier_id and is_blocked) then
    raise exception 'this account is blocked';
  end if;
  if new.is_open and (select count(*) from public.carrier_offers o
                       where o.carrier_id = new.carrier_id and o.is_open and o.id <> new.id) >= 10 then
    raise exception 'ten open offers at most: close one first';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists carrier_offer_rules on public.carrier_offers;
create trigger carrier_offer_rules before insert or update on public.carrier_offers
  for each row execute function public.carrier_offer_rules();

alter table public.carrier_offers enable row level security;
drop policy if exists carrier_offers_own on public.carrier_offers;
create policy carrier_offers_own on public.carrier_offers for all to authenticated
  using (carrier_id = public.my_carrier_id() or public.is_admin())
  with check (carrier_id = public.my_carrier_id());

-- "I'm interested". Says nothing the company could not already see for free.
create table if not exists public.offer_interest (
  id         uuid primary key default gen_random_uuid(),
  offer_id   uuid not null references public.carrier_offers(id) on delete cascade,
  driver_id  uuid not null references public.driver_profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (offer_id, driver_id)
);
alter table public.offer_interest enable row level security;
drop policy if exists offer_interest_visible on public.offer_interest;
create policy offer_interest_visible on public.offer_interest for select to authenticated
  using (offer_id in (select o.id from public.carrier_offers o where o.carrier_id = public.my_carrier_id())
      or driver_id in (select d.id from public.driver_profiles d where d.user_id = auth.uid()));

-- ===========================================================================
-- Match score: ten points, and what was missed
-- ===========================================================================
--
-- Only what the job needs and the driver stated: category 2, equipment 2,
-- experience 2, SAP and Hazmat 2, route 1, home state 1. A company that does
-- not take SAP drivers is a no, however well the rest fits.
create or replace function public.offer_fit(d public.driver_profiles, o public.carrier_offers) returns jsonb
language sql stable set search_path = public as $$
  with t (ok, pts, why) as (values
    (o.category = any(d.categories), 2,
       'Looking for: ' || (select p.label from public.price_table p where p.category = o.category)),
    (o.equipment = any(d.equipment), 2, 'Equipment: ' || o.equipment),
    (coalesce(d.exp_months, 0) >= o.min_exp_months, 2,
       'Needs ' || case when o.min_exp_months >= 12 then trim_scale(round(o.min_exp_months / 12.0, 1)) || '+ years' else o.min_exp_months || '+ months' end || ' of experience'),
    ((not d.sap_status or o.accepts_sap) and (not o.hazmat or 'Hazmat' = any(d.endorsements)), 2,
       case when d.sap_status and not o.accepts_sap then 'Does not take SAP drivers' else 'Needs Hazmat' end),
    (o.route = any(d.routes), 1, 'Route: ' || o.route),
    (o.states = '{}' or d.state = any(o.states), 1, 'Hires in ' || array_to_string(o.states, ', ')))
  select jsonb_build_object(
    'score', case when d.sap_status and not o.accepts_sap then least(3, sum(pts) filter (where ok)) else coalesce(sum(pts) filter (where ok), 0) end,
    'no', coalesce(jsonb_agg(why) filter (where not ok), '[]'))
  from t;
$$;

-- Every open offer, best fit first, as one driver sees them.
create or replace function public.offers_for_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(o) - 'carrier_id' || jsonb_build_object(
           'carrier_id', c.id, 'company', c.legal_name, 'dba', c.dba_name, 'usdot', c.usdot,
           'city', c.city, 'company_state', c.state, 'verified', c.status = 'verified',
           'category_label', (select p.label from public.price_table p where p.category = o.category),
           'fit', f.fit,
           'interested', exists (select 1 from public.offer_interest i where i.offer_id = o.id and i.driver_id = d.id))
         order by (f.fit->>'score')::int desc nulls last, o.created_at desc), '[]')
    from (select * from public.carrier_offers where is_open order by created_at desc limit 200) o
    join public.carriers c on c.id = o.carrier_id and not c.is_blocked
    left join public.driver_profiles d on d.user_id = auth.uid()
    left join lateral (select public.offer_fit(d, o) as fit where d.id is not null) f on true
   where public.my_role() = 'driver';
$$;

-- One of my offers against everyone on the board: { driver id: fit }.
create or replace function public.fit_for_offer(p_offer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(d.id, public.offer_fit(d, o)), '{}')
    from public.carrier_offers o
    join public.driver_profiles d on d.is_published and not d.is_paused and d.last_active_at > now() - interval '60 days'
   where o.id = p_offer and o.carrier_id = public.my_carrier_id();
$$;

create or replace function public.set_interest(p_offer uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_d public.driver_profiles; v_i uuid; r record;
begin
  select * into v_d from public.driver_profiles where user_id = auth.uid();
  if not found then raise exception 'save your profile first'; end if;
  if not p_on then delete from public.offer_interest where offer_id = p_offer and driver_id = v_d.id; return; end if;
  -- The company can only look at a driver who is on the board.
  if not v_d.is_published or v_d.is_paused then raise exception 'publish your profile first, so the company can see who is asking'; end if;
  select o.title, c.id as carrier_id, c.legal_name into r
    from public.carrier_offers o join public.carriers c on c.id = o.carrier_id
   where o.id = p_offer and o.is_open and not c.is_blocked;
  if not found then raise exception 'this offer has closed'; end if;

  insert into public.offer_interest (offer_id, driver_id) values (p_offer, v_d.id)
  on conflict do nothing returning id into v_i;
  if v_i is null then return; end if;
  perform public.notify_enqueue('offer_interest', u.user_id, public.alert_address(u.user_id), v_i,
      jsonb_build_object('offer', r.title, 'carrier', r.legal_name,
        'driver', concat_ws(', ', v_d.city, v_d.state), 'fit', (select public.offer_fit(v_d, o)->>'score' from public.carrier_offers o where o.id = p_offer)),
      interval '10 minutes', false)
    from public.carrier_users u where u.carrier_id = r.carrier_id and u.is_owner;
end $$;

-- A company as a driver reads it: one that is hiring, or that asked for them.
create or replace view public.company_cards with (security_invoker = false) as
select c.id as carrier_id, c.legal_name, c.dba_name, c.usdot, c.city, c.state,
       (c.status = 'verified') as verified,
       p.about, p.categories, p.equipment, p.routes, p.hiring_states, p.truck, p.truck_year,
       p.fleet_size, p.pay, p.home_time, p.benefits,
       (select count(*)::int from public.carrier_offers o where o.carrier_id = c.id and o.is_open) as open_offers
  from public.carriers c
  left join public.carrier_profiles p on p.carrier_id = c.id
 where not c.is_blocked and c.closed_at is null and coalesce(
       public.is_admin() or c.id = public.my_carrier_id()
       or (public.my_role() = 'driver' and (
            exists (select 1 from public.carrier_offers o where o.carrier_id = c.id and o.is_open)
         or exists (select 1 from public.cdl_requests r join public.driver_profiles d on d.id = r.driver_id
                     where r.carrier_id = c.id and d.user_id = auth.uid()))), false);

-- ===========================================================================
-- Where the drivers are, and who looked at a driver
-- ===========================================================================

create or replace function public.drivers_by_state() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(state, n), '{}') from (
    select upper(d.state) as state, count(*) as n from public.driver_profiles d
     where d.is_published and not d.is_paused and d.last_active_at > now() - interval '60 days'
       and d.state is not null and public.my_role() in ('carrier', 'admin')
     group by 1) s;
$$;

-- One row per company per day, however often it looks.
create table if not exists public.driver_views (
  driver_id  uuid not null references public.driver_profiles(id) on delete cascade,
  carrier_id uuid not null references public.carriers(id) on delete cascade,
  day        date not null default current_date,
  primary key (driver_id, carrier_id, day)
);
alter table public.driver_views enable row level security;

create or replace function public.note_view(p_driver uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.driver_views (driver_id, carrier_id)
  select d.id, public.my_carrier_id() from public.driver_profiles d
   where d.id = p_driver and d.is_published and public.my_carrier_id() is not null
  on conflict do nothing;
$$;

-- How many companies this week, and each of the seven days for the little chart.
create or replace function public.my_views() returns jsonb
language sql stable security definer set search_path = public as $$
  with v as (select w.carrier_id, w.day from public.driver_views w
               join public.driver_profiles d on d.id = w.driver_id
              where d.user_id = auth.uid() and w.day > current_date - 7)
  select jsonb_build_object('week', (select count(distinct carrier_id) from v),
    'days', (select jsonb_agg((select count(*) from v where v.day = g::date) order by g)
               from generate_series(current_date - 6, current_date, interval '1 day') g));
$$;

-- ===========================================================================
-- Hiring board: how it ended
-- ===========================================================================

-- Either answer means they spoke, so it also answers "did you contact them?".
-- "Not a fit" puts the driver back on the board straight away.
create or replace function public.set_outcome(p_unlock uuid, p_outcome text) returns void
language plpgsql security definer set search_path = public as $$
declare u record;
begin
  if p_outcome not in ('hired', 'passed') then raise exception 'hired or passed'; end if;
  update public.contact_unlocks x
     set outcome = p_outcome,
         hired_at = case when p_outcome = 'hired' then coalesce(x.hired_at, now()) end,
         contact_confirmed_at = coalesce(x.contact_confirmed_at, now()),
         lock_expires_at = case when p_outcome = 'hired' and x.released_at is null then now() + interval '5 days' else x.lock_expires_at end,
         released_at = case when p_outcome = 'passed' then coalesce(x.released_at, now()) else x.released_at end,
         status = case when p_outcome = 'passed' or x.released_at is not null then 'released' else 'confirmed' end::unlock_status
   where x.id = p_unlock and x.carrier_id = public.my_carrier_id()
  returning x.id, x.driver_id, x.carrier_id into u;
  if not found then raise exception 'unlock not found'; end if;
  perform public.audit('outcome_' || p_outcome, 'unlock', p_unlock, '{}'::jsonb);
  if p_outcome = 'hired' then
    perform public.notify_enqueue('marked_hired', d.user_id, public.alert_address(d.user_id), p_unlock,
        jsonb_build_object('driver_name', d.first_name, 'carrier', c.legal_name), interval '0 minutes', false)
      from public.driver_profiles d, public.carriers c where d.id = u.driver_id and c.id = u.carrier_id;
  end if;
end $$;

-- ===========================================================================
-- Chat: one thread per paid contact
-- ===========================================================================

create table if not exists public.messages (
  id          uuid primary key default gen_random_uuid(),
  unlock_id   uuid not null references public.contact_unlocks(id) on delete cascade,
  from_driver boolean not null,
  sender      uuid references auth.users(id) on delete set null,
  body        text not null check (length(body) between 1 and 2000),
  created_at  timestamptz not null default clock_timestamp(),
  read_at     timestamptz
);
create index if not exists messages_thread_idx on public.messages (unlock_id, created_at desc);
create index if not exists messages_unread_idx on public.messages (unlock_id, from_driver) where read_at is null;

-- Which side of a thread the caller is on. Null: neither.
create or replace function public.chat_side(p_unlock uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when d.user_id = auth.uid() then 'driver'
              when u.carrier_id = public.my_carrier_id() then 'carrier' end
    from public.contact_unlocks u join public.driver_profiles d on d.id = u.driver_id
   where u.id = p_unlock;
$$;

alter table public.messages enable row level security;
drop policy if exists messages_mine on public.messages;
create policy messages_mine on public.messages for select to authenticated
  using (public.chat_side(unlock_id) is not null);

create or replace function public.my_chats() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.at desc), '[]') from (
    select u.id, u.driver_id, u.carrier_id, u.chat_closed_at is not null as closed,
           case when d.user_id = auth.uid() then c.legal_name else coalesce(d.full_name, 'Driver') end as name,
           case when d.user_id = auth.uid() then concat_ws(', ', c.city, c.state) else concat_ws(', ', d.city, d.state) end as place,
           l.body as last, coalesce(l.created_at, u.unlocked_at) as at,
           l.from_driver = (d.user_id = auth.uid()) as mine,
           (select count(*)::int from public.messages m
             where m.unlock_id = u.id and m.read_at is null and m.from_driver <> (d.user_id = auth.uid())) as unread
      from public.contact_unlocks u
      join public.driver_profiles d on d.id = u.driver_id
      join public.carriers c on c.id = u.carrier_id
      left join lateral (select m.* from public.messages m where m.unlock_id = u.id order by m.created_at desc limit 1) l on true
     -- Nobody is left to read it once the other side has deleted their account.
     where (d.user_id = auth.uid() and c.closed_at is null)
        or (u.carrier_id = public.my_carrier_id() and d.user_id is not null)) t;
$$;

create or replace function public.send_message(p_unlock uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_side text := public.chat_side(p_unlock); v_body text := btrim(p_body); u record; v_id uuid; v_first boolean;
begin
  if v_side is null then raise exception 'chat opens after a contact is unlocked'; end if;
  if v_body is null or v_body = '' then raise exception 'write a message first'; end if;
  if length(v_body) > 2000 then raise exception 'that message is too long'; end if;
  select x.*, c.is_blocked, c.closed_at, c.legal_name, d.first_name, d.last_name, d.user_id as driver_user into u
    from public.contact_unlocks x join public.carriers c on c.id = x.carrier_id
    join public.driver_profiles d on d.id = x.driver_id where x.id = p_unlock;
  if u.is_blocked and v_side = 'carrier' then raise exception 'this account is blocked'; end if;
  if u.closed_at is not null or u.driver_user is null then raise exception 'they have deleted their account'; end if;
  if u.chat_closed_at is not null then raise exception 'the driver has closed this chat'; end if;
  if (select count(*) from public.messages m where m.sender = auth.uid() and m.created_at > now() - interval '10 minutes') >= 40 then
    raise exception 'too many messages, wait a few minutes';
  end if;

  -- One alert until it is read, not one per message.
  v_first := not exists (select 1 from public.messages m
    where m.unlock_id = p_unlock and m.from_driver = (v_side = 'driver') and m.read_at is null);
  insert into public.messages (unlock_id, from_driver, sender, body)
  values (p_unlock, v_side = 'driver', auth.uid(), v_body) returning id into v_id;
  if not v_first then return v_id; end if;

  if v_side = 'carrier' then
    perform public.notify_enqueue('chat_message', u.driver_user, public.alert_address(u.driver_user), v_id,
      jsonb_build_object('from', u.legal_name, 'to', 'driver'), interval '10 minutes', true);
  else
    perform public.notify_enqueue('chat_message', cu.user_id, public.alert_address(cu.user_id), v_id,
      jsonb_build_object('from', concat_ws(' ', u.first_name, left(u.last_name, 1) || '.'), 'to', 'carrier'), interval '10 minutes', false)
      from public.carrier_users cu where cu.carrier_id = u.carrier_id and cu.is_owner;
  end if;
  return v_id;
end $$;

create or replace function public.mark_read(p_unlock uuid) returns void
language sql security definer set search_path = public as $$
  update public.messages m set read_at = now()
   where m.unlock_id = p_unlock and m.read_at is null
     and m.from_driver = (public.chat_side(p_unlock) = 'carrier');
$$;

-- The driver's to close, and to open again.
create or replace function public.close_chat(p_unlock uuid, p_closed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.chat_side(p_unlock) is distinct from 'driver' then raise exception 'only the driver can close a chat'; end if;
  update public.contact_unlocks set chat_closed_at = case when p_closed then now() end where id = p_unlock;
end $$;

-- ===========================================================================
-- Saved searches
-- ===========================================================================

create table if not exists public.saved_searches (
  id           uuid primary key default gen_random_uuid(),
  carrier_id   uuid not null references public.carriers(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  name         text not null check (length(name) between 1 and 120),
  filters      jsonb not null default '{}',
  created_at   timestamptz not null default now(),
  seen_at      timestamptz not null default now(),   -- drivers published after this are new
  alerted_at   timestamptz
);
alter table public.saved_searches enable row level security;
drop policy if exists saved_searches_own on public.saved_searches;
create policy saved_searches_own on public.saved_searches for select to authenticated using (user_id = auth.uid());

create or replace function public.save_search(p_name text, p_filters jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if public.my_carrier_id() is null then raise exception 'not a carrier'; end if;
  if (select count(*) from public.saved_searches where user_id = auth.uid()) >= 5 then
    raise exception 'five saved searches at most: remove one first';
  end if;
  insert into public.saved_searches (carrier_id, user_id, name, filters)
  values (public.my_carrier_id(), auth.uid(), left(btrim(p_name), 120), (
    select coalesce(jsonb_object_agg(key, left(value, 40)), '{}') from jsonb_each_text(coalesce(p_filters, '{}'))
     where key in ('category', 'state', 'exp', 'equipment', 'route', 'sap') and value <> ''))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.drop_search(p_id uuid) returns void
language sql security definer set search_path = public as $$
  delete from public.saved_searches where id = p_id and user_id = auth.uid();
$$;

create or replace function public.search_matches(d public.driver_profiles, f jsonb) returns boolean
language sql immutable set search_path = public as $$
  select (f->>'category' is null or f->>'category' = any(d.categories))
     and (f->>'state' is null or f->>'state' = d.state)
     and (f->>'exp' is null or d.years_exp >= (f->>'exp')::numeric)
     and (f->>'equipment' is null or f->>'equipment' = any(d.equipment))
     and (f->>'route' is null or f->>'route' = any(d.routes))
     and (f->>'sap' is null or d.sap_status);
$$;

-- Called by the five-minute timer. One email a day per search at most.
create or replace function public.queue_search_alerts() returns int
language plpgsql security definer set search_path = public as $$
declare s record; v_n int; v_who jsonb; n int := 0;
begin
  for s in select x.* from public.saved_searches x join public.carriers c on c.id = x.carrier_id and not c.is_blocked
            where coalesce(x.alerted_at < now() - interval '20 hours', true)
            for update of x skip locked
  loop
    select count(*), jsonb_agg(m.line) filter (where m.k <= 3) into v_n, v_who from (
      select row_number() over (order by d.published_at desc) as k,
             concat_ws(' · ', p.label, concat_ws(', ', d.city, d.state), trim_scale(d.years_exp) || ' yr') as line
        from public.driver_profiles d left join public.price_table p on p.category = d.category
       where d.is_published and not d.is_paused and d.published_at > s.seen_at
         and public.search_matches(d, s.filters)) m;
    if v_n = 0 then continue; end if;
    perform public.notify_enqueue('search_hit', s.user_id, public.alert_address(s.user_id), null,
      jsonb_build_object('search', s.name, 'count', v_n, 'who', v_who), interval '0 minutes', false);
    update public.saved_searches set seen_at = now(), alerted_at = now() where id = s.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ===========================================================================
-- Phone notifications
-- ===========================================================================

create or replace function public.save_push(p_endpoint text, p_key text, p_auth text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  -- The site posts to this address, so only the browsers' own push services.
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/'
     or length(p_endpoint) > 1000 or length(p_key) > 120 or length(p_auth) > 60 then
    raise exception 'this browser cannot receive notifications';
  end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_key, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
  -- Ten devices; the oldest makes room.
  delete from public.push_subscriptions where user_id = auth.uid() and endpoint not in (
    select endpoint from public.push_subscriptions where user_id = auth.uid() order by created_at desc limit 10);
end $$;

create or replace function public.drop_push(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- service_role only from here on.
create or replace function public.claim_pushes(p_limit int default 10)
returns table (kind text, payload jsonb, endpoint text, p256dh text, auth text)
language plpgsql security definer set search_path = public as $$
begin
  delete from public.push_outbox where created_at < now() - interval '7 days';
  return query
  with due as (
    update public.push_outbox o set claimed_at = now()
     where o.id in (select x.id from public.push_outbox x
                     where x.claimed_at is null and x.send_after <= now() and x.created_at > now() - interval '1 day'
                     order by x.send_after limit greatest(1, least(coalesce(p_limit, 10), 20)) for update skip locked)
    returning o.kind, o.payload, o.user_id)
  select d.kind, d.payload, s.endpoint, s.p256dh, s.auth
    from due d join public.push_subscriptions s on s.user_id = d.user_id;
end $$;

create or replace function public.forget_push(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = p_endpoint;
$$;

-- The site makes its own signing keys the first time and keeps them here.
create or replace function public.push_keys(p_new jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_new is not null then
    insert into public.app_secrets (key, value) values ('push_keys', p_new::text) on conflict (key) do nothing;
  end if;
  return (select value::jsonb from public.app_secrets where key = 'push_keys');
end $$;

-- ===========================================================================
-- Delete my account
-- ===========================================================================
--
-- Everything personal goes at once. What stays is what somebody else paid for or
-- agreed to: that a company bought a contact, that a driver gave consent, what
-- was paid. Those rows are kept with the person taken out of them. With no such
-- history nothing is kept at all.
create or replace function public.delete_my_account(p_lose_credits boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_signed bigint;
  v_driver uuid;
  v_c      public.carriers;
  v_heir   uuid;
begin
  if v_uid is null then raise exception 'sign in first'; end if;
  if public.is_admin() then raise exception 'an operator account cannot be deleted here'; end if;

  -- An unlocked phone is not enough: the password was typed in the last ten minutes.
  select max((a->>'timestamp')::bigint) into v_signed
    from jsonb_array_elements(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->'amr', '[]')) a;
  if coalesce(v_signed, 0) < extract(epoch from now()) - 600 then raise exception 'enter your password first'; end if;

  select email into v_email from auth.users where id = v_uid;

  select id into v_driver from public.driver_profiles where user_id = v_uid for update;
  if v_driver is not null then
    delete from public.driver_cdl     where driver_id = v_driver;
    delete from public.offer_interest where driver_id = v_driver;
    delete from public.driver_views   where driver_id = v_driver;
    if exists (select 1 from public.contact_unlocks where driver_id = v_driver)
       or exists (select 1 from public.cdl_requests where driver_id = v_driver) then
      update public.disputes set status = 'resolved', resolution = 'The driver deleted their account.', resolved_at = now()
       where raised_by = v_uid and status = 'open';
      update public.cdl_requests set status = 'declined', decided_at = now() where driver_id = v_driver and status = 'pending';
      update public.cdl_requests set status = 'revoked',  revoked_at = now() where driver_id = v_driver and status = 'approved';
      update public.cdl_requests set consent_ip = null where driver_id = v_driver;
      update public.driver_profiles
         set user_id = null, first_name = null, last_name = null, full_name = null, phone = null, email = null,
             city = null, state = null, exp_months = null, years_exp = null, equipment = '{}', routes = '{}',
             endorsements = '{}', categories = '{}', category = null, sap_status = false, desired_pay = null,
             availability = null, available_from = null, is_published = false, is_paused = false
       where id = v_driver;
    else
      delete from public.driver_profiles where id = v_driver;
    end if;
  end if;

  select c.* into v_c from public.carrier_users cu join public.carriers c on c.id = cu.carrier_id
   where cu.user_id = v_uid limit 1 for update of c;
  if v_c.id is not null then
    select cu.user_id into v_heir from public.carrier_users cu
     where cu.carrier_id = v_c.id and cu.user_id <> v_uid order by cu.is_owner desc, cu.created_at limit 1;
    if v_heir is not null then      -- a colleague carries the company on
      update public.carrier_users set is_owner = true where carrier_id = v_c.id and user_id = v_heir;
      v_c.id := null;
    end if;
  end if;
  if v_c.id is not null then
    if v_c.credits > 0 and not coalesce(p_lose_credits, false) then
      raise exception 'you still have % credits: say that you give them up', v_c.credits;
    end if;
    delete from public.carrier_profiles      where carrier_id = v_c.id;
    delete from public.carrier_offers        where carrier_id = v_c.id;
    delete from public.saved_searches        where carrier_id = v_c.id;
    delete from public.carrier_verifications where carrier_id = v_c.id;
    update public.support_tickets set status = 'resolved', handled_at = now(),
           message = coalesce(message, '') || E'\n\n--- the company deleted its account ---'
     where carrier_id = v_c.id and status = 'open';
    if v_c.is_blocked or exists (select 1 from public.credit_ledger where carrier_id = v_c.id)
       or exists (select 1 from public.contact_unlocks where carrier_id = v_c.id)
       or exists (select 1 from public.cdl_requests where carrier_id = v_c.id) then
      update public.disputes set status = 'resolved', resolution = 'The company deleted its account.', resolved_at = now()
       where raised_by = v_uid and status = 'open';
      update public.cdl_requests set status = 'expired', expires_at = now()
       where carrier_id = v_c.id and status in ('pending', 'approved');
      if v_c.credits > 0 then
        insert into public.credit_ledger (carrier_id, delta, balance_after, reason)
        values (v_c.id, -v_c.credits, 0, 'account_closed');
      end if;
      update public.carriers
         set credits = 0, contact_name = null, contact_email = null, contact_phone = null, closed_at = now()
       where id = v_c.id;
    else
      delete from public.carriers where id = v_c.id;
    end if;
  end if;

  -- Conversations, on both sides, and the driver goes back on the board.
  delete from public.notifications n using public.messages m, public.contact_unlocks u
   where n.kind = 'chat_message' and n.ref_id = m.id and m.unlock_id = u.id
     and (u.driver_id = v_driver or u.carrier_id = v_c.id);
  delete from public.messages m using public.contact_unlocks u
   where m.unlock_id = u.id and (u.driver_id = v_driver or u.carrier_id = v_c.id);
  update public.contact_unlocks
     set released_at = coalesce(released_at, now()), status = 'released'
   where driver_id = v_driver or carrier_id = v_c.id;

  update public.support_tickets
     set email = null, name = null, phone = null, handled_at = coalesce(handled_at, now()),
         status = case when status = 'open' then 'resolved' else status end
   where lower(email) = lower(v_email);
  update public.disputes set raised_by = null where raised_by = v_uid;
  perform public.audit('account_deleted', case when v_driver is not null then 'driver' else 'carrier' end,
                       coalesce(v_driver, v_c.id), '{}'::jsonb);
  delete from auth.users where id = v_uid;      -- the rest goes with it
end $$;

-- ===========================================================================
-- Who may call what
-- ===========================================================================

revoke all on public.driver_views, public.company_cards, public.carrier_profiles, public.carrier_offers,
              public.offer_interest, public.saved_searches, public.messages from anon, authenticated;
grant select on public.company_cards, public.carrier_profiles, public.carrier_offers,
                public.offer_interest, public.saved_searches, public.messages to authenticated;

revoke execute on function
  public.check_company_text(text[]), public.carrier_profile_rules(), public.carrier_offer_rules(),
  public.offer_fit(public.driver_profiles, public.carrier_offers), public.offers_for_me(), public.fit_for_offer(uuid),
  public.set_interest(uuid, boolean), public.drivers_by_state(), public.note_view(uuid), public.my_views(),
  public.set_outcome(uuid, text), public.chat_side(uuid), public.my_chats(), public.send_message(uuid, text),
  public.mark_read(uuid), public.close_chat(uuid, boolean), public.save_search(text, jsonb), public.drop_search(uuid),
  public.search_matches(public.driver_profiles, jsonb), public.queue_search_alerts(),
  public.save_push(text, text, text), public.drop_push(text), public.claim_pushes(int), public.forget_push(text),
  public.push_keys(jsonb), public.delete_my_account(boolean)
from public, anon, authenticated;
grant execute on function
  public.offers_for_me(), public.fit_for_offer(uuid), public.set_interest(uuid, boolean), public.drivers_by_state(),
  public.note_view(uuid), public.my_views(), public.set_outcome(uuid, text), public.chat_side(uuid), public.my_chats(),
  public.send_message(uuid, text), public.mark_read(uuid), public.close_chat(uuid, boolean),
  public.save_search(text, jsonb), public.drop_search(uuid), public.save_push(text, text, text), public.drop_push(text),
  public.delete_my_account(boolean)
to authenticated;
grant execute on function public.queue_search_alerts(), public.claim_pushes(int), public.forget_push(text), public.push_keys(jsonb) to service_role;
