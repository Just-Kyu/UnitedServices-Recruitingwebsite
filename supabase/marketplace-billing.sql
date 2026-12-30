-- United Services — credit purchases
--
-- Run AFTER marketplace-schema.sql and marketplace-carriers.sql. Safe to re-run.
--
-- Two rules shape this file.
--
-- The price is never sent by the browser. A checkout that trusts an amount
-- from the page lets anyone buy 500 credits for a penny, so the page sends a
-- pack id and the server looks the price up here.
--
-- Credits are granted by the webhook, not by the browser returning from
-- Stripe. A success redirect is a URL: the customer can close the tab before
-- it loads, and anyone can visit it without paying. The webhook is the only
-- statement from Stripe that money actually moved.

-- The starter pack is once per USDOT, but a company with several MC numbers
-- under one USDOT is still one company growing, so allow a few.
alter table public.intro_claims add column if not exists claim_count int not null default 1;

-- ---------------------------------------------------------------------------
-- What this carrier may buy, and for how much. The page calls it to render the
-- packs; the Worker calls it again before creating a Stripe session, so the
-- answer the page saw cannot be the one that decides.
-- ---------------------------------------------------------------------------
create or replace function public.checkout_quote(p_pack text)
returns table (
  pack_id text, credits int, price_cents int, is_starter boolean,
  carrier_id uuid, legal_name text, eligible boolean, reason text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_carrier uuid := public.my_carrier_id();
  v_c       record;
  v_p       record;
  v_claims  int;
begin
  if v_carrier is null then raise exception 'not a carrier'; end if;

  select * into v_c from public.carriers where id = v_carrier;
  select * into v_p from public.credit_packs where id = p_pack and is_active;
  if not found then raise exception 'unknown or inactive pack: %', coalesce(p_pack, 'null'); end if;

  if v_c.is_blocked then
    return query select v_p.id, v_p.credits, v_p.price_cents, v_p.is_starter,
                        v_carrier, v_c.legal_name, false, 'This account is blocked.'::text;
    return;
  end if;

  -- Unverified carriers can browse and ask drivers for a CDL, but they cannot
  -- spend. Money changing hands is where an unproven company stops being
  -- harmless.
  if v_c.status <> 'verified' then
    return query select v_p.id, v_p.credits, v_p.price_cents, v_p.is_starter,
                        v_carrier, v_c.legal_name, false,
                        'Verify your company before buying credits.'::text;
    return;
  end if;

  if v_c.terms_version is null then
    return query select v_p.id, v_p.credits, v_p.price_cents, v_p.is_starter,
                        v_carrier, v_c.legal_name, false,
                        'Agree to the Terms of use first.'::text;
    return;
  end if;

  if v_p.is_starter then
    select coalesce(claim_count, 0) into v_claims from public.intro_claims where usdot = v_c.usdot;
    if coalesce(v_claims, 0) >= 3 then
      return query select v_p.id, v_p.credits, v_p.price_cents, v_p.is_starter,
                          v_carrier, v_c.legal_name, false,
                          'The first-order pack has already been used for USDOT ' || v_c.usdot || '.';
      return;
    end if;
  end if;

  return query select v_p.id, v_p.credits, v_p.price_cents, v_p.is_starter,
                      v_carrier, v_c.legal_name, true, null::text;
end $$;

-- ---------------------------------------------------------------------------
-- Grant credits for a paid session. service_role only — this is the function
-- that creates money, and the webhook is the only caller.
--
-- Idempotent on the Stripe payment id, because Stripe retries a webhook until
-- it gets a 2xx and will happily deliver the same event twice.
-- ---------------------------------------------------------------------------
create or replace function public.grant_pack_credits(
  p_carrier uuid, p_pack text, p_payment_id text, p_paid_cents int default null
) returns table (credited int, balance int, already_done boolean)
language plpgsql security definer set search_path = public as $$
declare
  v_p      record;
  v_c      record;
  v_bal    int;
  v_claims int;
begin
  if p_payment_id is null or p_payment_id = '' then
    raise exception 'a stripe payment id is required';
  end if;

  select * into v_c from public.carriers where id = p_carrier;
  if not found then raise exception 'carrier not found'; end if;

  -- Already applied. Say so rather than crediting twice.
  if exists (select 1 from public.credit_ledger where stripe_payment_id = p_payment_id) then
    return query select 0, v_c.credits, true;
    return;
  end if;

  select * into v_p from public.credit_packs where id = p_pack;
  if not found then raise exception 'unknown pack: %', coalesce(p_pack, 'null'); end if;

  -- The money has already moved. If the starter cap is somehow exceeded -- two
  -- checkout tabs open at once, say -- credit it anyway and flag it. Taking
  -- someone's card payment and withholding what they bought is worse than
  -- letting a fourth starter pack through, and this is visible in the audit.
  if v_p.is_starter then
    insert into public.intro_claims (usdot, carrier_id, claim_count)
    values (v_c.usdot, p_carrier, 1)
    on conflict (usdot) do update set claim_count = public.intro_claims.claim_count + 1
    returning claim_count into v_claims;

    if v_claims > 3 then
      perform public.audit('starter_pack_over_cap', 'carrier', p_carrier,
        jsonb_build_object('usdot', v_c.usdot, 'claim', v_claims, 'payment', p_payment_id));
    end if;
  end if;

  update public.carriers set credits = credits + v_p.credits
   where id = p_carrier returning credits into v_bal;

  begin
    insert into public.credit_ledger
      (carrier_id, delta, balance_after, reason, pack_id, stripe_payment_id)
    values (p_carrier, v_p.credits, v_bal, 'pack_purchase', v_p.id, p_payment_id);
  exception when unique_violation then
    -- Two deliveries of the same event raced past the check above. Undo the
    -- balance change rather than leaving the carrier doubly credited.
    update public.carriers set credits = credits - v_p.credits where id = p_carrier;
    return query select 0, v_c.credits, true;
    return;
  end;

  perform public.audit('credits_purchased', 'carrier', p_carrier,
    jsonb_build_object('pack', v_p.id, 'credits', v_p.credits,
                       'paid_cents', coalesce(p_paid_cents, v_p.price_cents),
                       'payment', p_payment_id));

  return query select v_p.credits, v_bal, false;
end $$;

-- ---------------------------------------------------------------------------
-- Refund credits. Used when Stripe reports a refund or a dispute, and
-- available to the operator for a goodwill return.
--
-- It takes only the payment id and finds the carrier from the purchase row.
-- Stripe does not copy checkout-session metadata onto the charge, so a refund
-- webhook knows the payment intent and little else; asking the caller to also
-- supply the carrier would mean trusting metadata that is not reliably there.
--
-- Spends down to zero rather than negative: a carrier who has already used the
-- credits is not pushed into a debt they cannot clear.
-- ---------------------------------------------------------------------------
create or replace function public.refund_pack_credits(
  p_payment_id text, p_reason text default 'refund'
) returns table (removed int, balance int, carrier_id uuid)
language plpgsql security definer set search_path = public as $$
declare
  v_orig record;
  v_take int;
  v_bal  int;
begin
  select * into v_orig from public.credit_ledger
   where stripe_payment_id = p_payment_id and reason = 'pack_purchase';
  if not found then raise exception 'no purchase found for payment %', p_payment_id; end if;

  if exists (select 1 from public.credit_ledger
              where stripe_payment_id = p_payment_id || ':refund') then
    select credits into v_bal from public.carriers where id = v_orig.carrier_id;
    return query select 0, v_bal, v_orig.carrier_id;
    return;
  end if;

  select credits into v_bal from public.carriers where id = v_orig.carrier_id;
  v_take := least(v_orig.delta, v_bal);

  update public.carriers set credits = credits - v_take
   where id = v_orig.carrier_id returning credits into v_bal;

  insert into public.credit_ledger
    (carrier_id, delta, balance_after, reason, pack_id, stripe_payment_id)
  values (v_orig.carrier_id, -v_take, v_bal, p_reason, v_orig.pack_id, p_payment_id || ':refund');

  perform public.audit('credits_refunded', 'carrier', v_orig.carrier_id,
    jsonb_build_object('payment', p_payment_id, 'removed', v_take,
                       'original', v_orig.delta, 'reason', p_reason));

  return query select v_take, v_bal, v_orig.carrier_id;
end $$;

-- ---------------------------------------------------------------------------
-- Buying without Stripe. The carrier asks for a pack, the operator sends them
-- payment details, and admin_confirm_payment (admin-rebuild.sql) adds the
-- credits once the money is there. Asking moves nothing.
-- ---------------------------------------------------------------------------
alter table public.support_tickets add column if not exists carrier_id   uuid references public.carriers(id) on delete set null;
alter table public.support_tickets add column if not exists pack_id      text references public.credit_packs(id);
alter table public.support_tickets add column if not exists amount_cents int;
create unique index if not exists support_tickets_one_order_idx
  on public.support_tickets (carrier_id) where kind = 'credit_order' and status = 'open';

create or replace function public.request_credits(p_pack text)
returns table (credits int, price_cents int, email text)
language plpgsql security definer set search_path = public as $$
declare
  v_q     record;
  v_c     record;
  v_email text;
begin
  -- The same rules as paying by card: verified, not blocked, starter cap.
  select * into v_q from public.checkout_quote(p_pack);
  if not v_q.eligible then raise exception '%', v_q.reason; end if;

  select * into v_c from public.carriers where id = v_q.carrier_id for update;
  select u.email into v_email from auth.users u where u.id = auth.uid();

  if not exists (select 1 from public.support_tickets t
                  where t.kind = 'credit_order' and t.status = 'open'
                    and t.carrier_id = v_q.carrier_id
                    and t.pack_id = v_q.pack_id and t.amount_cents = v_q.price_cents) then
    -- Changing their mind makes a new ticket rather than editing the old one,
    -- so an operator looking at the old amount cannot confirm the new pack.
    update public.support_tickets t set status = 'replaced', handled_at = now()
     where t.kind = 'credit_order' and t.status = 'open' and t.carrier_id = v_q.carrier_id;

    insert into public.support_tickets
      (kind, usdot, email, name, phone, message, carrier_id, pack_id, amount_cents)
    values ('credit_order', v_c.usdot, v_email, v_c.contact_name, v_c.contact_phone,
            'Wants to buy ' || v_q.credits || ' credits for $'
              || to_char(v_q.price_cents / 100.0, 'FM999990.00') || '.',
            v_q.carrier_id, v_q.pack_id, v_q.price_cents);
  end if;

  return query select v_q.credits, v_q.price_cents, v_email;
end $$;

revoke execute on function public.request_credits(text) from public, anon, authenticated;
grant  execute on function public.request_credits(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Postgres grants EXECUTE on every new function to PUBLIC, and anon inherits
-- PUBLIC. The blanket revoke in marketplace-schema.sql ran before these
-- functions existed, so each one needs revoking again here.
revoke execute on function public.checkout_quote(text) from public, anon, authenticated;
grant  execute on function public.checkout_quote(text) to authenticated;

-- These move money. Server only, PUBLIC included -- Postgres grants EXECUTE to
-- PUBLIC on every new function, and anon and authenticated both inherit it.
revoke execute on function
  public.grant_pack_credits(uuid, text, text, int),
  public.refund_pack_credits(text, text)
from public, anon, authenticated;
