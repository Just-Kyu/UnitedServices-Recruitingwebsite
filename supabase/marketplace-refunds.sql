-- United Services — the no-contact refund
--
-- Run AFTER marketplace-schema.sql and marketplace-notifications.sql.
-- Safe to re-run.
--
-- Why this exists
-- ---------------
-- A recruiter's $600 is contingent: the carrier pays after the driver has
-- worked two weeks. $60 here is not, so "ten times cheaper" was never the
-- whole comparison -- a carrier who pays and then cannot reach the driver has
-- bought nothing. This closes that gap without pretending to guarantee a hire.
--
-- The hard part
-- -------------
-- The carrier already has the phone number. Nothing we do can take it back,
-- so a refund on their unsupported word is free money for anyone willing to
-- lie. Three things keep that in check, in order of how much they cost us:
--
-- 1. Their own earlier answer. The exclusivity prompt asks "did you contact
--    this driver?". A carrier who said yes has told us they made contact, so
--    a later claim that they never did is not auto-approved -- it goes to a
--    human. Free, and it uses an answer they already gave.
--
-- 2. A waiting period. A claim on day one is not evidence of anything.
--
-- 3. Their own history. A carrier refunding most of what they buy is either
--    not telling the truth or is not being served by this product. Either
--    way a person should look, so self-serve stops and review starts.
--
-- Credits, not cash. The money stays in the system, there is no card refund
-- fee, and it is the balance they spend from anyway.

-- Knobs, as rows, so these change without a deploy -- same reasoning as
-- price_table.
create table if not exists public.app_settings (
  key   text primary key,
  value int  not null,
  note  text
);

insert into public.app_settings (key, value, note) values
  ('no_contact_wait_days',     7,
   'Days after an unlock before a carrier may claim the driver never responded.'),
  ('no_contact_deadline_days', 30,
   'Days after an unlock when the claim window closes.'),
  ('refund_review_pct',        40,
   'If this share of a carrier''s unlocks were refunded, further claims go to review.'),
  ('refund_review_min',        5,
   'Do not apply the ratio until the carrier has bought at least this many unlocks.')
on conflict (key) do nothing;

-- Supabase grants anon and authenticated full privileges on public-schema
-- tables by default, so "nobody granted it" protects nothing. Without these
-- two lines a carrier could set the waiting period to zero and the review
-- threshold to 100, and refund everything they ever bought.
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

create or replace function public.setting(p_key text, p_default int default 0)
returns int language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.app_settings where key = p_key), p_default);
$$;

alter table public.contact_unlocks
  add column if not exists refunded_at    timestamptz,
  add column if not exists refund_claimed_at timestamptz;

-- ===========================================================================
-- What the carrier sees before they claim
-- ===========================================================================

create or replace function public.refund_eligibility(p_unlock uuid)
returns table (
  can_claim boolean, needs_review boolean, reason text,
  credits int, claim_opens_at timestamptz, claim_closes_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_carrier uuid := public.my_carrier_id();
  v_u       record;
  v_wait    int := public.setting('no_contact_wait_days', 7);
  v_dead    int := public.setting('no_contact_deadline_days', 30);
  v_opens   timestamptz;
  v_closes  timestamptz;
  v_unlocks int;
  v_refunds int;
begin
  if v_carrier is null then raise exception 'not a carrier'; end if;

  select * into v_u from public.contact_unlocks
   where id = p_unlock and carrier_id = v_carrier;
  if not found then raise exception 'unlock not found'; end if;

  v_opens  := v_u.unlocked_at + (v_wait || ' days')::interval;
  v_closes := v_u.unlocked_at + (v_dead || ' days')::interval;

  if v_u.refunded_at is not null then
    return query select false, false, 'Already refunded.'::text,
                        v_u.credits_spent, v_opens, v_closes; return;
  end if;
  if exists (select 1 from public.disputes d
              where d.unlock_id = p_unlock and d.status = 'open'
                and d.reason <> 'nobody_called') then   -- that one is the driver's
    return query select false, true,
      ('Your claim is with support. Expect a response in 1-2 work days while we ' ||
       'review your request and check the case.')::text,
      v_u.credits_spent, v_opens, v_closes; return;
  end if;
  -- One decision per unlock. Without this a refused claim could simply be sent
  -- again, and again, until someone said yes.
  if exists (select 1 from public.disputes d
               join public.carrier_users cu
                 on cu.user_id = d.raised_by and cu.carrier_id = v_carrier
              where d.unlock_id = p_unlock and d.status <> 'open') then
    return query select false, false,
      'Support reviewed this claim and did not approve it.'::text,
      v_u.credits_spent, v_opens, v_closes; return;
  end if;
  if v_u.hired_at is not null then
    return query select false, false, 'You marked this driver as hired.'::text,
                        v_u.credits_spent, v_opens, v_closes; return;
  end if;
  if now() < v_opens then
    return query select false, false,
      'You can claim this back from ' || to_char(v_opens, 'Mon DD') ||
      ' if the driver has still not responded.', v_u.credits_spent, v_opens, v_closes; return;
  end if;
  if now() > v_closes then
    return query select false, false,
      'The claim window for this closed on ' || to_char(v_closes, 'Mon DD') || '.',
      v_u.credits_spent, v_opens, v_closes; return;
  end if;

  -- They told us they reached the driver. Still claimable, but a person reads
  -- it -- a voicemail with no callback is a real situation, and so is simply
  -- changing your story.
  if v_u.contact_confirmed_at is not null then
    return query select true, true,
      'You answered that you did contact this driver, so support will review this one.'::text,
      v_u.credits_spent, v_opens, v_closes; return;
  end if;

  select count(*) into v_unlocks from public.contact_unlocks where carrier_id = v_carrier;
  select count(*) into v_refunds from public.contact_unlocks
   where carrier_id = v_carrier and refunded_at is not null;

  if v_unlocks >= public.setting('refund_review_min', 5)
     and (v_refunds * 100) / greatest(v_unlocks, 1) >= public.setting('refund_review_pct', 40)
  then
    return query select true, true,
      'Most of your unlocks have been refunded, so support will review this one.'::text,
      v_u.credits_spent, v_opens, v_closes; return;
  end if;

  return query select true, false, null::text, v_u.credits_spent, v_opens, v_closes;
end $$;

-- ===========================================================================
-- The claim
-- ===========================================================================

create or replace function public.claim_no_contact_refund(p_unlock uuid, p_detail text)
returns table (refunded int, balance int, under_review boolean, message text)
language plpgsql security definer set search_path = public as $$
declare
  v_carrier uuid := public.my_carrier_id();
  v_e       record;
  v_u       record;
  v_bal     int;
  v_driver  record;
begin
  -- Hold the row before reading it, so two clicks (or two tabs) cannot both
  -- see an unrefunded unlock and both be paid.
  perform 1 from public.contact_unlocks
    where id = p_unlock and carrier_id = v_carrier for update;

  select * into v_e from public.refund_eligibility(p_unlock);
  if not v_e.can_claim then raise exception '%', v_e.reason; end if;
  if coalesce(btrim(p_detail), '') = '' then
    raise exception 'Say what you tried -- when you called, and on which number.';
  end if;

  select * into v_u from public.contact_unlocks where id = p_unlock;

  update public.contact_unlocks set refund_claimed_at = now() where id = p_unlock;

  if v_e.needs_review then
    insert into public.disputes (unlock_id, raised_by, reason, detail)
    values (p_unlock, auth.uid(), 'no_contact', btrim(p_detail));
    perform public.audit('no_contact_claim_review', 'unlock', p_unlock,
      jsonb_build_object('why', v_e.reason, 'detail', btrim(p_detail)));
    return query select 0, (select credits from public.carriers where id = v_carrier),
                        true,
                        ('Sent to support. Expect a response in 1-2 work days while we ' ||
                         'review your request and check the case.')::text;
    return;
  end if;

  update public.carriers set credits = credits + v_u.credits_spent
   where id = v_carrier returning credits into v_bal;

  insert into public.credit_ledger
    (carrier_id, delta, balance_after, reason, unlock_id)
  values (v_carrier, v_u.credits_spent, v_bal, 'no_contact_refund', p_unlock);

  update public.contact_unlocks
     set refunded_at = now(),
         released_at = coalesce(released_at, now()),
         status      = 'released'
   where id = p_unlock;

  -- The driver is told. A carrier has just said they could not reach them,
  -- which is worth knowing -- a wrong number on their profile would look
  -- exactly like this.
  select dp.user_id, coalesce(dp.email, au.email) as email, dp.full_name, dp.email_alerts
    into v_driver
    from public.driver_profiles dp
    left join auth.users au on au.id = dp.user_id
   where dp.id = v_u.driver_id;

  if v_driver.user_id is not null and coalesce(v_driver.email_alerts, true)
     and to_regprocedure('public.notify_enqueue(text,uuid,text,uuid,jsonb,interval,boolean)')
         is not null
  then
    perform public.notify_enqueue(
      'no_contact_refunded', v_driver.user_id, v_driver.email, p_unlock,
      jsonb_build_object(
        'driver_name', v_driver.full_name,
        'carrier', (select legal_name from public.carriers where id = v_carrier)),
      interval '0 minutes', false);
  end if;

  perform public.audit('no_contact_refunded', 'unlock', p_unlock,
    jsonb_build_object('credits', v_u.credits_spent, 'detail', btrim(p_detail)));

  return query select v_u.credits_spent, v_bal, false,
    ('Refunded ' || v_u.credits_spent || ' credits. You keep their details — ' ||
     'we cannot un-share those — but you have not paid for them.')::text;
end $$;

-- ===========================================================================
-- The operator's view of it
-- ===========================================================================

create or replace function public.admin_refund_stats()
returns table (
  carrier_id uuid, legal_name text, usdot bigint,
  unlocks int, refunds int, refund_pct int, credits_returned int
)
language sql stable security definer set search_path = public as $$
  select c.id, c.legal_name, c.usdot,
         count(u.id)::int,
         count(u.refunded_at)::int,
         ((count(u.refunded_at) * 100) / greatest(count(u.id), 1))::int,
         coalesce(sum(u.credits_spent) filter (where u.refunded_at is not null), 0)::int
    from public.carriers c
    join public.contact_unlocks u on u.carrier_id = c.id
   where public.is_admin()
   group by c.id, c.legal_name, c.usdot
  having count(u.refunded_at) > 0
   order by 6 desc, 5 desc
   limit 100;
$$;

grant execute on function
  public.refund_eligibility(uuid),
  public.claim_no_contact_refund(uuid, text)
to authenticated;

revoke execute on function
  public.refund_eligibility(uuid),
  public.claim_no_contact_refund(uuid, text),
  public.admin_refund_stats(),
  public.setting(text, int)
from public, anon;

grant execute on function public.admin_refund_stats() to authenticated;
revoke execute on function public.setting(text, int) from authenticated;
