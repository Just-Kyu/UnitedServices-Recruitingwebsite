\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

insert into app_secrets(key,value) values ('cdl_key','test-key-0123456789abcdef') on conflict do nothing;

insert into auth.users (id,email) values
  ('aa000000-0000-0000-0000-000000000001','owner@premier.com'),
  ('aa000000-0000-0000-0000-000000000002','unver@x.com');
insert into profiles (id,role) values
  ('aa000000-0000-0000-0000-000000000001','carrier'),
  ('aa000000-0000-0000-0000-000000000002','carrier');
insert into carriers (id,usdot,legal_name,status,credits) values
  ('cc000000-0000-0000-0000-000000000001',111111,'VERIFIED FREIGHT LLC','verified',0),
  ('cc000000-0000-0000-0000-000000000002',222222,'UNVERIFIED LLC','unverified',0);
alter table carriers alter column terms_version set default '2026-12-28.2'; update carriers set terms_version = default;
insert into carrier_users (carrier_id,user_id,is_owner) values
  ('cc000000-0000-0000-0000-000000000001','aa000000-0000-0000-0000-000000000001',true),
  ('cc000000-0000-0000-0000-000000000002','aa000000-0000-0000-0000-000000000002',true);

\echo '=== 1. price comes from the server, not the page ==='
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000001';
select pack_id, credits, price_cents, is_starter, eligible from checkout_quote('starter_60');
select pack_id, credits, price_cents, eligible from checkout_quote('pack_500');

\echo '=== 2. a pack that does not exist is refused ==='
do $$ begin
  perform checkout_quote('pack_free_lol');
  raise exception 'SECURITY FAIL: unknown pack accepted' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;

\echo '=== 3. unverified carriers cannot buy ==='
set test.uid = 'aa000000-0000-0000-0000-000000000002';
select eligible, reason from checkout_quote('pack_100');

\echo '=== 4. the browser cannot grant itself credits ==='
set test.uid = 'aa000000-0000-0000-0000-000000000001';
do $$ begin
  perform grant_pack_credits('cc000000-0000-0000-0000-000000000001','pack_500','free_money');
  raise exception 'SECURITY FAIL: authenticated granted credits' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: grant_pack_credits denied to authenticated';
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;
do $$ begin
  perform refund_pack_credits('x');
  raise exception 'SECURITY FAIL: authenticated called refund' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: refund_pack_credits denied to authenticated';
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;

\echo '=== 5. the webhook grants them, and the ledger records it ==='
reset role;
select credited, balance, already_done from grant_pack_credits(
  'cc000000-0000-0000-0000-000000000001','pack_100','cs_test_AAA', 9600);
select delta, balance_after, reason, pack_id, stripe_payment_id from credit_ledger;

\echo '=== 6. Stripe retries the same event: no second grant ==='
select credited, balance, already_done from grant_pack_credits(
  'cc000000-0000-0000-0000-000000000001','pack_100','cs_test_AAA', 9600);
select count(*) as ledger_rows, (select credits from carriers where usdot=111111) as balance
  from credit_ledger;

\echo '=== 7. starter pack: 3 claims per USDOT, then checkout refuses ==='
select grant_pack_credits('cc000000-0000-0000-0000-000000000001','starter_60','cs_s1') is not null as c1;
select grant_pack_credits('cc000000-0000-0000-0000-000000000001','starter_60','cs_s2') is not null as c2;
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000001';
select eligible as still_eligible_after_2 from checkout_quote('starter_60');
reset role;
select grant_pack_credits('cc000000-0000-0000-0000-000000000001','starter_60','cs_s3') is not null as c3;
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000001';
select eligible, reason from checkout_quote('starter_60');
reset role;
select usdot, claim_count from intro_claims;

\echo '=== 8. a 4th starter that slips through is still credited, and flagged ==='
select credited from grant_pack_credits('cc000000-0000-0000-0000-000000000001','starter_60','cs_s4');
select action from audit_log where action = 'starter_pack_over_cap';

\echo '=== 9. refund takes the credits back ==='
select removed, balance from refund_pack_credits('cs_test_AAA','refund');
select delta, reason from credit_ledger where reason = 'refund';

\echo '=== 10. refunding twice does nothing the second time ==='
select removed from refund_pack_credits('cs_test_AAA','refund');

\echo '=== 11. a refund for an unknown payment is refused, not silently zero ==='
do $$ begin
  perform refund_pack_credits('cs_never_happened');
  raise exception 'SECURITY FAIL: refunded a payment that does not exist' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;

\echo '=== 12. refund never pushes a spent-down balance negative ==='
update carriers set credits = 10 where usdot = 111111;
select removed, balance from refund_pack_credits('cs_s1','refund');
select credits >= 0 as never_negative from carriers where usdot = 111111;

\echo '=== 13. without Stripe: asking for a pack makes one order and moves no credits ==='
update carriers set credits = 0, contact_name = 'Pat', contact_phone = '5551230000' where usdot = 111111;
update profiles set role = 'admin' where id = 'aa000000-0000-0000-0000-000000000002';
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000001';
select * from request_credits('pack_100');
select * from request_credits('pack_100');
do $$ begin
  perform admin_confirm_payment(gen_random_uuid(), 'I paid, honest');
  raise exception 'SECURITY FAIL: a carrier confirmed a payment' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;
reset role;
do $$ declare n int; b int; begin
  select count(*) into n from support_tickets where kind = 'credit_order' and status = 'open';
  select credits into b from carriers where usdot = 111111;
  if n <> 1 or b <> 0 then raise exception 'FAIL: % open orders, balance %', n, b; end if;
  raise notice 'PASS: one open order, balance untouched';
end $$;

\echo '=== 14. changing the pack replaces the order; the old amount cannot be confirmed ==='
create temp table old_order as select id from support_tickets where kind = 'credit_order' and status = 'open';
grant select on old_order to authenticated;
set role authenticated;
select * from request_credits('pack_500');
reset role;
-- Someone with the operator role confirms.
delete from carrier_users where user_id = 'aa000000-0000-0000-0000-000000000002';
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000002';
do $$ declare o uuid; begin
  select id into o from old_order;
  perform admin_confirm_payment(o, 'wire 1');
  raise exception 'SECURITY FAIL: replaced order was confirmed' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;

\echo '=== 15. confirming needs a reference, adds the credits once, and counts as revenue ==='
do $$ declare o uuid; r record; begin
  select id into o from admin_tickets('open') where kind = 'credit_order' and pack_credits = 500 and amount_cents = 45000;
  begin
    perform admin_confirm_payment(o, '  ');
    raise exception 'FAIL: no reference needed' using errcode = 'triggered_action_exception';
  exception when triggered_action_exception then raise; when others then null; end;
  select * into r from admin_confirm_payment(o, 'Bank wire ref 42');
  if r.credited <> 500 or r.balance <> 500 then raise exception 'FAIL: % / %', r.credited, r.balance; end if;
  begin
    perform admin_confirm_payment(o, 'again');
    raise exception 'FAIL: confirmed twice' using errcode = 'triggered_action_exception';
  exception when triggered_action_exception then raise; when others then null; end;
  if (select revenue_cents_30d from admin_overview()) < 45000 then raise exception 'FAIL: not counted as revenue'; end if;
  raise notice 'PASS: 500 credits added once';
end $$;
reset role;

\echo '=== 16. unverified carriers cannot order, and visitors cannot call either function ==='
insert into auth.users (id,email) values ('aa000000-0000-0000-0000-000000000003','new@x.com');
insert into profiles (id,role) values ('aa000000-0000-0000-0000-000000000003','carrier');
insert into carrier_users (carrier_id,user_id,is_owner) values
  ('cc000000-0000-0000-0000-000000000002','aa000000-0000-0000-0000-000000000003',true);
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000003';
do $$ begin
  perform request_credits('pack_100');
  raise exception 'SECURITY FAIL: unverified carrier ordered' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;
reset role;
do $$ begin
  if has_function_privilege('anon', 'request_credits(text)', 'execute')
     or has_function_privilege('anon', 'admin_confirm_payment(uuid,text)', 'execute')
     or has_function_privilege('anon', 'admin_tickets(text)', 'execute') then
    raise exception 'SECURITY FAIL: visitors can call it'; end if;
  raise notice 'PASS: visitors cannot call them';
end $$;
