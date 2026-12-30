-- United Services — email alerts
--
-- Run AFTER marketplace-schema.sql. Safe to re-run.
--
-- Three decisions shape this file.
--
-- 1. An outbox, not a direct send. Rows are written by triggers inside the
--    same transaction as the event that caused them. If the transaction rolls
--    back the email goes with it, and nothing can send a notice about a
--    request that was never recorded. The site drains the table on a timer.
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
-- Settings: where alerts go, and which ones
-- ===========================================================================
--
-- One row per account that changed something. No row means the defaults: alerts
-- on, sent to the address they sign in with. Nobody reads or writes it
-- directly, because alert_email is only ever an address its owner confirmed.
create table if not exists public.account_settings (
  user_id         uuid primary key references auth.users(id) on delete cascade,
  email_alerts    boolean not null default true,   -- carriers; a driver's is on driver_profiles
  alert_email     text,
  pending_email   text,                            -- waiting for its code
  code_hash       text,
  code_expires_at timestamptz,
  code_attempts   int not null default 0,
  codes_sent      int not null default 0,          -- within the hour below
  codes_since     timestamptz not null default now()
);
alter table public.account_settings enable row level security;
revoke all on public.account_settings from anon, authenticated;

create or replace function public.my_settings()
returns table (user_id uuid, login_email text, alert_email text, sends_to text, email_alerts boolean)
language sql stable security definer set search_path = public as $$
  select u.id, u.email::text, s.alert_email,
         coalesce(s.alert_email, d.email, u.email)::text,
         coalesce(d.email_alerts, s.email_alerts, true)
    from auth.users u
    left join public.account_settings s on s.user_id = u.id
    left join public.driver_profiles d on d.user_id = u.id
   where u.id = auth.uid();
$$;

create or replace function public.set_email_alerts(p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  update public.driver_profiles set email_alerts = coalesce(p_on, true) where user_id = auth.uid();
  if found then return; end if;
  insert into public.account_settings (user_id, email_alerts) values (auth.uid(), coalesce(p_on, true))
  on conflict (user_id) do update set email_alerts = excluded.email_alerts;
end $$;

-- Mints a code for a new alert address. service_role only: it returns the
-- plaintext, and the site emails it to the address being connected.
create or replace function public.issue_alert_code(p_user uuid, p_email text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v_code text; v_email text := lower(btrim(p_email)); v public.account_settings;
begin
  if v_email is null or length(v_email) > 254 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'that does not look like an email address';
  end if;
  insert into public.account_settings (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into v from public.account_settings where user_id = p_user for update;

  -- Three an hour, so this cannot be used to send mail at a stranger.
  if v.codes_since < now() - interval '1 hour' then v.codes_sent := 0; v.codes_since := now(); end if;
  if v.codes_sent >= 3 then raise exception 'too many codes requested, try again in an hour'; end if;

  v_code := lpad((('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
  update public.account_settings
     set pending_email = v_email, code_hash = encode(digest(v_code, 'sha256'), 'hex'),
         code_expires_at = now() + interval '30 minutes', code_attempts = 0,
         codes_sent = v.codes_sent + 1, codes_since = v.codes_since
   where user_id = p_user;
  return v_code;
end $$;

-- False for a wrong code rather than an error: an error would undo the count.
create or replace function public.confirm_alert_email(p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare v public.account_settings;
begin
  select * into v from public.account_settings
   where user_id = auth.uid() and pending_email is not null and code_expires_at > now() for update;
  if not found then raise exception 'that code has expired, send a new one'; end if;
  if v.code_attempts >= 5 then raise exception 'too many wrong codes, send a new one'; end if;
  if v.code_hash <> encode(digest(coalesce(p_code, ''), 'sha256'), 'hex') then
    update public.account_settings set code_attempts = code_attempts + 1 where user_id = v.user_id;
    return false;
  end if;
  update public.account_settings
     set alert_email = pending_email, pending_email = null, code_hash = null, code_expires_at = null
   where user_id = v.user_id;
  return true;
end $$;

create or replace function public.clear_alert_email() returns void
language sql security definer set search_path = public as $$
  update public.account_settings
     set alert_email = null, pending_email = null, code_hash = null, code_expires_at = null
   where user_id = auth.uid();
$$;

revoke execute on function
  public.my_settings(), public.set_email_alerts(boolean), public.issue_alert_code(uuid, text),
  public.confirm_alert_email(text), public.clear_alert_email()
from public, anon, authenticated;
grant execute on function
  public.my_settings(), public.set_email_alerts(boolean),
  public.confirm_alert_email(text), public.clear_alert_email()
to authenticated;
grant execute on function public.issue_alert_code(uuid, text) to service_role;

-- ===========================================================================
-- Enqueueing
-- ===========================================================================

-- The phones and computers where someone turned notifications on, and what is
-- waiting to go to them. Browser and phone makers deliver these for free.
create table if not exists public.push_subscriptions (
  endpoint   text primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
create table if not exists public.push_outbox (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  kind       text not null,
  ref_id     uuid,
  payload    jsonb not null default '{}'::jsonb,
  send_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  claimed_at timestamptz
);
create unique index if not exists push_outbox_once_idx on public.push_outbox (kind, ref_id) where ref_id is not null;
alter table public.push_subscriptions enable row level security;
alter table public.push_outbox        enable row level security;
revoke all on public.push_subscriptions, public.push_outbox from anon, authenticated;

-- Where someone's email alerts go. Null when they turned them off.
create or replace function public.alert_address(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when coalesce(d.email_alerts, s.email_alerts, true) then coalesce(s.alert_email, d.email, u.email)::text end
    from auth.users u
    left join public.account_settings s on s.user_id = u.id
    left join public.driver_profiles d on d.user_id = u.id
   where u.id = p_user;
$$;

-- Returns whether an email was actually queued, so callers that count do not
-- report work they did not do. No address means no email, but a phone that
-- turned notifications on is still told, and told at once.
create or replace function public.notify_enqueue(
  p_kind text, p_recipient uuid, p_email text, p_ref uuid,
  p_payload jsonb, p_delay interval default '0 minutes', p_quiet boolean default false
) returns boolean
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  insert into public.push_outbox (user_id, kind, ref_id, payload, send_after)
  select p_recipient, p_kind, p_ref, coalesce(p_payload, '{}'::jsonb), now() + case when p_delay > interval '10 minutes' then p_delay else interval '0' end
   where exists (select 1 from public.push_subscriptions s where s.user_id = p_recipient)
  on conflict do nothing;
  if p_email is null then return false; end if;

  insert into public.notifications
    (kind, recipient, to_email, ref_id, payload, send_after, quiet_if_active)
  values (p_kind, p_recipient,
          -- The address they connected in Settings, when there is one.
          coalesce((select s.alert_email from public.account_settings s where s.user_id = p_recipient), p_email),
          p_ref, coalesce(p_payload, '{}'::jsonb),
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
  if not found then return new; end if;

  select legal_name, city, state, (status = 'verified') as verified
    into v_c from public.carriers where id = new.carrier_id;

  perform public.notify_enqueue(
    'cdl_requested', v_d.user_id,
    case when coalesce(v_d.email_alerts, true) then coalesce(v_d.email, v_d.login_email) end, new.id,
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
  if not coalesce((select s.email_alerts from public.account_settings s where s.user_id = v_uid), true)
  then v_to := null; end if;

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
-- The operator. An order for credits, a call for help or a dispute waits for a
-- person, so it reaches them instead of waiting for them to look.
-- ===========================================================================
create or replace function public.tell_operators(p_kind text, p_payload jsonb) returns void
language sql security definer set search_path = public as $$
  select public.notify_enqueue(p_kind, p.id, public.alert_address(p.id), null, p_payload)
    from public.profiles p where p.role = 'admin';
$$;

create or replace function public.on_ticket() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Pressing the same button again is one alert an hour, not one a click.
  if exists (select 1 from public.support_tickets t
              where t.id <> new.id and t.kind = new.kind and t.created_at > now() - interval '1 hour'
                and t.usdot is not distinct from new.usdot and t.email is not distinct from new.email
                and t.pack_id is not distinct from new.pack_id) then return new; end if;
  perform public.tell_operators('ops_ticket', jsonb_build_object(
    'what', new.kind, 'usdot', new.usdot, 'email', new.email, 'name', new.name, 'phone', new.phone,
    'message', left(new.message, 600), 'cents', new.amount_cents,
    'credits', (select p.credits from public.credit_packs p where p.id = new.pack_id),
    'company', coalesce((select c.legal_name from public.carriers c where c.usdot = new.usdot and c.closed_at is null),
                        (select f.legal_name from public.fmcsa_census f where f.usdot = new.usdot))));
  return new;
end $$;
drop trigger if exists ticket_notify on public.support_tickets;
create trigger ticket_notify after insert on public.support_tickets
  for each row execute function public.on_ticket();

create or replace function public.on_dispute() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.tell_operators('ops_dispute', jsonb_build_object(
      'what', new.reason, 'detail', left(new.detail, 600), 'company', c.legal_name, 'usdot', c.usdot,
      'phone', coalesce(c.contact_phone, (select f.phone from public.fmcsa_census f where f.usdot = c.usdot)),
      'credits', u.credits_spent, 'place', nullif(concat_ws(', ', d.city, d.state), '')))
    from public.contact_unlocks u
    join public.carriers c on c.id = u.carrier_id
    join public.driver_profiles d on d.id = u.driver_id
   where u.id = new.unlock_id;
  return new;
end $$;
drop trigger if exists dispute_notify on public.disputes;
create trigger dispute_notify after insert on public.disputes
  for each row execute function public.on_dispute();

-- ===========================================================================
-- Draining — service_role only
-- ===========================================================================

-- Is this still worth sending? Checked at send time, not enqueue time.
create or replace function public.notify_relevant(p_kind text, p_ref uuid)
returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  return case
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
    -- Read already, or no longer interested.
    when p_kind = 'chat_message' then exists (select 1 from public.messages where id = p_ref and read_at is null)
    when p_kind = 'offer_interest' then exists (select 1 from public.offer_interest where id = p_ref)
    else true
  end;
end $$;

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

-- A row stuck in 'sending' means a run died mid-flight. Put it back.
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
  public.alert_address(uuid),
  public.claim_notifications(int),
  public.finish_notification(uuid, boolean, text),
  public.requeue_stuck_notifications(),
  public.queue_contact_reminders(),
  public.on_cdl_request(), public.on_cdl_decided(), public.on_contact_unlocked(),
  public.tell_operators(text, jsonb), public.on_ticket(), public.on_dispute()
from public, anon, authenticated;
