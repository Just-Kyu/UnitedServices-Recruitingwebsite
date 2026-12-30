\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

-- Alerts to the operator, company terms, "nobody called me", the job list and
-- deleting an account.
create function pg_temp.ok(p boolean, p_what text) returns void language plpgsql as $$
begin
  if p is not true then raise exception 'FAIL: %', p_what; end if;
  raise notice 'PASS: %', p_what;
end $$;
create function pg_temp.refused(p_sql text, p_like text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ~* p_like then raise notice 'PASS: %', p_what; return; end if;
    raise exception 'FAIL: % (said: %)', p_what, sqlerrm;
  end;
  raise exception 'FAIL: % (was allowed)', p_what;
end $$;
-- Signed in as somebody, with a password typed so many seconds ago.
create function pg_temp.be(p uuid, p_ago int default 5) returns void language sql as $$
  select set_config('test.uid', p::text, false),
         set_config('request.jwt.claims', json_build_object('sub', p, 'amr', json_build_array(json_build_object(
           'method', 'password', 'timestamp', floor(extract(epoch from now()) - p_ago))))::text, false);
$$;

insert into app_secrets values ('cdl_key', 'test-key') on conflict do nothing;
insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'op@us.com'),
  ('c1000000-0000-0000-0000-000000000001', 'boss@acme.com'), ('c2000000-0000-0000-0000-000000000001', 'boss@rival.com'),
  ('c3000000-0000-0000-0000-000000000001', 'new@acme.com'),  ('c4000000-0000-0000-0000-000000000001', 'mate@rival.com'),
  ('c5000000-0000-0000-0000-000000000001', 'fresh@co.com'),
  ('d1000000-0000-0000-0000-000000000001', 'dan@d.com'), ('d2000000-0000-0000-0000-000000000001', 'eve@d.com');
insert into profiles (id, role) values
  ('a0000000-0000-0000-0000-000000000001', 'admin'),
  ('c1000000-0000-0000-0000-000000000001', 'carrier'), ('c2000000-0000-0000-0000-000000000001', 'carrier'),
  ('c3000000-0000-0000-0000-000000000001', 'carrier'), ('c4000000-0000-0000-0000-000000000001', 'carrier'),
  ('c5000000-0000-0000-0000-000000000001', 'carrier'),
  ('d1000000-0000-0000-0000-000000000001', 'driver'), ('d2000000-0000-0000-0000-000000000001', 'driver');
insert into carriers (id, usdot, legal_name, city, state, status, credits, contact_phone, contact_email) values
  ('ca000000-0000-0000-0000-000000000001', 1, 'ACME', 'Columbus', 'OH', 'verified', 500, '614-555-0100', 'owner@acme.com'),
  ('cb000000-0000-0000-0000-000000000001', 2, 'RIVAL', 'Tulsa', 'OK', 'verified', 100, null, null);
insert into carrier_users (carrier_id, user_id, is_owner) values
  ('ca000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', true),
  ('cb000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001', true),
  ('cb000000-0000-0000-0000-000000000001', 'c4000000-0000-0000-0000-000000000001', false);
insert into driver_profiles (id, user_id, first_name, last_name, full_name, phone, email, city, state, exp_months, categories, equipment, routes, is_published) values
  ('da000000-0000-0000-0000-000000000001', 'd1000000-0000-0000-0000-000000000001', 'Dan', 'Driver', 'Dan Driver', '5557778888', 'dan@d.com', 'Columbus', 'OH', 64, '{company_driver}', '{Reefer}', '{OTR}', true),
  ('db000000-0000-0000-0000-000000000001', 'd2000000-0000-0000-0000-000000000001', 'Eve', 'Solo', 'Eve Solo', '5552223333', 'eve@d.com', 'Dallas', 'TX', 14, '{company_driver}', '{Reefer}', '{OTR}', true);
insert into push_subscriptions values ('https://fcm.googleapis.com/op', 'a0000000-0000-0000-0000-000000000001', 'k', 'a');

\echo '=== company terms ==='
set role authenticated; select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.refused($$select request_cdl('da000000-0000-0000-0000-000000000001')$$, 'terms of use', 'no CDL request before the company agreed to the terms');
select pg_temp.ok((select not eligible and reason ~ 'Terms' from checkout_quote('pack_100')), 'and no credits either');
select pg_temp.refused($$select accept_terms('yes')$$, 'which terms', 'it has to say which terms');
select accept_terms('2026-12-28.2') \g /dev/null
select pg_temp.ok((select terms_version = '2026-12-28.2' and terms_accepted_at > now() - interval '1 minute' from carriers), 'agreeing is dated by our clock');
select pg_temp.refused($$update carriers set terms_version = '2030-01-01'$$, 'permission denied', 'and cannot be written around');
select pg_temp.ok((select eligible from checkout_quote('pack_100')), 'now they can buy');
select pg_temp.be('c5000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.refused($$select * from register_carrier(77)$$, 'terms of use', 'registering a company needs the tick');
select pg_temp.ok((select status = 'unverified' from register_carrier(77, '2026-12-28.2')), 'with it, the company is registered');
reset role; select pg_temp.ok((select terms_version = '2026-12-28.2' from carriers where usdot = 77), 'and the terms are on record');

\echo '=== the operator hears about it ==='
delete from notifications;
set role authenticated; select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
select * from request_credits('pack_100') \g /dev/null
select * from request_credits('pack_200') \g /dev/null
select * from request_credits('pack_100') \g /dev/null
select request_verify_help('Bo', '614-555-0111', 'Please call') \g /dev/null
select request_verify_help('Bo', '614-555-0111', 'Please call') \g /dev/null
reset role;
select pg_temp.ok((select count(*) = 2 and bool_and(to_email = 'op@us.com') from notifications where kind = 'ops_ticket' and payload->>'what' = 'credit_order'), 'an order reaches the operator; the same one again within the hour does not');
select pg_temp.ok((select bool_or(payload->>'credits' = '100' and payload->>'cents' = '9600' and payload->>'company' = 'ACME') from notifications where payload->>'what' = 'credit_order'), 'with the company, the credits and the money');
select pg_temp.ok((select count(*) = 1 and max(payload->>'phone') = '614-555-0111' from notifications where payload->>'what' = 'verify_help'), 'a call for help arrives once, with the number to call');
select pg_temp.ok((select count(*) = 3 from push_outbox where user_id = 'a0000000-0000-0000-0000-000000000001'), 'and on the operator''s phone');
select pg_temp.ok((select count(*) = 3 from claim_notifications(25)), 'due at once, and not dropped');

\echo '=== nobody called me ==='
set role authenticated; select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
select request_cdl('da000000-0000-0000-0000-000000000001') \g /dev/null
select unlock_contact('da000000-0000-0000-0000-000000000001') \g /dev/null
reset role; select id as u1 from contact_unlocks \gset
set role authenticated; select pg_temp.be('d1000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.refused(format('select dispute_contact(%L, null)', :'u1'), '24 hours', 'the company gets a day to call first');
reset role; update contact_unlocks set unlocked_at = now() - interval '25 hours'; set role authenticated;
select pg_temp.be('d2000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.refused(format('select dispute_contact(%L, null)', :'u1'), 'not found', 'only that driver can say it');
select pg_temp.be('d1000000-0000-0000-0000-000000000001') \g /dev/null
select dispute_contact(:'u1', 'No call, no text') \g /dev/null
select pg_temp.refused(format('select dispute_contact(%L, null)', :'u1'), 'already told', 'once is enough');
reset role;
select pg_temp.ok(driver_is_locked('da000000-0000-0000-0000-000000000001'), 'saying it does not free the driver by itself');
select pg_temp.ok((select payload->>'company' = 'ACME' and payload->>'detail' = 'No call, no text' and payload::text !~ 'Dan|7778888' from notifications where kind = 'ops_dispute'), 'the operator is told, without the driver''s name or number');
set role authenticated; select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.ok((select reason !~ 'claim is with support' from refund_eligibility(:'u1')), 'the company''s own refund is not blocked by it');
select pg_temp.be('a0000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.ok((select by_driver and carrier_phone = '614-555-0100' from admin_disputes('open')), 'the operator sees which kind it is and who to call');
select id as x1 from admin_disputes('open') \gset
select pg_temp.ok((select refunded = 0 and balance = 440 from admin_resolve_dispute(:'x1', true, 'They never called')), 'agreeing moves no credits');
reset role;
select pg_temp.ok(not driver_is_locked('da000000-0000-0000-0000-000000000001') and (select refunded_at is null from contact_unlocks), 'and puts the driver back on the board');

\echo '=== jobs, interest and hires for the operator ==='
set role authenticated; select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
insert into carrier_offers (id, carrier_id, title, category, equipment, route) values ('0f000000-0000-0000-0000-000000000001', 'ca000000-0000-0000-0000-000000000001', 'Reefer OTR', 'company_driver', 'Reefer', 'OTR');
select pg_temp.be('d2000000-0000-0000-0000-000000000001') \g /dev/null
select set_interest('0f000000-0000-0000-0000-000000000001', true) \g /dev/null
select pg_temp.ok(admin_jobs() is null, 'a driver gets nothing from the operator''s job list');
select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
select set_outcome(:'u1', 'hired') \g /dev/null
select pg_temp.be('a0000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.ok((select j->'offers'->0->>'company' = 'ACME' and j->'offers'->0->'interested'->0->>'place' = 'Dallas, TX' and (j->'offers'->0->'interested'->0->>'fit')::int = 10 from admin_jobs() j), 'the operator sees the offer and who is interested');
select pg_temp.ok((select j->'hires'->0->>'company' = 'ACME' and j->'hires'->0->>'place' = 'Columbus, OH' from admin_jobs() j), 'and who was hired');
select pg_temp.ok(admin_jobs()::text !~ 'Dan|Eve|555777|555222|@d\.com', 'never a driver''s name, phone or email');

\echo '=== a driver deletes the account ==='
select pg_temp.refused($$select delete_my_account()$$, 'operator', 'an operator cannot delete themselves by accident');
select pg_temp.be('d1000000-0000-0000-0000-000000000001', 3600) \g /dev/null
select pg_temp.refused($$select delete_my_account()$$, 'password', 'the password has to be typed again');
select pg_temp.be('d1000000-0000-0000-0000-000000000001') \g /dev/null
select set_my_cdl('OH1', '1990-01-01', '2020-01-01', '2030-01-01', 'OH') \g /dev/null
select respond_cdl_request((select id from cdl_requests), true, '1.2.3.4') \g /dev/null
select send_message(:'u1', 'Hello from Dan') \g /dev/null
select delete_my_account() \g /dev/null
reset role;
select pg_temp.ok((select count(*) = 0 from auth.users where email = 'dan@d.com') and (select count(*) = 0 from driver_cdl) and (select count(*) = 0 from messages), 'sign-in, licence and messages are gone');
select pg_temp.ok((select to_jsonb(d)::text !~* 'dan|driver"|7778888|columbus|reefer' and user_id is null and not is_published from driver_profiles d where id = 'da000000-0000-0000-0000-000000000001'), 'what the company paid for stays, with nothing personal in it');
select pg_temp.ok((select status = 'revoked' and consent_ip is null and consent_text is not null from cdl_requests), 'the consent is withdrawn and the record of it kept');
select pg_temp.ok((select count(*) = 0 from notifications where payload::text ~ 'Dan'), 'no queued email still names them');
set role authenticated; select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.ok((select full_name is null and phone is null and email is null from get_driver_contact('da000000-0000-0000-0000-000000000001')), 'the company gets no phone number any more');
select pg_temp.ok(my_chats() = '[]', 'and the chat is gone');
select pg_temp.refused(format('select send_message(%L, %L)', :'u1', 'hi'), 'deleted', 'nobody can be written to');
select pg_temp.be('d2000000-0000-0000-0000-000000000001') \g /dev/null
select delete_my_account() \g /dev/null
reset role;
select pg_temp.ok((select count(*) = 0 from driver_profiles where id = 'db000000-0000-0000-0000-000000000001') and (select count(*) = 0 from offer_interest), 'a driver nobody paid for leaves nothing behind');

\echo '=== a company deletes the account ==='
set role authenticated; select pg_temp.be('c1000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.refused($$select delete_my_account()$$, '440 credits', 'credits are not lost without saying so');
select delete_my_account(true) \g /dev/null
reset role;
select pg_temp.ok((select credits = 0 and contact_email is null and contact_phone is null and closed_at is not null from carriers where usdot = 1) and (select count(*) = 0 from carrier_offers), 'the account is closed, its offers are gone');
select pg_temp.ok((select count(*) > 0 and bool_or(reason = 'account_closed' and delta = -440) from credit_ledger where carrier_id = 'ca000000-0000-0000-0000-000000000001'), 'payments stay on record');
select pg_temp.ok((select count(*) = 0 from support_tickets where email = 'boss@acme.com' or (carrier_id = 'ca000000-0000-0000-0000-000000000001' and status = 'open')), 'open orders are closed and carry no address');
set role authenticated; select pg_temp.be('c3000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.ok((select status = 'unverified' from register_carrier(1, '2026-12-28.2')), 'the company can register again later');
select pg_temp.ok((select credits = 0 from carriers) and (select count(*) = 0 from contact_unlocks), 'starting empty: nothing the old account bought');
select pg_temp.refused($$select * from get_driver_contact('da000000-0000-0000-0000-000000000001')$$, 'not unlocked', 'and cannot open the old contacts');
select pg_temp.be('c2000000-0000-0000-0000-000000000001') \g /dev/null
select delete_my_account() \g /dev/null
reset role;
select pg_temp.ok((select closed_at is null and credits = 100 from carriers where usdot = 2) and (select is_owner from carrier_users where user_id = 'c4000000-0000-0000-0000-000000000001'), 'a colleague keeps the company and its credits');
update carriers set is_blocked = true, credits = 0 where usdot = 2;
set role authenticated; select pg_temp.be('c4000000-0000-0000-0000-000000000001') \g /dev/null
select delete_my_account() \g /dev/null
select pg_temp.be('c5000000-0000-0000-0000-000000000001') \g /dev/null
select delete_my_account() \g /dev/null
reset role;
select pg_temp.ok((select count(*) = 0 from carriers where usdot = 77), 'a company with no history leaves nothing behind');
insert into auth.users (id, email) values ('c6000000-0000-0000-0000-000000000001', 'again@rival.com'); insert into profiles (id, role) values ('c6000000-0000-0000-0000-000000000001', 'carrier');
set role authenticated; select pg_temp.be('c6000000-0000-0000-0000-000000000001') \g /dev/null
select pg_temp.ok((select status = 'duplicate' from register_carrier(2, '2026-12-28.2')), 'deleting is no way around a block');
reset role;

\echo '=== who may call it ==='
select pg_temp.ok(not has_function_privilege('anon', 'delete_my_account(boolean)', 'execute') and not has_function_privilege('anon', 'admin_jobs()', 'execute')
  and not has_function_privilege('authenticated', 'tell_operators(text, jsonb)', 'execute') and not has_function_privilege('anon', 'register_carrier(bigint, text)', 'execute')
  and not has_function_privilege('anon', 'accept_terms(text)', 'execute') and not has_function_privilege('authenticated', 'on_ticket()', 'execute'), 'nothing new is open to visitors');
