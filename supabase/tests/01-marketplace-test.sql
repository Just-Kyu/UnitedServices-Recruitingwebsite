\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

-- cdl encryption key
insert into app_secrets(key,value) values ('cdl_key','test-key-0123456789abcdef') on conflict do nothing;

-- fixtures ------------------------------------------------------------------
insert into auth.users (id,email) values
  ('11111111-1111-1111-1111-111111111111','driver@x.com'),
  ('22222222-2222-2222-2222-222222222222','carrierA@x.com'),
  ('33333333-3333-3333-3333-333333333333','carrierB@x.com'),
  ('44444444-4444-4444-4444-444444444444','admin@x.com');
insert into profiles (id,role) values
  ('11111111-1111-1111-1111-111111111111','driver'),
  ('22222222-2222-2222-2222-222222222222','carrier'),
  ('33333333-3333-3333-3333-333333333333','carrier'),
  ('44444444-4444-4444-4444-444444444444','admin');
insert into fmcsa_census (usdot,legal_name,email,phone,city,state,status)
  values (3747575,'KINGDOM MINDED ENTERPRISES LLC','jerry@example.com','6154822886','Antioch','TN','ACTIVE');
insert into carriers (id,usdot,legal_name,status,credits) values
  ('aaaaaaaa-0000-0000-0000-000000000001',111111,'CARRIER A LLC','verified',100),
  ('bbbbbbbb-0000-0000-0000-000000000002',222222,'CARRIER B LLC','verified',100);
alter table carriers alter column terms_version set default '2026-12-28.2'; update carriers set terms_version = default;
insert into carrier_users (carrier_id,user_id,is_owner) values
  ('aaaaaaaa-0000-0000-0000-000000000001','22222222-2222-2222-2222-222222222222',true),
  ('bbbbbbbb-0000-0000-0000-000000000002','33333333-3333-3333-3333-333333333333',true);
insert into driver_profiles (id,user_id,first_name,last_name,full_name,phone,email,city,state,years_exp,category,equipment,routes,sap_status,desired_pay,is_published)
  values ('dddddddd-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111',
          'John','Driver','John Driver','+1-555-0100','john@x.com','Columbus','OH',3,'company_driver',
          array['Dry Van'],array['OTR'],false,'$0.65/mi',true);

\echo '=== 1. masked USDOT lookup (no raw email leaks) ==='
select legal_name, has_email, masked_email, already_registered from lookup_usdot(3747575);

\echo '=== 2. driver writes CDL (encrypted at rest) ==='
set role authenticated; set test.uid = '11111111-1111-1111-1111-111111111111';
select set_my_cdl('OH-D1234567','1988-04-12','2021-03-01','2029-03-01','OH');
reset role;
select 'ciphertext in table:' as check,
       (cdl_number_e is not null and position('D1234567' in encode(cdl_number_e,'escape')) = 0) as number_is_encrypted
  from driver_cdl;

\echo '=== 3. TIER 1 — carrier browses, sees no identity ==='
set role authenticated; set test.uid = '22222222-2222-2222-2222-222222222222';
select id, city, state, years_exp, category, desired_pay, in_contact from driver_search;

\echo '=== 4. carrier CANNOT touch driver_profiles directly (must be 0 rows) ==='
select count(*) as rows_visible from driver_profiles;

\echo '=== 5. TIER 2 — no consent yet, read must fail ==='
do $$ begin
  perform get_driver_cdl('dddddddd-0000-0000-0000-000000000001');
  raise exception 'SECURITY FAIL: read CDL without consent' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
        when others then
  if sqlerrm like '%no active consent%' then raise notice 'PASS: blocked (%)', sqlerrm;
  else raise; end if;
end $$;

\echo '=== 6. harvesting guard — too few credits to request ==='
reset role; update carriers set credits = 10 where id='aaaaaaaa-0000-0000-0000-000000000001';
set role authenticated; set test.uid = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform request_cdl('dddddddd-0000-0000-0000-000000000001');
  raise exception 'SECURITY FAIL: requested CDL with no credits' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
        when others then
  if sqlerrm like '%insufficient credits%' then raise notice 'PASS: blocked (%)', sqlerrm;
  else raise; end if;
end $$;

\echo '=== 7. with credits, request succeeds ==='
reset role; update carriers set credits = 100 where id='aaaaaaaa-0000-0000-0000-000000000001';
set role authenticated; set test.uid = '22222222-2222-2222-2222-222222222222';
select request_cdl('dddddddd-0000-0000-0000-000000000001') as request_id \gset
select 'requested' as step, :'request_id' as id;

\echo '=== 8. driver consents, carrier reads CDL ==='
set test.uid = '11111111-1111-1111-1111-111111111111';
select respond_cdl_request(:'request_id', true, '203.0.113.9');
select consent_text from cdl_requests where id = :'request_id';
set test.uid = '22222222-2222-2222-2222-222222222222';
select first_name, last_name, cdl_number, dob, issue_state from get_driver_cdl('dddddddd-0000-0000-0000-000000000001');

\echo '=== 9. a DIFFERENT carrier still cannot read it ==='
set test.uid = '33333333-3333-3333-3333-333333333333';
do $$ begin
  perform get_driver_cdl('dddddddd-0000-0000-0000-000000000001');
  raise exception 'SECURITY FAIL: carrier B read carrier A consent' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
        when others then
  if sqlerrm like '%no active consent%' then raise notice 'PASS: blocked (%)', sqlerrm;
  else raise; end if;
end $$;

\echo '=== 10. TIER 3 — contact hidden before payment ==='
set test.uid = '22222222-2222-2222-2222-222222222222';
do $$ begin
  perform get_driver_contact('dddddddd-0000-0000-0000-000000000001');
  raise exception 'SECURITY FAIL: contact before payment' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
        when others then
  if sqlerrm like '%not unlocked%' then raise notice 'PASS: blocked (%)', sqlerrm;
  else raise; end if;
end $$;

\echo '=== 11. unlock spends exactly 60 credits and reveals contact ==='
select unlock_contact('dddddddd-0000-0000-0000-000000000001') as unlock_id \gset
select full_name, phone, email from get_driver_contact('dddddddd-0000-0000-0000-000000000001');
reset role;
select credits as credits_left from carriers where id='aaaaaaaa-0000-0000-0000-000000000001';
select delta, balance_after, reason from credit_ledger where carrier_id='aaaaaaaa-0000-0000-0000-000000000001';

\echo '=== 12. exclusivity — carrier B is locked out ==='
set role authenticated; set test.uid = '33333333-3333-3333-3333-333333333333';
do $$ begin
  perform unlock_contact('dddddddd-0000-0000-0000-000000000001');
  raise exception 'SECURITY FAIL: double unlock while in contact' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
        when others then
  if sqlerrm like '%already in contact%' then raise notice 'PASS: blocked (%)', sqlerrm;
  else raise; end if;
end $$;

\echo '=== 13. no double-charge if carrier A unlocks again ==='
set test.uid = '22222222-2222-2222-2222-222222222222';
select unlock_contact('dddddddd-0000-0000-0000-000000000001') = :'unlock_id' as same_row_returned;
reset role;
select credits as credits_still from carriers where id='aaaaaaaa-0000-0000-0000-000000000001';

\echo '=== 14. 48h silence releases the driver ==='
update contact_unlocks set prompt_due_at = now() - interval '1 minute' where id = :'unlock_id';
select sweep_expired_locks() as released;
select driver_is_locked('dddddddd-0000-0000-0000-000000000001') as still_locked;

\echo '=== 15. released driver can be unlocked by carrier B ==='
set role authenticated; set test.uid = '33333333-3333-3333-3333-333333333333';
select unlock_contact('dddddddd-0000-0000-0000-000000000001') is not null as carrier_b_unlocked;

\echo '=== 16. carrier A keeps the contact details after release ==='
set test.uid = '22222222-2222-2222-2222-222222222222';
select full_name, phone from get_driver_contact('dddddddd-0000-0000-0000-000000000001');

\echo '=== 17. anon is locked out of everything ==='
reset role; set role anon; set test.uid = '';
-- Either outcome is safe: denied outright, or allowed through to RLS, which
-- filters every row away. What must never happen is a row coming back.
do $$ declare n int; begin
  select count(*) into n from driver_profiles;
  if n > 0 then
    raise exception 'SECURITY FAIL: anon read % driver_profiles rows', n
      using errcode = 'triggered_action_exception';
  end if;
  raise notice 'PASS: anon sees no driver_profiles (RLS returned 0 rows)';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: anon denied driver_profiles';
          when others then raise notice 'PASS: anon blocked (%)', sqlerrm; end $$;
do $$ declare n int; begin
  select count(*) into n from driver_search;
  if n > 0 then
    raise exception 'SECURITY FAIL: anon read % driver_search rows', n
      using errcode = 'triggered_action_exception';
  end if;
  raise notice 'PASS: anon sees no driver_search rows';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: anon blocked from driver_search'; end $$;
do $$ begin perform cdl_key(); raise exception 'SECURITY FAIL: anon read cdl_key' using errcode = 'triggered_action_exception'; exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: cdl_key not callable'; end $$;

\echo '=== 18. audit trail ==='
reset role;
select action, target_type from audit_log order by id;

\echo '=== 19. UNVERIFIED carrier may request — the driver decides ==='
reset role;
insert into auth.users (id,email) values ('55555555-5555-5555-5555-555555555555','unverified@x.com');
insert into profiles (id,role) values ('55555555-5555-5555-5555-555555555555','carrier');
insert into carriers (id,usdot,legal_name,status,credits)
  values ('cccccccc-0000-0000-0000-000000000003',333333,'SKETCHY HAULING LLC','unverified',100);
insert into carrier_users (carrier_id,user_id,is_owner)
  values ('cccccccc-0000-0000-0000-000000000003','55555555-5555-5555-5555-555555555555',true);
set role authenticated; set test.uid = '55555555-5555-5555-5555-555555555555';
select request_cdl('dddddddd-0000-0000-0000-000000000001') is not null as unverified_can_ask;

\echo '=== 20. driver sees WHO is asking and whether they are verified ==='
set test.uid = '11111111-1111-1111-1111-111111111111';
select carrier_name, carrier_usdot, carrier_verified, status from my_cdl_requests order by carrier_name;

\echo '=== 21. consent sentence names the real carrier, not client input ==='
select consent_text from my_cdl_requests where carrier_name = 'SKETCHY HAULING LLC';

\echo '=== 22. unverified carriers hit the 5/day ceiling ==='
reset role;
insert into auth.users (id)
select ('ffffffff-0000-0000-0000-00000000000'||g)::uuid from generate_series(1,6) g;
insert into driver_profiles (id,user_id,first_name,last_name,city,state,years_exp,category,is_published)
select ('eeeeeeee-0000-0000-0000-00000000000'||g)::uuid,
       ('ffffffff-0000-0000-0000-00000000000'||g)::uuid, 'D'||chr(96+g), 'Test',
       'Dallas','TX',2,'company_driver',true
  from generate_series(1,6) g;
set role authenticated; set test.uid = '55555555-5555-5555-5555-555555555555';
-- ids are hardcoded: a carrier cannot list drivers (test 4), so the loop
-- cannot discover them. One request was already spent in test 19.
do $$
declare g int; n int := 0;
begin
  for g in 1..6 loop
    begin
      perform request_cdl(('eeeeeeee-0000-0000-0000-00000000000'||g)::uuid);
      n := n + 1;
    exception when triggered_action_exception then raise;
           when others then
      raise notice 'PASS: capped after % more requests, total % (%)', n, n + 1, sqlerrm;
      return;
    end;
  end loop;
  raise exception 'SECURITY FAIL: no daily cap, made % extra requests', n using errcode = 'triggered_action_exception';
end $$;
