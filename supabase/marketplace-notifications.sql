-- United Services — email alerts
--
-- Run AFTER marketplace-schema.sql. Safe to re-run.
--
-- Three decisions shape this file.
--
-- 1. An outbox, not a direct send. Rows are written by triggers inside the
--    same transaction as the event that caused them. If the transaction rolls
--    back the email goes with it, and nothing can send a notice about a
--    request that was never recorded. A Worker on a cron drains the table.
--
-- 2. "Only when they are not online" is checked when the mail is SENT, not
--    when it is queued. A driver who opens the portal two minutes after a
--    carrier asks has already seen the request; emailing them anyway is noise.
--    So the row waits a few minutes, and the drain drops it if the driver has
--    been active since the event.
--
-- 3. Relevance is re-checked at send time too. A request that was already
--    answered, or an exclusivity prompt the carrier already responded to,
--    is dropped rather than delivered late and wrong.

create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null,
  recipient   uuid references auth.users(id) on delete cascade,
  to_email    text not null,
  ref_id      uuid,                       -- cdl_requests.id | contact_unlocks.id
  payload     jsonb not null default '{}'::jsonb,
  send_after  timestamptz not null default now(),

  -- the rule above: drop this if the recipient has been active since `created_at`
  quiet_if_active boolean not null default false,

  status      text not null default 'queued',  -- queued|sending|sent|skipped|failed
  attempts    int  not null default 0,
  last_error  text,
  sent_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- One notification of each kind per thing, ever. A retrigger, a replayed
-- migration or a double-click cannot produce two emails.
create unique index if not exists notifications_once_idx
  on public.notifications (kind, ref_id) where ref_id is not null;
create index if not exists notifications_due_idx
  on public.notifications (status, send_after) where status = 'queued';

alter table public.notifications enable row level security;
-- No policy: nobody reaches this table with the anon key. The drain uses the
-- service key through SECURITY DEFINER functions below.
revoke all on public.notifications from anon, authenticated;

-- An off switch. An email system without one is a defect, even when every
-- message is transactional.
alter table public.driver_profiles
  add column if not exists email_alerts boolean not null default true;

-- ===========================================================================
-- Enqueueing
-- ===========================================================================

-- Returns whether a row was actually queued, so callers that count do not
-- report work they did not do.
create or replace function public.notify_enqueue(
  p_kind text, p_recipient uuid, p_email text, p_ref uuid,
  p_payload jsonb, p_delay interval default '0 minutes', p_quiet boolean default false
) returns boolean
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  insert into public.notifications
    (kind, recipient, to_email, ref_id, payload, send_after, quiet_if_active)
  values (p_kind, p_recipient, p_email, p_ref, coalesce(p_payload, '{}'::jsonb),
          now() + p_delay, p_quiet)
  on conflict do nothing;
  get diagnostics v = row_count;
  return v > 0;
end $$;

-- A carrier asked a driver for their CDL details.
create or replace function public.on_cdl_request() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_d record; v_c record;
begin
  select dp.user_id, dp.email, dp.full_name, dp.email_alerts, u.email as login_email
    into v_d
    from public.driver_profiles dp
    left join auth.users u on u.id = dp.user_id
   where dp.id = new.driver_id;
  if not found or not coalesce(v_d.email_alerts, true) then return new; end if;

  select legal_name, city, state, (status = 'verified') as verified
    into v_c from public.carriers where id = new.carrier_id;

  perform public.notify_enqueue(
    'cdl_requested', v_d.user_id, coalesce(v_d.email, v_d.login_email), new.id,
    jsonb_build_object(
      'driver_name', v_d.full_name,
      'carrier',     v_c.legal_name,
      'carrier_at',  nullif(concat_ws(', ', v_c.city, v_c.state), ''),
      'verified',    coalesce(v_c.verified, false)),
    -- Ten minutes. Long enough that someone already in the portal is not
    -- emailed about something they can see on screen.
    interval '10 minutes', true);
  return new;
end $$;

drop trigger if exists cdl_request_notify on public.cdl_requests;
create trigger cdl_request_notify after insert on public.cdl_requests
  for each row execute function public.on_cdl_request();

-- The driver answered. The carrier is the one waiting on this.
create or replace function public.on_cdl_decided() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_to text; v_uid uuid; v_name text;
begin
  if new.status = old.status or new.status not in ('approved', 'declined') then
    return new;
  end if;

  select cu.user_id, coalesce(u.email, c.contact_email), c.legal_name
    into v_uid, v_to, v_name
    from public.carriers c
    left join public.carrier_users cu on cu.carrier_id = c.id and cu.is_owner
    left join auth.users u on u.id = cu.user_id
   where c.id = new.carrier_id;
  if v_to is null then return new; end if;

  perform public.notify_enqueue(
    'cdl_' || new.status, v_uid, v_to, new.id,
    jsonb_build_object('carrier', v_name, 'status', new.status),
    interval '0 minutes', false);
  return new;
end $$;

drop trigger if exists cdl_decided_notify on public.cdl_requests;
create trigger cdl_decided_notify after update of status on public.cdl_requests
  for each row execute function public.on_cdl_decided();

-- A carrier paid to reveal a driver's contact details. Two emails follow.
create or replace function public.on_contact_unlocked() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_d record; v_c record; v_to text; v_uid uuid;
begin
  select dp.user_id, dp.email, dp.full_name, dp.email_alerts, u.email as login_email
    into v_d from public.driver_profiles dp
    left join auth.users u on u.id = dp.user_id
   where dp.id = new.driver_id;

  select c.legal_name, c.city, c.state, c.contact_phone, cu.user_id,
         coalesce(au.email, c.contact_email) as carrier_email
    into v_c from public.carriers c
    left join public.carrier_users cu on cu.carrier_id = c.id and cu.is_owner
    left join auth.users au on au.id = cu.user_id
   where c.id = new.carrier_id;

  -- The driver is told their details went out. This one always sends: it is
  -- about their own personal data, and it is how they know to expect a call.
  if v_d.user_id is not null then
    perform public.notify_enqueue(
      'contact_unlocked', v_d.user_id, coalesce(v_d.email, v_d.login_email), new.id,
      jsonb_build_object(
        'driver_name',  v_d.full_name,
        'carrier',      v_c.legal_name,
        'carrier_at',   nullif(concat_ws(', ', v_c.city, v_c.state), ''),
        'carrier_phone', v_c.contact_phone),
      interval '0 minutes', false);
  end if;

  -- The carrier is asked whether they made contact. Nothing else in the system
  -- asks this question, and the 48-hour auto-release depends on it being asked.
  if v_c.carrier_email is not null then
    perform public.notify_enqueue(
      'contact_prompt', v_c.user_id, v_c.carrier_email, new.id,
      jsonb_build_object('carrier', v_c.legal_name, 'due_at', new.prompt_due_at),
      interval '1 hour', false);
  end if;
  return new;
end $$;

drop trigger if exists contact_unlocked_notify on public.contact_unlocks;
create trigger contact_unlocked_notify after insert on public.contact_unlocks
  for each row execute function public.on_contact_unlocked();

-- ===========================================================================
-- Draining — service_role only
-- ===========================================================================

-- Is this still worth sending? Checked at send time, not enqueue time.
create or replace function public.notify_relevant(p_kind text, p_ref uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_ref is null then true
    -- Don't nag about a request the driver already answered or revoked.
    when p_kind = 'cdl_requested' then exists (
      select 1 from public.cdl_requests
       where id = p_ref and status = 'pending' and revoked_at is null
         and coalesce(expires_at, now() + interval '1 day') > now())
    -- Don't ask "did you contact them?" once they have answered, or once the
    -- driver has already been released.
    when p_kind in ('contact_prompt', 'contact_prompt_last') then exists (
      select 1 from public.contact_unlocks
       where id = p_ref and contact_confirmed_at is null and released_at is null)
    else true
  end;
$$;

-- Take up to p_limit due rows and mark them in flight. `skip locked` so two
-- overlapping drains never send the same mail twice.
create or replace function public.claim_notifications(p_limit int default 25)
returns table (id uuid, kind text, to_email text, payload jsonb)
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select n.* from public.notifications n
     where n.status = 'queued' and n.send_after <= now()
     order by n.send_after
     limit greatest(1, least(coalesce(p_limit, 25), 100))
     for update skip locked
  loop
    -- "Only when they are not online": the recipient came back to the site
    -- after the event, so they have seen it. Drop the email.
    if r.quiet_if_active and exists (
         select 1 from public.driver_profiles dp
          where dp.user_id = r.recipient and dp.last_active_at > r.created_at)
    then
      update public.notifications
         set status = 'skipped', last_error = 'recipient was active since the event'
       where notifications.id = r.id;
      continue;
    end if;

    if not public.notify_relevant(r.kind, r.ref_id) then
      update public.notifications
         set status = 'skipped', last_error = 'no longer relevant'
       where notifications.id = r.id;
      continue;
    end if;

    update public.notifications
       set status = 'sending', attempts = notifications.attempts + 1
     where notifications.id = r.id;

    id := r.id; kind := r.kind; to_email := r.to_email; payload := r.payload;
    return next;
  end loop;
end $$;

create or replace function public.finish_notification(
  p_id uuid, p_ok boolean, p_error text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare v_attempts int;
begin
  select attempts into v_attempts from public.notifications where id = p_id;
  if p_ok then
    update public.notifications
       set status = 'sent', sent_at = now(), last_error = null where id = p_id;
  elsif coalesce(v_attempts, 0) >= 4 then
    -- Four failures is a dead address or a broken template, not a blip.
    update public.notifications
       set status = 'failed', last_error = left(coalesce(p_error, 'unknown'), 500)
     where id = p_id;
  else
    -- Back off and let the next drain retry it.
    update public.notifications
       set status = 'queued', last_error = left(coalesce(p_error, 'unknown'), 500),
           send_after = now() + (interval '5 minutes' * coalesce(v_attempts, 1))
     where id = p_id;
  end if;
end $$;

-- A row stuck in 'sending' means the Worker died mid-flight. Put it back.
create or replace function public.requeue_stuck_notifications()
returns int
language sql security definer set search_path = public as $$
  with back as (
    update public.notifications
       set status = 'queued'
     where status = 'sending' and created_at < now() - interval '15 minutes'
    returning 1
  ) select count(*)::int from back;
$$;

-- The 48-hour prompt deserves one reminder before the driver is released.
-- Run from the same cron as the drain.
create or replace function public.queue_contact_reminders()
returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0; u record;
begin
  for u in
    select cu.id, cu.prompt_due_at, c.legal_name,
           coalesce(au.email, c.contact_email) as to_email, usr.user_id
      from public.contact_unlocks cu
      join public.carriers c on c.id = cu.carrier_id
      left join public.carrier_users usr on usr.carrier_id = c.id and usr.is_owner
      left join auth.users au on au.id = usr.user_id
     where cu.contact_confirmed_at is null
       and cu.released_at is null
       and cu.prompt_due_at between now() and now() + interval '12 hours'
  loop
    if u.to_email is not null and public.notify_enqueue(
         'contact_prompt_last', u.user_id, u.to_email, u.id,
         jsonb_build_object('carrier', u.legal_name, 'due_at', u.prompt_due_at),
         interval '0 minutes', false)
    then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- ===========================================================================
-- Nothing here is for the browser. Postgres grants EXECUTE to PUBLIC on every
-- new function and anon inherits PUBLIC, so each one is revoked explicitly.
revoke execute on function
  public.notify_enqueue(text, uuid, text, uuid, jsonb, interval, boolean),
  public.notify_relevant(text, uuid),
  public.claim_notifications(int),
  public.finish_notification(uuid, boolean, text),
  public.requeue_stuck_notifications(),
  public.queue_contact_reminders(),
  public.on_cdl_request(), public.on_cdl_decided(), public.on_contact_unlocked()
from public, anon, authenticated;
