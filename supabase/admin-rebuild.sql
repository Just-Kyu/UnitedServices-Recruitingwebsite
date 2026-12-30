-- United Services — admin portal
--
-- Run AFTER marketplace-schema.sql (it needs is_admin()). Safe to re-run.
--
-- ===========================================================================
-- PART 1 — close the hole in admin-schema.sql
-- ===========================================================================
--
-- The old policies read:
--
--   create policy driver_leads_admin_all on public.driver_leads
--     for all to authenticated using (true) with check (true);
--
-- "authenticated" is not "the admin". It is every signed-in user. That was
-- survivable while the only account was the operator's, but Supabase accepts
-- self-signup with the public anon key by default, and the marketplace now
-- hands out driver and carrier accounts deliberately. So as written, anyone
-- who registers can read every inbound application -- real names, phone
-- numbers and email addresses -- and delete the job board.
--
-- Same mistake, same fix as cdl_key(): name the role that is actually meant.

alter table public.carriers add column if not exists block_reason text;

drop policy if exists offers_admin_all        on public.offers;
drop policy if exists drivers_admin_all       on public.drivers;
drop policy if exists driver_leads_admin_all  on public.driver_leads;
drop policy if exists company_leads_admin_all on public.company_leads;

create policy offers_admin_all on public.offers
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy drivers_admin_all on public.drivers
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy driver_leads_admin_all on public.driver_leads
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy company_leads_admin_all on public.company_leads
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- A driver or carrier signing in must not be handed the table grants either.
-- RLS already stops them, but a grant is a second thing to get wrong.
revoke all on public.driver_leads, public.company_leads from authenticated;
grant select, update, delete on public.driver_leads, public.company_leads to authenticated;

do $$
begin
  if not exists (select 1 from public.profiles where role = 'admin') then
    raise warning 'No admin exists yet. Offers, drivers and leads are now admin-only, so set your role before signing in: update public.profiles set role = ''admin'' where id = (select id from auth.users where email = ''you@example.com'');';
  end if;
end $$;

-- ===========================================================================
-- PART 2 — what the operator actually does each day
-- ===========================================================================

-- One round trip for the dashboard. Every number here is a queue with work in
-- it, not a vanity metric: the portal opens on what is waiting.
create or replace function public.admin_overview()
returns table (
  verify_waiting int, tickets_open int, disputes_open int,
  carriers_total int, carriers_verified int, carriers_blocked int,
  drivers_total int, drivers_active_7d int,
  credits_outstanding int, revenue_cents_30d int, unlocks_30d int,
  offers_live int, leads_new int, flagged_tags int
)
language sql stable security definer set search_path = public as $$
  select
    (select count(*) from public.carriers where status <> 'verified' and not is_blocked and closed_at is null)::int,
    (select count(*) from public.support_tickets where status = 'open')::int,
    (select count(*) from public.disputes where status = 'open')::int,
    (select count(*) from public.carriers where closed_at is null)::int,
    (select count(*) from public.carriers where status = 'verified' and closed_at is null)::int,
    (select count(*) from public.carriers where is_blocked)::int,
    (select count(*) from public.driver_profiles where user_id is not null)::int,
    (select count(*) from public.driver_profiles where user_id is not null and last_active_at > now() - interval '7 days')::int,
    (select coalesce(sum(credits), 0) from public.carriers)::int,
    (select coalesce(sum(cp.price_cents), 0)
       from public.credit_ledger l
       join public.credit_packs cp on cp.id = l.pack_id
      where l.reason = 'pack_purchase'
        and l.created_at > now() - interval '30 days')::int,
    (select count(*) from public.contact_unlocks where unlocked_at > now() - interval '30 days')::int,
    (select count(*) from public.offers where is_published)::int,
    (select count(*) from public.driver_leads)::int
      + (select count(*) from public.company_leads)::int,
    -- Offers still carrying tags that cannot lawfully screen applicants.
    (select count(*) from public.offers
      where exists (
        select 1 from unnest(coalesce(tags, '{}')) t
         where t ~* '(^|[^a-z])(men|women|male|female)([^a-z]|$)'
            or t ~* 'age\s*[:：]?\s*[0-9]'
            or t ~* '(^|[^a-z])(young|older)([^a-z]|$)'
      ))::int
  where public.is_admin();
$$;

-- Carriers waiting on verification, newest first, with whatever they told
-- support and the SAFER phone number to call.
create or replace function public.admin_verify_queue()
returns table (
  carrier_id uuid, usdot bigint, legal_name text, dba_name text,
  contact_name text, contact_email text, contact_phone text,
  city text, state text, status text, created_at timestamptz,
  census_email text, census_phone text, asked_for_help boolean,
  code_sent_to text, code_attempts int, code_expires_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select c.id, c.usdot, c.legal_name, c.dba_name,
         c.contact_name, c.contact_email, c.contact_phone,
         c.city, c.state, c.status::text, c.created_at,
         f.email, f.phone,
         exists (select 1 from public.support_tickets t
                  where t.usdot = c.usdot and t.kind = 'verify_help' and t.status = 'open'),
         v.sent_to_masked, v.attempts, v.expires_at
    from public.carriers c
    left join public.fmcsa_census f on f.usdot = c.usdot
    left join lateral (
      select sent_to_masked, attempts, expires_at
        from public.carrier_verifications
       where carrier_id = c.id order by created_at desc limit 1
    ) v on true
   where public.is_admin() and c.status <> 'verified' and not c.is_blocked and c.closed_at is null
   order by exists (select 1 from public.support_tickets t
                     where t.usdot = c.usdot and t.kind = 'verify_help' and t.status = 'open') desc,
            c.created_at desc;
$$;

-- The manual path: the operator rang the number SAFER lists, satisfied
-- themselves the company is real and did register here, and says so. The note
-- is required -- "who did you speak to" is the whole evidence trail.
create or replace function public.admin_mark_verified(p_carrier uuid, p_note text)
returns table (usdot bigint, legal_name text, status text)
language plpgsql security definer set search_path = public as $$
declare v record;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if coalesce(btrim(p_note), '') = '' then
    raise exception 'a note is required -- record who you spoke to and on which number';
  end if;

  update public.carriers
     set status = 'verified', verified_at = now(),
         verified_method = 'phone', verified_by = auth.uid(),
         review_notes = btrim(p_note)
   where id = p_carrier
   returning * into v;
  if not found then raise exception 'carrier not found'; end if;

  update public.support_tickets t
     set status = 'resolved', handled_at = now(), handled_by = auth.uid()
   where t.usdot = v.usdot and t.kind = 'verify_help' and t.status = 'open';

  perform public.audit('carrier_verified_manually', 'carrier', p_carrier,
    jsonb_build_object('usdot', v.usdot, 'note', btrim(p_note)));

  -- The response they were promised.
  perform public.notify_enqueue('carrier_verified', cu.user_id, public.alert_address(cu.user_id), p_carrier,
                                jsonb_build_object('carrier', v.legal_name))
     from public.carrier_users cu where cu.carrier_id = p_carrier and cu.is_owner;

  return query select v.usdot, v.legal_name, v.status::text;
end $$;

-- Dropped first: Postgres will not change what an existing function returns.
drop function if exists public.admin_tickets(text);
create or replace function public.admin_tickets(p_status text default 'open')
returns table (
  id uuid, kind text, usdot bigint, email text, name text, phone text,
  message text, status text, created_at timestamptz, handled_at timestamptz,
  carrier_name text, census_name text, census_phone text,
  pack_credits int, amount_cents int
)
language sql stable security definer set search_path = public as $$
  select t.id, t.kind, t.usdot, t.email, t.name, t.phone,
         t.message, t.status, t.created_at, t.handled_at,
         c.legal_name, f.legal_name, f.phone,
         p.credits, t.amount_cents
    from public.support_tickets t
    left join public.credit_packs p on p.id = t.pack_id
    left join public.carriers c on c.usdot = t.usdot and c.closed_at is null
    left join public.fmcsa_census f on f.usdot = t.usdot
   where public.is_admin() and (p_status is null or t.status = p_status)
   order by t.created_at desc
   limit 200;
$$;

create or replace function public.admin_resolve_ticket(p_ticket uuid, p_note text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  update public.support_tickets
     set status = 'resolved', handled_at = now(), handled_by = auth.uid(),
         message = coalesce(message, '') ||
                   case when coalesce(btrim(p_note), '') = '' then ''
                        else E'\n\n--- resolved ---\n' || btrim(p_note) end
   where id = p_ticket and status = 'open';
  if not found then raise exception 'ticket not found or already resolved'; end if;
  perform public.audit('ticket_resolved', 'ticket', p_ticket,
    jsonb_build_object('note', btrim(coalesce(p_note, ''))));
  return true;
end $$;

-- The money for a credit order has arrived. Goes through the same function as
-- a card payment, so revenue, the starter cap and the history all stay right.
create or replace function public.admin_confirm_payment(p_ticket uuid, p_note text)
returns table (credited int, balance int, legal_name text)
language plpgsql security definer set search_path = public as $$
declare v_t record; v_g record;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if coalesce(btrim(p_note), '') = '' then
    raise exception 'say how they paid, with the payment reference';
  end if;

  select * into v_t from public.support_tickets
   where id = p_ticket and kind = 'credit_order' and status = 'open' for update;
  if not found then raise exception 'order not found, already handled, or replaced by a newer one'; end if;

  select * into v_g from public.grant_pack_credits(
    v_t.carrier_id, v_t.pack_id, 'manual:' || v_t.id, v_t.amount_cents);

  update public.support_tickets
     set status = 'resolved', handled_at = now(), handled_by = auth.uid(),
         message = message || E'\n\n--- paid ---\n' || btrim(p_note)
   where id = p_ticket;
  perform public.audit('payment_confirmed', 'carrier', v_t.carrier_id,
    jsonb_build_object('ticket', p_ticket, 'paid_cents', v_t.amount_cents, 'note', btrim(p_note)));

  return query select v_g.credited, v_g.balance, c.legal_name
                 from public.carriers c where c.id = v_t.carrier_id;
end $$;

-- Disputes carry what was paid, so the operator decides with the number in
-- front of them rather than looking it up.
drop function if exists public.admin_disputes(text);   -- it returns one more column than it used to
create or replace function public.admin_disputes(p_status text default 'open')
returns table (
  id uuid, status text, reason text, detail text, created_at timestamptz,
  resolution text, credits_refunded int,
  carrier_id uuid, carrier_name text, usdot bigint, carrier_credits int,
  driver_label text, paid_credits int, unlocked_at timestamptz,
  by_driver boolean, carrier_phone text
)
language sql stable security definer set search_path = public as $$
  select d.id, d.status, d.reason, d.detail, d.created_at,
         d.resolution, d.credits_refunded,
         c.id, c.legal_name, c.usdot, c.credits,
         coalesce(dp.full_name, left(dp.id::text, 8)),
         u.credits_spent, u.unlocked_at,
         d.reason = 'nobody_called',
         coalesce(c.contact_phone, (select f.phone from public.fmcsa_census f where f.usdot = c.usdot))
    from public.disputes d
    join public.contact_unlocks u  on u.id = d.unlock_id
    join public.carriers c         on c.id = u.carrier_id
    left join public.driver_profiles dp on dp.id = u.driver_id
   where public.is_admin() and (p_status is null or d.status = p_status)
   order by d.created_at desc
   limit 200;
$$;

-- Approving gives the credits back; rejecting does not. Either way the
-- carrier keeps the contact details they already saw -- that cannot be
-- un-shown, and pretending otherwise would be theatre.
--
-- A driver's "nobody called me" is the other kind. No credits move: approving puts
-- the driver back on the board, rejecting leaves the hold as it is.
alter table public.contact_unlocks
  add column if not exists refunded_at timestamptz;

create or replace function public.admin_resolve_dispute(
  p_dispute uuid, p_approve boolean, p_note text
) returns table (refunded int, balance int)
language plpgsql security definer set search_path = public as $$
declare
  v_d   record;
  v_bal int;
  v_give int := 0;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'a note is required'; end if;

  select d.*, u.credits_spent, u.carrier_id, u.refunded_at into v_d
    from public.disputes d join public.contact_unlocks u on u.id = d.unlock_id
   where d.id = p_dispute and d.status = 'open'
     for update;
  if not found then raise exception 'dispute not found or already decided'; end if;
  if p_approve and v_d.refunded_at is not null and v_d.reason <> 'nobody_called' then
    raise exception 'this unlock was already refunded';
  end if;

  if p_approve and v_d.reason = 'nobody_called' then
    update public.contact_unlocks set released_at = coalesce(released_at, now()), status = 'released'
     where id = v_d.unlock_id;
  elsif p_approve then
    v_give := v_d.credits_spent;
    -- Marked on the unlock itself, because that is what the self-serve refund
    -- checks. Without it the carrier could claim the same credits a second time.
    update public.contact_unlocks
       set refunded_at = now(), released_at = coalesce(released_at, now()), status = 'released'
     where id = v_d.unlock_id;
    update public.carriers set credits = credits + v_give
     where id = v_d.carrier_id returning credits into v_bal;
    insert into public.credit_ledger
      (carrier_id, delta, balance_after, reason, unlock_id)
    values (v_d.carrier_id, v_give, v_bal, 'refund', v_d.unlock_id);
  end if;
  select credits into v_bal from public.carriers where id = v_d.carrier_id;

  update public.disputes
     set status = case when p_approve then 'resolved' else 'rejected' end,
         resolution = btrim(p_note), credits_refunded = v_give, resolved_at = now()
   where id = p_dispute;

  perform public.audit(
    case when p_approve then 'dispute_approved' else 'dispute_rejected' end,
    'dispute', p_dispute,
    jsonb_build_object('credits', v_give, 'note', btrim(p_note)));

  return query select v_give, v_bal;
end $$;

create or replace function public.admin_carriers(p_q text default null)
returns table (
  id uuid, usdot bigint, mc_number text, legal_name text, dba_name text,
  contact_name text, contact_email text, contact_phone text,
  city text, state text, status text, is_blocked boolean, block_reason text,
  credits int, created_at timestamptz, verified_at timestamptz, review_notes text, verified_method text,
  spent_credits int, unlocks int, starter_claims int
)
language sql stable security definer set search_path = public as $$
  select c.id, c.usdot, c.mc_number, c.legal_name, c.dba_name,
         c.contact_name, c.contact_email, c.contact_phone,
         c.city, c.state, case when c.closed_at is null then c.status::text else 'closed' end, c.is_blocked, c.block_reason,
         c.credits, c.created_at, c.verified_at, c.review_notes, c.verified_method,
         coalesce((select -sum(l.delta) from public.credit_ledger l
                    where l.carrier_id = c.id and l.delta < 0), 0)::int,
         (select count(*) from public.contact_unlocks u where u.carrier_id = c.id)::int,
         coalesce((select ic.claim_count from public.intro_claims ic
                    where ic.usdot = c.usdot), 0)::int
    from public.carriers c
   where public.is_admin()
     and (p_q is null or btrim(p_q) = ''
          or c.legal_name ilike '%' || btrim(p_q) || '%'
          or c.dba_name   ilike '%' || btrim(p_q) || '%'
          or c.contact_email ilike '%' || btrim(p_q) || '%'
          or c.usdot::text = btrim(p_q)
          or c.mc_number   = btrim(p_q))
   order by c.created_at desc
   limit 200;
$$;

create or replace function public.admin_set_blocked(
  p_carrier uuid, p_blocked boolean, p_reason text
) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_blocked and coalesce(btrim(p_reason), '') = '' then
    raise exception 'say why you are blocking this carrier';
  end if;
  update public.carriers
     set is_blocked = p_blocked,
         block_reason = case when p_blocked then btrim(p_reason) end
   where id = p_carrier;
  if not found then raise exception 'carrier not found'; end if;
  perform public.audit(case when p_blocked then 'carrier_blocked' else 'carrier_unblocked' end,
    'carrier', p_carrier, jsonb_build_object('reason', btrim(coalesce(p_reason, ''))));
  return true;
end $$;

-- Goodwill credits, and taking credits back. Goes through the ledger like
-- every other movement, so the balance always has a history behind it.
create or replace function public.admin_adjust_credits(
  p_carrier uuid, p_delta int, p_reason text
) returns table (balance int)
language plpgsql security definer set search_path = public as $$
declare v_bal int;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_delta = 0 then raise exception 'nothing to adjust'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'a reason is required'; end if;

  select credits into v_bal from public.carriers where id = p_carrier;
  if not found then raise exception 'carrier not found'; end if;
  if p_delta < 0 and v_bal + p_delta < 0 then
    raise exception 'that would take the balance below zero (they hold %)', v_bal;
  end if;

  update public.carriers set credits = credits + p_delta
   where id = p_carrier returning credits into v_bal;
  insert into public.credit_ledger (carrier_id, delta, balance_after, reason)
  values (p_carrier, p_delta, v_bal, 'admin_adjust');

  perform public.audit('credits_adjusted', 'carrier', p_carrier,
    jsonb_build_object('delta', p_delta, 'reason', btrim(p_reason)));
  return query select v_bal;
end $$;

-- Drivers, for support. Contact details are deliberately NOT returned: the
-- operator has no reason to browse them, and the whole product rests on them
-- being released only by the driver's own consent.
create or replace function public.admin_drivers(p_q text default null)
returns table (
  id uuid, created_at timestamptz, last_active_at timestamptz,
  category text, years_exp numeric, city text, state text, sap_status boolean,
  is_published boolean, is_paused boolean,
  has_cdl boolean, is_locked boolean, open_requests int, unlocks int
)
language sql stable security definer set search_path = public as $$
  select d.id, d.created_at, d.last_active_at,
         nullif(array_to_string(d.categories, ', '), ''),
         coalesce(round(d.exp_months / 12.0, 2), d.years_exp), d.city, d.state, d.sap_status,
         d.is_published, d.is_paused,
         exists (select 1 from public.driver_cdl k where k.driver_id = d.id),
         public.driver_is_locked(d.id),
         (select count(*) from public.cdl_requests r
           where r.driver_id = d.id and r.status = 'pending')::int,
         (select count(*) from public.contact_unlocks u where u.driver_id = d.id)::int
    from public.driver_profiles d
   where public.is_admin() and d.user_id is not null
     and (p_q is null or btrim(p_q) = ''
          or d.city  ilike '%' || btrim(p_q) || '%'
          or d.state ilike '%' || btrim(p_q) || '%'
          or d.id::text = btrim(p_q))
   order by d.last_active_at desc
   limit 200;
$$;

-- The jobs companies posted here, who said they are interested, and who was
-- hired. Drivers by city and number, as on the Drivers tab: never by name.
create or replace function public.admin_jobs() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.is_admin() then jsonb_build_object(
    'offers', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
      select o.id, o.title, o.is_open, o.created_at, o.pay, o.route, o.equipment, o.details,
             p.label as category, c.legal_name as company, c.usdot, c.status = 'verified' as verified,
             (select count(*)::int from public.cdl_requests r where r.offer_id = o.id) as asked,
             (select coalesce(jsonb_agg(jsonb_build_object('driver', left(d.id::text, 8), 'at', i.created_at,
                       'place', concat_ws(', ', d.city, d.state), 'fit', public.offer_fit(d, o)->>'score') order by i.created_at desc), '[]')
                from public.offer_interest i join public.driver_profiles d on d.id = i.driver_id
               where i.offer_id = o.id) as interested
        from public.carrier_offers o
        join public.carriers c on c.id = o.carrier_id
        left join public.price_table p on p.category = o.category
       order by o.created_at desc limit 200) x),
    'hires', (select coalesce(jsonb_agg(to_jsonb(h) order by h.hired_at desc), '[]') from (
      select u.id, u.hired_at, u.unlocked_at, u.credits_spent, c.legal_name as company, c.usdot,
             left(d.id::text, 8) as driver, nullif(concat_ws(', ', d.city, d.state), '') as place,
             p.label as category, u.driver_disputed_at is not null as disputed,
             (select o.title from public.cdl_requests r join public.carrier_offers o on o.id = r.offer_id
               where r.carrier_id = u.carrier_id and r.driver_id = u.driver_id
               order by r.requested_at desc limit 1) as offer
        from public.contact_unlocks u
        join public.carriers c on c.id = u.carrier_id
        join public.driver_profiles d on d.id = u.driver_id
        left join public.price_table p on p.category = u.category
       where u.outcome = 'hired'
       order by u.hired_at desc limit 200) h)) end;
$$;

create or replace function public.admin_audit(p_limit int default 100)
returns table (
  id bigint, at timestamptz, action text, target_type text, target_id uuid,
  actor uuid, actor_email text, detail jsonb
)
language sql stable security definer set search_path = public as $$
  select a.id, a.at, a.action, a.target_type, a.target_id,
         a.actor, u.email, a.detail
    from public.audit_log a
    left join auth.users u on u.id = a.actor
   where public.is_admin()
   order by a.at desc
   limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;

-- ===========================================================================
-- PART 3 — stop unlawful screening at entry
-- ===========================================================================
--
-- Live offers carried tags like "Men only" and "age: 25-60". Title VII and
-- the ADEA do not allow a job ad to screen on sex or age, and these rendered
-- publicly. The site stopped displaying them; this stops them being saved.
create or replace function public.reject_discriminatory_tags()
returns trigger language plpgsql set search_path = public as $$
declare t text;
begin
  -- Taking a bad ad down must always work; only a published one is checked.
  if not new.is_published then return new; end if;
  foreach t in array coalesce(new.tags, '{}') loop
    if t ~* '(^|[^a-z])(men|women|male|female)([^a-z]|$)'
       or t ~* 'age\s*[:：]?\s*[0-9]'
       or t ~* '(^|[^a-z])(young|older)([^a-z]|$)' then
      raise exception
        'Tag "%" screens on sex or age, which Title VII and the ADEA do not permit in a job ad. Describe the job instead (endorsements, experience, equipment).', t;
    end if;
  end loop;
  return new;
end $$;

drop trigger if exists offers_no_discriminatory_tags on public.offers;
create trigger offers_no_discriminatory_tags
  before insert or update on public.offers
  for each row execute function public.reject_discriminatory_tags();

-- ===========================================================================
grant execute on function
  public.admin_overview(), public.admin_verify_queue(),
  public.admin_mark_verified(uuid, text), public.admin_tickets(text),
  public.admin_resolve_ticket(uuid, text), public.admin_confirm_payment(uuid, text),
  public.admin_disputes(text),
  public.admin_resolve_dispute(uuid, boolean, text),
  public.admin_carriers(text), public.admin_set_blocked(uuid, boolean, text),
  public.admin_adjust_credits(uuid, int, text), public.admin_drivers(text),
  public.admin_jobs(), public.admin_audit(int)
to authenticated;

-- Every one of these re-checks is_admin() internally, but anon has no reason
-- to reach them at all. Postgres grants EXECUTE to PUBLIC on each new
-- function and anon inherits PUBLIC, so this has to be said explicitly.
revoke execute on function
  public.admin_overview(), public.admin_verify_queue(),
  public.admin_mark_verified(uuid, text), public.admin_tickets(text),
  public.admin_resolve_ticket(uuid, text), public.admin_confirm_payment(uuid, text),
  public.admin_disputes(text),
  public.admin_resolve_dispute(uuid, boolean, text),
  public.admin_carriers(text), public.admin_set_blocked(uuid, boolean, text),
  public.admin_adjust_credits(uuid, int, text), public.admin_drivers(text),
  public.admin_jobs(), public.admin_audit(int), public.reject_discriminatory_tags()
from public, anon;

-- ===========================================================================
-- Who may write what: a short list, and nothing else
-- ===========================================================================
--
-- Supabase grants anon and authenticated every privilege on every new table
-- AND VIEW. Row-level security covers tables, but the views here run as their
-- owner and skip it, and Postgres lets you write through a simple view. So
-- any carrier could rewrite every driver through driver_search. Take it all
-- away, then give back what the pages use. This file runs last so nothing can add to it afterwards.
-- These two published every application, SAP answers and notes included, to
-- anyone with the public key. No page reads them.
drop view if exists public.published_offers;
drop view if exists public.published_drivers;

do $$
declare t text;
begin
  foreach t in array array[
    'driver_leads','company_leads','offers','drivers',
    'profiles','price_table','credit_packs','fmcsa_census','carriers','carrier_users',
    'carrier_verifications','driver_profiles','driver_cdl','cdl_requests','contact_unlocks',
    'credit_ledger','disputes','support_tickets','intro_claims','app_secrets','app_settings',
    'audit_log','notifications','account_settings','driver_search','my_cdl_requests',
    'carrier_profiles','carrier_offers','offer_interest','company_cards','driver_views','saved_searches',
    'messages','push_subscriptions','push_outbox']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on public.%I from anon', t);
      execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from authenticated', t);
    end if;
  end loop;
end $$;

grant select on public.offers, public.drivers, public.price_table, public.credit_packs to anon;

-- The public forms. Someone already signed in may use them too.
grant insert on public.driver_leads, public.company_leads to anon, authenticated;
drop policy if exists member_insert_driver_leads on public.driver_leads;
create policy member_insert_driver_leads on public.driver_leads
  for insert to authenticated with check (true);
drop policy if exists member_insert_company_leads on public.company_leads;
create policy member_insert_company_leads on public.company_leads
  for insert to authenticated with check (true);

-- Own rows, by the policies in marketplace-schema.sql.
grant insert         on public.profiles        to authenticated;
grant insert, update on public.driver_profiles to authenticated;
grant insert, update on public.carrier_profiles, public.carrier_offers to authenticated;

-- Operators, by is_admin() above.
grant insert, update, delete on public.offers, public.drivers              to authenticated;
grant update, delete         on public.driver_leads, public.company_leads to authenticated;
