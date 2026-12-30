\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

insert into app_secrets(key,value) values ('cdl_key','test-key-0123456789abcdef') on conflict do nothing;

insert into auth.users (id,email) values
  ('aa000000-0000-0000-0000-000000000001','owner@premier.com'),
  ('aa000000-0000-0000-0000-000000000002','second@premier.com'),
  ('aa000000-0000-0000-0000-000000000003','nocensus@x.com');
insert into profiles (id,role) values
  ('aa000000-0000-0000-0000-000000000001','carrier'),
  ('aa000000-0000-0000-0000-000000000002','carrier'),
  ('aa000000-0000-0000-0000-000000000003','carrier');
insert into fmcsa_census (usdot,legal_name,dba_name,email,phone,city,state,status) values
  (3747575,'KINGDOM MINDED ENTERPRISES LLC',null,'jerrywilliams@example.com','6154822886','Antioch','TN','ACTIVE'),
  (4100200,'NO EMAIL TRUCKING LLC',null,null,'5551234567','Dallas','TX','ACTIVE');

\echo '=== 1. masking never shows the real mailbox ==='
select mask_email('jerrywilliams@example.com') as masked,
       mask_email(null) as null_in, mask_email('notanemail') as junk_in;

\echo '=== 2. register pulls the census identity, stays unverified ==='
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000001';
select legal_name, city, state, has_email, masked_email, status from register_carrier(3747575, '2026-12-28.2');

\echo '=== 3. the browser cannot mint a code ==='
do $$ begin
  perform issue_verification_code((select id from public.carriers where usdot=3747575));
  raise exception 'SECURITY FAIL: authenticated minted a code' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: issue_verification_code denied to authenticated';
          when others then raise notice 'PASS: blocked (%)', sqlerrm; end $$;

\echo '=== 4. server mints it; plaintext is never stored ==='
reset role;
select code is not null as got_code, send_to from issue_verification_code(
  (select id from carriers where usdot=3747575)) \gset
select :'got_code' as code_returned,
       (select count(*) from carrier_verifications) as rows_stored,
       (select code_hash ~ '^[0-9a-f]{64}$' from carrier_verifications limit 1) as stored_as_sha256;

\echo '=== 5. a wrong code is refused and counted ==='
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000001';
do $$ begin
  for i in 1..5 loop
    if verify_carrier_code('x') then raise exception 'SECURITY FAIL: accepted a wrong code' using errcode = 'triggered_action_exception'; end if;
  end loop;
  perform verify_carrier_code('x');
  raise exception 'SECURITY FAIL: guesses are not limited' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then
            if sqlerrm not like 'too many wrong attempts%' then raise; end if;
            raise notice 'PASS: five wrong guesses, then %', sqlerrm; end $$;

\echo '=== 6. the right code verifies the carrier ==='
reset role;
do $$
declare v_code text; v_cid uuid;
begin
  select id into v_cid from public.carriers where usdot=3747575;
  update public.carrier_verifications set consumed_at = now() where carrier_id = v_cid;
  select code into v_code from public.issue_verification_code(v_cid);
  set local role authenticated;
  perform set_config('test.uid','aa000000-0000-0000-0000-000000000001',true);
  if public.verify_carrier_code(v_code) then raise notice 'PASS: verified with the emailed code'; end if;
end $$;
select status, verified_method, verified_at is not null as stamped from carriers where usdot=3747575;

\echo '=== 7. a second person cannot take a registered USDOT ==='
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000002';
select legal_name, status, carrier_id is null as no_account_made from register_carrier(3747575, '2026-12-28.2');

\echo '=== 8. ...and the ticket SURVIVES (a raise would roll it back) ==='
reset role;
select kind, usdot, email, status from support_tickets where kind='duplicate_usdot';

\echo '=== 9. no census address: register works, code minting refuses ==='
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000003';
select legal_name, has_email, masked_email is null as no_mask from register_carrier(4100200, '2026-12-28.2');
reset role;
do $$ begin
  perform issue_verification_code((select id from public.carriers where usdot=4100200));
  raise exception 'SECURITY FAIL: minted a code with no address' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: %', sqlerrm; end $$;

\echo '=== 10. ...so they take the manual phone path ==='
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000003';
select request_verify_help('Sean', '555-0100', 'Owner changed, old mailbox is gone.');
reset role;
select kind, usdot, name, phone from support_tickets where kind='verify_help';

\echo '=== 11. code throttle: 3 an hour ==='
do $$
declare v_cid uuid; n int := 0;
begin
  select id into v_cid from public.carriers where usdot=4100200;
  update public.carriers set contact_email='x@y.com' where id = v_cid;
  for i in 1..5 loop
    begin perform public.issue_verification_code(v_cid); n := n + 1;
    exception when triggered_action_exception then raise;
          when others then raise notice 'PASS: throttled after % (%)', n, sqlerrm; return; end;
  end loop;
  raise exception 'SECURITY FAIL: no throttle, minted %', n using errcode = 'triggered_action_exception';
end $$;

\echo '=== 12. live category supply counts only reachable drivers ==='
insert into auth.users (id) values ('bb000000-0000-0000-0000-000000000001');
insert into profiles (id,role) values ('bb000000-0000-0000-0000-000000000001','driver');
insert into driver_profiles (user_id, first_name, last_name, city, state, years_exp, category, sap_status, is_published)
values ('bb000000-0000-0000-0000-000000000001','Sam','Sap','Tulsa','OK',2,'local',true,true);
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000001';
select category, credits, available from category_supply();

\echo '=== 13. registered while FMCSA was down: the record fills it in later ==='
reset role;
insert into carriers (usdot, legal_name) values (5500100, 'USDOT 5500100');
insert into carriers (usdot, legal_name, city, contact_email) values (5500200, 'KEPT NAME LLC', 'Akron', 'kept@x.com');
insert into fmcsa_census (usdot, legal_name, email, city, state)
values (5500100, 'LATE FREIGHT LLC', 'late@x.com', 'Toledo', 'OH'), (5500200, 'OTHER NAME', 'other@x.com', 'Dayton', 'OH');
do $$ begin
  if (select legal_name || '|' || contact_email || '|' || city from carriers where usdot = 5500100) <> 'LATE FREIGHT LLC|late@x.com|Toledo'
    then raise exception 'FAIL: not filled in' using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: name, address and city filled in';
  if (select legal_name || '|' || contact_email || '|' || city from carriers where usdot = 5500200) <> 'KEPT NAME LLC|kept@x.com|Akron'
    then raise exception 'FAIL: overwrote a complete company' using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: a complete company is left alone';
end $$;

\echo '=== 14. the whole FMCSA address: carriers only, and sign in first ==='
set role authenticated; set test.uid = 'aa000000-0000-0000-0000-000000000003';
do $$ begin
  if usdot_email(3747575) is distinct from 'jerrywilliams@example.com' or usdot_email(99) is not null
    then raise exception 'FAIL: wrong address' using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: a carrier sees where the code would go';
end $$;
set test.uid = 'bb000000-0000-0000-0000-000000000001';
do $$ begin
  if usdot_email(3747575) is not null then raise exception 'SECURITY FAIL: a driver read it' using errcode = 'triggered_action_exception'; end if;
  raise notice 'PASS: a driver does not';
end $$;
reset role; set role anon;
do $$ begin
  perform usdot_email(3747575);
  raise exception 'SECURITY FAIL: read without signing in' using errcode = 'triggered_action_exception';
exception when triggered_action_exception then raise;
          when insufficient_privilege then raise notice 'PASS: denied without signing in'; end $$;
reset role;
