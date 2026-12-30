\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

insert into app_secrets(key,value) values ('cdl_key','test-key-0123456789abcdef') on conflict do nothing;

insert into auth.users (id,email) values
  ('ca000000-0000-0000-0000-000000000001','ops@premier.com'),
  ('ca000000-0000-0000-0000-000000000002','ops@serial.com'),
  ('d0000000-0000-0000-0000-000000000001','driver@x.com');
insert into profiles (id,role) values
  ('ca000000-0000-0000-0000-000000000001','carrier'),
  ('ca000000-0000-0000-0000-000000000002','carrier'),
  ('d0000000-0000-0000-0000-000000000001','driver');
insert into carriers (id,usdot,legal_name,status,credits) values
  ('cc000000-0000-0000-0000-000000000001',777001,'HONEST FREIGHT LLC','verified',0),
  ('cc000000-0000-0000-0000-000000000002',777002,'SERIAL REFUNDER INC','verified',0);
alter table carriers alter column terms_version set default '2026-12-28.2'; update carriers set terms_version = default;
insert into carrier_users (carrier_id,user_id,is_owner) values
  ('cc000000-0000-0000-0000-000000000001','ca000000-0000-0000-0000-000000000001',true),
  ('cc000000-0000-0000-0000-000000000002','ca000000-0000-0000-0000-000000000002',true);
insert into driver_profiles (id,user_id,full_name,email,category)
values ('dd000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001',
        'Marcus Webb','marcus@x.com','company_driver');

-- one fresh unlock, one that is 10 days old
insert into contact_unlocks (id,carrier_id,driver_id,credits_spent,category,status,unlocked_at,prompt_due_at)
values
 ('11000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001',
  'dd000000-0000-0000-0000-000000000001',60,'company_driver','active', now(), now()+interval '48 hours'),
 ('11000000-0000-0000-0000-000000000002','cc000000-0000-0000-0000-000000000001',
  'dd000000-0000-0000-0000-000000000001',60,'company_driver','released',
  now()-interval '10 days', now()-interval '8 days');

set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';

\echo '=== 1. too soon to claim, and the page is told when it opens ==='
select can_claim, needs_review, reason from refund_eligibility('11000000-0000-0000-0000-000000000001');

\echo '=== 2. claiming early is refused outright ==='
do $$ begin
  perform claim_no_contact_refund('11000000-0000-0000-0000-000000000001','called twice');
  raise exception 'SECURITY FAIL: refunded inside the waiting period'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 60); end $$;

\echo '=== 3. after the waiting period it is claimable, no review needed ==='
select can_claim, needs_review, credits from refund_eligibility('11000000-0000-0000-0000-000000000002');

\echo '=== 4. a claim with no explanation is refused ==='
do $$ begin
  perform claim_no_contact_refund('11000000-0000-0000-0000-000000000002','   ');
  raise exception 'SECURITY FAIL: claimed with no detail'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 60); end $$;

\echo '=== 5. a good claim returns the credits and writes the ledger ==='
select refunded, balance, under_review from claim_no_contact_refund(
  '11000000-0000-0000-0000-000000000002','Called 214-555-0144 on the 2nd, 5th and 9th. No answer, no voicemail.');
reset role;
select delta, reason, balance_after from credit_ledger where reason = 'no_contact_refund';
select refunded_at is not null as marked, status from contact_unlocks
 where id = '11000000-0000-0000-0000-000000000002';

\echo '=== 6. the driver is told, so they can check their own number ==='
select kind, to_email, payload->>'carrier' as carrier
  from notifications where kind = 'no_contact_refunded';

\echo '=== 7. the same unlock cannot be claimed twice ==='
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
select can_claim, reason from refund_eligibility('11000000-0000-0000-0000-000000000002');
do $$ begin
  perform claim_no_contact_refund('11000000-0000-0000-0000-000000000002','again');
  raise exception 'SECURITY FAIL: refunded twice'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 40); end $$;

\echo '=== 8. a carrier cannot claim against somebody else''s unlock ==='
reset role;
insert into contact_unlocks (id,carrier_id,driver_id,credits_spent,category,status,unlocked_at,prompt_due_at)
values ('11000000-0000-0000-0000-000000000003','cc000000-0000-0000-0000-000000000002',
        'dd000000-0000-0000-0000-000000000001',60,'company_driver','released',
        now()-interval '10 days', now()-interval '8 days');
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
do $$ begin
  perform claim_no_contact_refund('11000000-0000-0000-0000-000000000003','not mine');
  raise exception 'SECURITY FAIL: claimed another carrier unlock'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 40); end $$;

\echo '=== 9. THE CHECK: saying you made contact sends the claim to review ==='
reset role;
insert into contact_unlocks
  (id,carrier_id,driver_id,credits_spent,category,status,unlocked_at,prompt_due_at,contact_confirmed_at)
values ('11000000-0000-0000-0000-000000000004','cc000000-0000-0000-0000-000000000001',
        'dd000000-0000-0000-0000-000000000001',60,'company_driver','confirmed',
        now()-interval '10 days', now()-interval '8 days', now()-interval '9 days');
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
select can_claim, needs_review, reason from refund_eligibility('11000000-0000-0000-0000-000000000004');
select refunded, under_review from claim_no_contact_refund(
  '11000000-0000-0000-0000-000000000004','Left a voicemail but never got a call back.');
reset role;
select reason, status, detail from disputes;
select coalesce(sum(delta),0) as credits_given_without_review
  from credit_ledger where reason = 'no_contact_refund' and unlock_id = '11000000-0000-0000-0000-000000000004';

\echo '=== 10. a claim already with support is not claimable again ==='
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
select can_claim, needs_review, reason from refund_eligibility('11000000-0000-0000-0000-000000000004');

\echo '=== 11. the claim window closes ==='
reset role;
insert into contact_unlocks (id,carrier_id,driver_id,credits_spent,category,status,unlocked_at,prompt_due_at)
values ('11000000-0000-0000-0000-000000000005','cc000000-0000-0000-0000-000000000001',
        'dd000000-0000-0000-0000-000000000001',60,'company_driver','released',
        now()-interval '60 days', now()-interval '58 days');
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
select can_claim, reason from refund_eligibility('11000000-0000-0000-0000-000000000005');

\echo '=== 12. a carrier refunding most of what they buy goes to review ==='
reset role;
-- six unlocks, three already refunded: 50% is over the 40% threshold
insert into contact_unlocks (id,carrier_id,driver_id,credits_spent,category,status,unlocked_at,prompt_due_at,refunded_at)
select ('12000000-0000-0000-0000-00000000000' || i)::uuid,
       'cc000000-0000-0000-0000-000000000002','dd000000-0000-0000-0000-000000000001',
       60,'company_driver','released', now()-interval '10 days', now()-interval '8 days',
       case when i <= 3 then now() end
  from generate_series(1,5) i;
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000002';
select unlocks.n as unlocks, refunds.n as refunded from
  (select count(*) n from contact_unlocks where carrier_id='cc000000-0000-0000-0000-000000000002') unlocks,
  (select count(*) n from contact_unlocks where carrier_id='cc000000-0000-0000-0000-000000000002'
     and refunded_at is not null) refunds;
select can_claim, needs_review, reason from refund_eligibility('11000000-0000-0000-0000-000000000003');
select refunded, under_review from claim_no_contact_refund(
  '11000000-0000-0000-0000-000000000003','No answer.');

\echo '=== 13. and the operator can see who those carriers are ==='
reset role;
insert into auth.users (id,email) values ('ad000000-0000-0000-0000-000000000001','boss@x.com');
insert into profiles (id,role) values ('ad000000-0000-0000-0000-000000000001','admin');
set role authenticated; set test.uid = 'ad000000-0000-0000-0000-000000000001';
select legal_name, unlocks, refunds, refund_pct from admin_refund_stats();

\echo '=== 14. a driver cannot claim a refund at all ==='
set test.uid = 'd0000000-0000-0000-0000-000000000001';
do $$ begin
  perform claim_no_contact_refund('11000000-0000-0000-0000-000000000001','gimme');
  raise exception 'SECURITY FAIL: a driver claimed a refund'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 40); end $$;

\echo '=== 15. the knobs are settings, not constants, and not browser-writable ==='
reset role;
select key, value from app_settings order by key;
set role authenticated; set test.uid = 'ca000000-0000-0000-0000-000000000001';
do $$ begin
  update app_settings set value = 0 where key = 'no_contact_wait_days';
  if found then
    raise exception 'SECURITY FAIL: a carrier rewrote the refund policy'
      using errcode = 'triggered_action_exception';
  end if;
  raise notice 'PASS: settings not writable from the browser';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: settings denied';
          when others then raise notice 'PASS: blocked (%)', left(sqlerrm, 40); end $$;

\echo '=== 16. a refund an operator approved cannot be claimed a second time ==='
reset role;
select id as d_ok from disputes where unlock_id = '11000000-0000-0000-0000-000000000004' \gset
select id as d_no from disputes where unlock_id = '11000000-0000-0000-0000-000000000003' \gset
set role authenticated; set test.uid = 'ad000000-0000-0000-0000-000000000001';
select refunded from admin_resolve_dispute(:'d_ok', true, 'Checked the call log.');
set test.uid = 'ca000000-0000-0000-0000-000000000001';
do $$ begin
  perform claim_no_contact_refund('11000000-0000-0000-0000-000000000004','once more');
  raise exception 'SECURITY FAIL: approved refund was paid twice'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 40); end $$;

\echo '=== 17. a refused claim stays refused ==='
set test.uid = 'ad000000-0000-0000-0000-000000000001';
select refunded from admin_resolve_dispute(:'d_no', false, 'Driver shows two calls from them.');
set test.uid = 'ca000000-0000-0000-0000-000000000002';
do $$ begin
  perform claim_no_contact_refund('11000000-0000-0000-0000-000000000003','please');
  raise exception 'SECURITY FAIL: a refused claim was accepted again'
    using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', left(sqlerrm, 60); end $$;
reset role;
select unlock_id, sum(delta) as credits_back from credit_ledger
 where delta > 0 and unlock_id is not null group by 1 having sum(delta) > 60;
