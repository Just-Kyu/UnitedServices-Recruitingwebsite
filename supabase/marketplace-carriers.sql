-- United Services — carrier registration and FMCSA verification
--
-- Run AFTER marketplace-schema.sql. Safe to re-run.
--
-- Verification proves one thing: that whoever registered a USDOT number
-- controls the contact address FMCSA holds for it. Anyone can type a DOT
-- number off the back of a trailer, so typing one proves nothing.
--
-- The one-time code never reaches the browser. `register_carrier` creates the
-- account and says only whether an address exists and a masked form of it;
-- `issue_verification_code` mints the code and is callable by service_role
-- alone, so the only path from code to carrier is the email itself.

-- ---------------------------------------------------------------------------
-- One masking rule, used everywhere an address is shown before it is proved.
-- Enough for the carrier to recognise their own mailbox; not enough for a
-- stranger to reconstruct it.
-- ---------------------------------------------------------------------------
create or replace function public.mask_email(p_email text)
returns text language sql immutable as $$
  select case
    when p_email is null or p_email = '' or position('@' in p_email) = 0 then null
    else left(p_email, 1) || '***@' ||
         left(split_part(p_email, '@', 2), 1) || '***.' ||
         reverse(split_part(reverse(split_part(p_email, '@', 2)), '.', 1))
  end;
$$;

-- granted with the rest at the foot of this file, after PUBLIC is stripped

-- Re-point the USDOT lookup at the shared rule so the two cannot drift.
create or replace function public.lookup_usdot(p_usdot bigint)
returns table (
  usdot bigint, legal_name text, dba_name text, city text, state text,
  status text, has_email boolean, masked_email text, already_registered boolean
)
language sql stable security definer set search_path = public as $$
  select
    f.usdot, f.legal_name, f.dba_name, f.city, f.state, f.status,
    (f.email is not null and f.email <> '') as has_email,
    public.mask_email(f.email) as masked_email,
    exists (select 1 from public.carriers c
             where c.usdot = p_usdot and (c.closed_at is null or c.is_blocked)) as already_registered
  from public.fmcsa_census f
  where f.usdot = p_usdot;
$$;

-- The whole address, for the registration page: people should see where the
-- code would go before they register. FMCSA publishes it. Carriers only, one
-- company at a time, and only for a number already looked up.
create or replace function public.usdot_email(p_usdot bigint) returns text
language sql stable security definer set search_path = public as $$
  select f.email from public.fmcsa_census f
   where f.usdot = p_usdot and public.my_role() = 'carrier';
$$;

-- ---------------------------------------------------------------------------
-- Register. Creates the carrier, links the caller as owner, and files a
-- support ticket when the USDOT is taken so the carrier reaches a person
-- rather than a dead end.
-- ---------------------------------------------------------------------------
drop function if exists public.register_carrier(bigint);
create or replace function public.register_carrier(p_usdot bigint, p_terms text default null)
returns table (
  carrier_id uuid, legal_name text, dba_name text, city text, state text,
  has_email boolean, masked_email text, status text
)
language plpgsql security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_census  record;
  v_id      uuid;
  v_existing uuid;
begin
  if v_uid is null then raise exception 'sign in first'; end if;
  if p_usdot is null or p_usdot <= 0 then raise exception 'enter a valid USDOT number'; end if;

  -- Already attached to a carrier? Hand back that one instead of making a second.
  select c.id into v_existing
    from public.carrier_users cu join public.carriers c on c.id = cu.carrier_id
   where cu.user_id = v_uid limit 1;
  if v_existing is not null then
    return query
    select c.id, c.legal_name, c.dba_name, c.city, c.state,
           false, ''::text, c.status::text
      from public.carriers c where c.id = v_existing;
    return;
  end if;

  -- Taken by someone else. The carrier cannot resolve this themselves -- a
  -- second office may have registered, or the number may be mistyped -- so
  -- file a ticket that reaches the operator.
  --
  -- This returns a 'duplicate' status rather than raising. A raise would roll
  -- the function back, ticket included, so the carrier would be told to
  -- contact support while no message was ever created. The caller reads the
  -- status and shows that message itself.
  -- A deleted account leaves its number free, unless we had blocked the company.
  select id into v_existing from public.carriers
   where usdot = p_usdot and (closed_at is null or is_blocked) limit 1;
  if v_existing is not null then
    insert into public.support_tickets (kind, usdot, email, message)
    values ('duplicate_usdot', p_usdot,
            (select email from auth.users where id = v_uid),
            'Signup blocked: USDOT ' || p_usdot || ' is already registered. ' ||
            'Caller wants access or believes this is an error.');

    perform public.audit('carrier_duplicate_blocked', 'carrier', v_existing,
      jsonb_build_object('usdot', p_usdot));

    return query
    select null::uuid,
           (select f.legal_name from public.fmcsa_census f where f.usdot = p_usdot),
           null::text, null::text, null::text,
           false, null::text, 'duplicate'::text;
    return;
  end if;

  select * into v_census from public.fmcsa_census where usdot = p_usdot;
  if v_census.status ilike 'inactive' then
    raise exception 'FMCSA lists USDOT % as inactive. Update it with FMCSA first, then register.', p_usdot;
  end if;
  if coalesce(p_terms, '') !~ '^\d{4}-\d{2}-\d{2}(\.\d+)?$' then raise exception 'agree to the Terms of use first'; end if;

  insert into public.carriers (usdot, legal_name, dba_name, city, state, contact_email, status, terms_version, terms_accepted_at)
  values (p_usdot,
          coalesce(v_census.legal_name, 'USDOT ' || p_usdot),
          v_census.dba_name, v_census.city, v_census.state, v_census.email,
          'unverified', p_terms, now())
  returning id into v_id;

  insert into public.carrier_users (carrier_id, user_id, is_owner)
  values (v_id, v_uid, true);

  perform public.audit('carrier_registered', 'carrier', v_id,
    jsonb_build_object('usdot', p_usdot, 'in_census', v_census.usdot is not null, 'terms', p_terms));

  return query
  select v_id,
         coalesce(v_census.legal_name, 'USDOT ' || p_usdot),
         v_census.dba_name, v_census.city, v_census.state,
         v_census.email is not null,
         public.mask_email(v_census.email),
         'unverified'::text;
end $$;

-- A company registered before we asked, or the terms have changed since.
create or replace function public.accept_terms(p_version text) returns void
language plpgsql security definer set search_path = public as $$
declare v_carrier uuid := public.my_carrier_id();
begin
  if v_carrier is null then raise exception 'not a carrier'; end if;
  if coalesce(p_version, '') !~ '^\d{4}-\d{2}-\d{2}(\.\d+)?$' then raise exception 'which terms?'; end if;
  update public.carriers set terms_version = p_version, terms_accepted_at = now()
   where id = v_carrier and terms_version is distinct from p_version;
  if found then perform public.audit('terms_accepted', 'carrier', v_carrier, jsonb_build_object('terms', p_version)); end if;
end $$;

-- ---------------------------------------------------------------------------
-- A company can register while FMCSA is not answering. It is then saved as
-- "USDOT 123" with no address, and a code can never reach it. Whenever its
-- record does arrive, fill in what was missing -- and only that.
-- ---------------------------------------------------------------------------
create or replace function public.carrier_from_census() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.carriers c
     set legal_name    = case when c.legal_name = 'USDOT ' || c.usdot
                              then coalesce(new.legal_name, c.legal_name) else c.legal_name end,
         dba_name      = coalesce(c.dba_name, new.dba_name),
         city          = coalesce(c.city, new.city),
         state         = coalesce(c.state, new.state),
         contact_email = coalesce(c.contact_email, new.email)
   where c.usdot = new.usdot and c.closed_at is null
     and (c.contact_email is null or c.legal_name = 'USDOT ' || c.usdot);
  return null;
end $$;
revoke execute on function public.carrier_from_census() from public, anon, authenticated;

drop trigger if exists carrier_from_census on public.fmcsa_census;
create trigger carrier_from_census after insert or update on public.fmcsa_census
  for each row execute function public.carrier_from_census();

-- ---------------------------------------------------------------------------
-- Mint a code. service_role only: it returns the plaintext, which is the whole
-- point of the check, so it must never be reachable from a browser session.
-- ---------------------------------------------------------------------------
-- Which email carried the code, so that a later "no such mailbox" from the mail
-- service can be matched to it.
alter table public.carrier_verifications
  add column if not exists mail_id    uuid,
  add column if not exists bounced_at timestamptz;

create or replace function public.issue_verification_code(p_carrier uuid)
returns table (code text, send_to text, legal_name text)
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_email text;
  v_name  text;
  v_code  text;
  v_recent int;
begin
  select c.contact_email, c.legal_name into v_email, v_name
    from public.carriers c where c.id = p_carrier and c.status <> 'verified';
  if not found then raise exception 'carrier not found, or already verified'; end if;
  -- Registered while FMCSA was not answering, and it turned out to be inactive.
  if exists (select 1 from public.fmcsa_census f join public.carriers c on c.usdot = f.usdot
              where c.id = p_carrier and f.status ilike 'inactive') then
    raise exception 'FMCSA lists this USDOT as inactive. Update it with FMCSA first, or send a request to our admin.';
  end if;
  if v_email is null then
    raise exception 'no FMCSA address on file for this carrier -- use the manual path';
  end if;

  -- Throttle: three codes an hour is plenty for a real signup and keeps the
  -- carrier's inbox from being used to send mail at someone else.
  select count(*) into v_recent from public.carrier_verifications
   where carrier_id = p_carrier and created_at > now() - interval '1 hour';
  if v_recent >= 3 then raise exception 'too many codes requested, try again later'; end if;

  v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');

  insert into public.carrier_verifications (carrier_id, code_hash, sent_to_masked, expires_at)
  values (p_carrier, encode(digest(v_code, 'sha256'), 'hex'),
          public.mask_email(v_email), now() + interval '30 minutes');

  return query select v_code, v_email, v_name;
end $$;

-- The mail service took the email: remember its id on the newest code.
create or replace function public.code_mailed(p_carrier uuid, p_mail uuid) returns void
language sql security definer set search_path = public as $$
  update public.carrier_verifications set mail_id = p_mail
   where id = (select id from public.carrier_verifications
                where carrier_id = p_carrier order by created_at desc limit 1);
$$;

-- ...and it came back. Says whether that email was one of ours with a code.
create or replace function public.code_bounced(p_mail uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.carrier_verifications set bounced_at = coalesce(bounced_at, now()) where mail_id = p_mail;
  return found;
end $$;

-- Where a company stands: is a code waiting to be typed in, did it come back,
-- and have they already asked the admin.
create or replace function public.my_verification()
returns table (code_waiting boolean, bounced boolean, asked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select coalesce(v.consumed_at is null and v.bounced_at is null and v.attempts < 5 and v.expires_at > now(), false),
         v.bounced_at is not null,
         (select max(t.created_at) from public.support_tickets t
           where t.kind = 'verify_help' and t.status = 'open' and t.usdot = c.usdot and t.created_at >= c.created_at)
    from public.carriers c
    left join lateral (select * from public.carrier_verifications
                        where carrier_id = c.id order by created_at desc limit 1) v on true
   where c.id = public.my_carrier_id();
$$;

-- ---------------------------------------------------------------------------
-- Check a code. Five wrong guesses burns the code -- six digits is only a
-- million, and an unthrottled guesser would walk it.
-- ---------------------------------------------------------------------------
create or replace function public.verify_carrier_code(p_code text)
returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_carrier uuid := public.my_carrier_id();
  v_row     record;
begin
  if v_carrier is null then raise exception 'not a carrier'; end if;

  select * into v_row from public.carrier_verifications
   where carrier_id = v_carrier and consumed_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found then raise exception 'that code has expired -- request a new one'; end if;

  if v_row.attempts >= 5 then
    raise exception 'too many wrong attempts -- request a new code';
  end if;

  -- Return false, do not raise: an exception undoes this update, so the count
  -- never moved and a code could be guessed at without limit.
  if v_row.code_hash <> encode(digest(coalesce(p_code, ''), 'sha256'), 'hex') then
    update public.carrier_verifications set attempts = attempts + 1 where id = v_row.id;
    return false;
  end if;

  update public.carrier_verifications set consumed_at = now() where id = v_row.id;
  update public.carriers
     set status = 'verified', verified_at = now(), verified_method = 'fmcsa_email'
   where id = v_carrier;

  perform public.audit('carrier_verified', 'carrier', v_carrier,
    jsonb_build_object('method', 'fmcsa_email'));
  return true;
end $$;

-- ---------------------------------------------------------------------------
-- The manual path. About 2% of interstate for-hire carriers have no address in
-- the census (a quarter of all active ones, counting private and in-state),
-- and some who do have lost the mailbox -- owner changed, domain gone. They
-- file here, the operator calls the number on SAFER and marks them verified by
-- hand. They are told to expect a response in 1-2 work days.
-- ---------------------------------------------------------------------------
create or replace function public.request_verify_help(
  p_name text, p_phone text, p_message text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_carrier uuid := public.my_carrier_id();
  v_usdot   bigint;
  v_since   timestamptz;
  v_message text := coalesce(p_message, 'Cannot receive the FMCSA code. Requesting phone verification.');
begin
  if v_carrier is null then raise exception 'not a carrier'; end if;
  select usdot, created_at into v_usdot, v_since from public.carriers where id = v_carrier;
  if exists (select 1 from public.fmcsa_census where usdot = v_usdot and status ilike 'inactive') then
    v_message := 'FMCSA lists this USDOT as INACTIVE. ' || v_message;
  end if;

  -- One open request per company: asking again corrects it.
  update public.support_tickets
     set name = coalesce(p_name, name), phone = coalesce(p_phone, phone), message = v_message
   where kind = 'verify_help' and usdot = v_usdot and status = 'open' and created_at >= v_since;
  if found then return; end if;

  insert into public.support_tickets (kind, usdot, email, name, phone, message)
  values ('verify_help', v_usdot,
          (select email from auth.users where id = auth.uid()),
          p_name, p_phone, v_message);

  perform public.audit('verify_help_requested', 'carrier', v_carrier, null);
end $$;

-- ---------------------------------------------------------------------------
-- Live SAP count. Drivers in that category are in real demand, and a carrier
-- picking categories should see the supply rather than a claim about it.
-- ---------------------------------------------------------------------------
create or replace function public.category_supply()
returns table (category text, label text, credits int, available bigint)
language sql stable security definer set search_path = public as $$
  select p.category, p.label, p.credits,
         (select count(*) from public.driver_profiles d
           where p.category = any(d.categories)
             and d.is_published and not d.is_paused
             and d.last_active_at > now() - interval '60 days'
             and not public.driver_is_locked(d.id))
    from public.price_table p
   order by p.sort;
$$;

-- ---------------------------------------------------------------------------
-- Same reason as in marketplace-schema.sql: strip PUBLIC first, because these
-- functions are created after that file's blanket revoke ran.
revoke execute on function
  public.code_mailed(uuid, uuid), public.code_bounced(uuid), public.my_verification(),
  public.register_carrier(bigint, text),
  public.accept_terms(text),
  public.issue_verification_code(uuid),
  public.verify_carrier_code(text),
  public.request_verify_help(text, text, text),
  public.category_supply(),
  public.mask_email(text),
  public.usdot_email(bigint),
  public.lookup_usdot(bigint)
from public, anon, authenticated;

grant execute on function
  public.my_verification(),
  public.register_carrier(bigint, text),
  public.accept_terms(text),
  public.verify_carrier_code(text),
  public.request_verify_help(text, text, text),
  public.category_supply(),
  public.mask_email(text),
  public.usdot_email(bigint),
  public.lookup_usdot(bigint)
to authenticated;

-- Mints plaintext codes: server only, PUBLIC included.
revoke execute on function public.issue_verification_code(uuid)
  from public, anon, authenticated;
grant execute on function public.code_mailed(uuid, uuid), public.code_bounced(uuid) to service_role;
